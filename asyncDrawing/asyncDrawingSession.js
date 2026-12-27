/**
 * 一轮主模型回复对应一个 AsyncDrawingSession。
 *
 * 核心不变量：只有一个 worker 能修改 stagedTable；每个请求在真正发送的瞬间
 * 从最新 stagedTable 构造自描述的 memoryTableV3 状态。正式表是否可提交只由
 * finalize 后的 tableCommitReady 表示，流式期间的批次成功不会提前越过回复事务。
 *
 * @module asyncData/asyncDrawingSession
 */

import { NaturalParagraphBatcher } from './naturalParagraphBatcher.js';
import { sendAsyncDrawingRequest } from './asyncDrawingRequestService.js';
import { parseAndValidateAsyncResult } from './asyncResultSchema.js';
import { AsyncDrawingGroupStore } from './asyncDrawingGroupStore.js';
import { createAsyncDrawingJob, disposeAsyncDrawingJob, getAsyncDrawingJobMeta, resetAsyncDrawingJobForRetry } from './asyncDrawingJobLifecycle.js';
import { stageTableUpdates } from './asyncDrawingTableState.js';
import { createGenerationId, freezeAsyncSettings, freezeAsyncPromptContext, normalizeMessageId } from './asyncDrawingSessionUtils.js';
import { tableToWireState } from '../table/model/tablePromptSerializer.js';
import { createDrawingGroupsFromDrawings, resolveDrawingGroupsMacros } from './asyncDrawingGroupBuilder.js';
import { cloneTable } from '../table/model/tableClone.js';
import { recordErrorRequest } from '../utils/errorRequestLogger.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { redactSensitiveText } from '../utils/redaction.js';
import { awaitWithSignal, sleepWithSignal } from '../utils/requestDeadline.js';
import { getAsyncResultDrawings, getAsyncResultTableUpdates, ASYNC_REQUEST_KEYS, ASYNC_SEGMENT_KEYS } from './asyncDrawingProtocol.js';
import { notify } from '../utils/notifications.js';

const LOG_PREFIX = '[MemoryTable][AsyncDrawing]';

class AsyncDrawingLocalCommitError extends Error {
    constructor(message, cause) {
        super(message, cause ? { cause } : undefined);
        this.name = 'AsyncDrawingLocalCommitError';
        this.retryable = false;
    }
}

class AsyncDrawingSchemaChangedError extends Error {
    constructor(expected, received, cause = null) {
        super(
            `表结构 revision 已变化：回复开始时为 ${expected}，当前为 ${String(received)}`,
            cause ? { cause } : undefined,
        );
        this.name = 'AsyncDrawingSchemaChangedError';
        this.code = 'ASYNC_LIVE_SCHEMA_REVISION_CHANGED';
        this.retryable = false;
        this.expected = expected;
        this.received = received;
    }
}

export class AsyncDrawingSession {
    constructor({
        settings,
        getBaseTableBeforeMessage,
        onFatal = null,
        onCommit = null,
        getCurrentSchemaRevision = null,
        getCurrentDataRevision = null,
        expectedDataRevision = null,
        isCurrent = null,
        runId = '',
        novelContent = '',
        requestDrawing = sendAsyncDrawingRequest,
        retryDelay = sleepWithSignal,
    } = {}) {
        this.settings = freezeAsyncSettings(settings);
        this.getCurrentDataRevision = getCurrentDataRevision;
        this.expectedDataRevision = expectedDataRevision;
        this.isCurrent = typeof isCurrent === 'function' ? isCurrent : () => true;
        this.runId = runId;
        this.sessionAbortController = new AbortController();
        this.retryDelay = retryDelay;
        this.getBaseTableBeforeMessage = getBaseTableBeforeMessage;
        this.onFatal = typeof onFatal === 'function' ? onFatal : null;
        this.onCommit = typeof onCommit === 'function' ? onCommit : null;
        this.getCurrentSchemaRevision = typeof getCurrentSchemaRevision === 'function'
            ? getCurrentSchemaRevision
            : null;
        this.requestDrawing = typeof requestDrawing === 'function' ? requestDrawing : sendAsyncDrawingRequest;

        this.batcher = new NaturalParagraphBatcher({ hanThreshold: this.settings.asyncProcessingHanThreshold });
        this.promptContext = freezeAsyncPromptContext(this.settings, { novelContent });
        this.generationId = createGenerationId();
        this.active = true;
        this.finalizing = false;
        this.initialized = false;
        this.messageId = null;

        // rawText 只保存本轮 generated suffix；continue 前缀由 GenerationTextFrame 拥有。
        this.rawText = '';
        this.baseTable = null;
        this.stagedTable = null;
        this.baseSchemaRevision = null;
        this.nextOrder = 1;
        this.queue = [];
        this.currentJob = null;
        this.workerPromise = null;
        this.groupStore = new AsyncDrawingGroupStore();
        this.fatal = false;
        this.tableCommitReady = false;
    }

    initializeForMessage(messageId) {
        const normalizedMessageId = normalizeMessageId(messageId);
        if (this.initialized) {
            if (this.messageId !== normalizedMessageId) {
                throw new Error('AsyncDrawingSession 不能跨消息复用');
            }
            return;
        }

        this.messageId = normalizedMessageId;
        const sourceTable = this.getBaseTableBeforeMessage(this.messageId);

        this.baseTable = cloneTable(sourceTable);
        this.stagedTable = cloneTable(this.baseTable);
        this.baseSchemaRevision = tableToWireState(this.baseTable).schemaRevision;
        this.initialized = true;
    }

    /**
     * 领域入口：只接收本轮新生成的 delta，不接收 continue 前缀或插件合成文本。
     */
    processDelta(delta, messageId) {
        if (!this.checkOwner()) return this.rawText;
        this.initializeForMessage(messageId);
        const nextDelta = String(delta ?? '');

        if (this.finalizing && nextDelta) {
            throw new Error('AsyncDrawingSession finalize 后不能继续接收 delta');
        }

        this.rawText += nextDelta;
        if (!this.fatal && nextDelta) {
            const batches = this.batcher.consume(this.rawText);
            this.enqueueBatches(batches);
            this.pumpQueue();
        }

        return this.rawText;
    }

    async finalize() {
        if (!this.checkOwner()) return this.rawText;
        if (!this.initialized) this.initializeForMessage(this.messageId);

        if (!this.finalizing) {
            this.finalizing = true;
            if (!this.fatal && String(this.rawText ?? '').trim()) {
                this.enqueueBatches(this.batcher.finalize({ flushPending: true }));
                this.pumpQueue();
            }
        }

        await this.waitForIdle();
        if (this.checkOwner() && !this.fatal) {
            try {
                this.assertLiveSchemaRevision();
                this.tableCommitReady = true;
            } catch (error) {
                this.triggerFatal(error);
            }
        }
        return this.rawText;
    }

    cancel({ clearCommitted = true } = {}) {
        if (!this.active) return;
        this.active = false;
        this.sessionAbortController.abort('async session cancelled');
        this.tableCommitReady = false;
        this.generationId = createGenerationId();

        this.currentJob?.abortController?.abort?.('async session cancelled');
        if (this.currentJob) disposeAsyncDrawingJob(this.currentJob);
        for (const job of this.queue) disposeAsyncDrawingJob(job);
        this.queue = [];
        this.stagedTable = cloneTable(this.baseTable);

        if (clearCommitted) this.groupStore.clear();
    }

    checkOwner() {
        if (!this.active) return false;
        if (this.isCurrent()) return true;
        // Ownership changes end this transaction before responses or failures
        // can reach the table, image queue, or foreground notifications.
        this.cancel();
        return false;
    }

    getGeneratedText() { return this.rawText; }

    getWorkingTable() {
        return cloneTable(this.stagedTable);
    }

    getState() {
        return {
            generationId: this.generationId,
            messageId: this.messageId,
            baseSchemaRevision: this.baseSchemaRevision,
            hasProcessed: this.groupStore.count > 0,
            fatal: this.fatal,
            tableCommitReady: this.tableCommitReady,
            generatedText: this.rawText,
            rawText: this.rawText,
            workingTable: this.getWorkingTable(),
        };
    }

    hasCommittedOutput() {
        return this.groupStore.count > 0;
    }

    getCommittedGroups() {
        return this.groupStore.snapshot();
    }

    getCommittedGroupCount() {
        return this.groupStore.count;
    }

    getCommittedGroupsFrom(startIndex = 0) {
        return this.groupStore.snapshotFrom(startIndex);
    }

    /**
     * Live projection only needs immutable scalar session state. Keeping this
     * separate from getState() avoids cloning the complete staged table after
     * every image batch while preserving the full table snapshot for final commit.
     */
    getProjectionState() {
        return Object.freeze({
            generationId: this.generationId,
            messageId: this.messageId,
            baseSchemaRevision: this.baseSchemaRevision,
            hasProcessed: this.groupStore.count > 0,
            committedGroupCount: this.groupStore.count,
            fatal: this.fatal,
            generatedText: this.rawText,
            rawText: this.rawText,
        });
    }

    enqueueBatches(batches) {
        const safeBatches = Array.isArray(batches) ? batches.filter(Boolean) : [];
        if (safeBatches.length === 0) return;

        const tableEditRanges = collectTableEditRanges(this.rawText);
        for (const batch of safeBatches) {
            this.enqueueBatch(batch, tableEditRanges);
        }
    }

    enqueueBatch(batch, tableEditRanges = null) {
        if (!batch || this.fatal || !this.active) return null;
        const ranges = Array.isArray(tableEditRanges) ? tableEditRanges : collectTableEditRanges(this.rawText);
        if (!hasNaturalBatchText(batch, this.rawText, ranges)) return null;

        const job = createAsyncDrawingJob(batch, {
            generationId: this.generationId,
            order: this.nextOrder++,
        });
        this.queue.push(job);
        return job;
    }

    /**
     * 只允许创建一个 drain promise；runSingleWriterWorker 内部逐个 await job。
     */
    pumpQueue() {
        if (this.workerPromise || this.fatal || !this.active || this.queue.length === 0) {
            return this.workerPromise;
        }

        this.workerPromise = this.runSingleWriterWorker()
            .catch(error => {
                if (this.checkOwner() && !this.fatal) this.triggerFatal(error);
            })
            .finally(() => {
                this.currentJob = null;
                this.workerPromise = null;
                if (this.active && !this.fatal && this.queue.length > 0) {
                    this.pumpQueue();
                }
            });
        return this.workerPromise;
    }

    async runSingleWriterWorker() {
        while (this.active && !this.fatal && this.queue.length > 0) {
            const job = this.queue.shift();
            if (!job || job.status === 'disposed') continue;

            this.currentJob = job;
            await this.executeJob(job);
            if (this.currentJob === job) this.currentJob = null;
        }
    }

    async executeJob(job) {
        const maxRetries = this.settings.asyncProcessingRetryCount;

        while (this.isJobCurrent(job)) {
            let requestPayload = null;
            let rawResponse = null;
            let normalized = null;
            let stage = 'request-or-validate';

            try {
                // 关键事务边界：payload 不进入 job；每次实际发送（包括 retry）都从
                // 最新 stagedTable 构造，所以下一批天然能看见上一批成功结果。
                this.assertLiveSchemaRevision();
                requestPayload = this.createRequestPayload(job);
                const currentTableState = requestPayload[ASYNC_REQUEST_KEYS.currentTableState];
                job.status = 'sending';
                tracePipeline('request.preparing', { runId: this.runId, jobId: job.jobId, messageId: this.messageId, attempt: job.retryCount + 1 });
                job.abortController = new AbortController();

                rawResponse = await awaitWithSignal(this.requestDrawing(
                    this.settings,
                    requestPayload,
                    job.abortController.signal,
                    {
                        promptContext: this.promptContext,
                        traceContext: { runId: this.runId, jobId: job.jobId, messageId: this.messageId, attempt: job.retryCount + 1 },
                    },
                ), job.abortController.signal);
                if (!this.isJobCurrent(job)) return;

                // 请求期间用户可能修改正式 schema。即使响应正确回显了旧 revision，
                // 也不能再把这轮旧 stagedTable 应用到当前正式表。
                this.assertLiveSchemaRevision();

                normalized = parseAndValidateAsyncResult(rawResponse, {
                    columns: currentTableState.columns,
                    segments: requestPayload[ASYNC_REQUEST_KEYS.segments],
                });
                tracePipeline('response.validated', { runId: this.runId, jobId: job.jobId, messageId: this.messageId });

                stage = 'commit';
                const prepared = this.prepareJobResult(job, normalized);
                if (!this.isJobCurrent(job)) return;
                this.commitPreparedJob(job, prepared);
                return;
            } catch (error) {
                if (!this.isJobCurrent(job)) return;
                console.error(`${LOG_PREFIX} job ${job.jobId} 失败:`, this.getSafeErrorSummary(error));
                error = this.recordJobError({ job, error, stage, requestPayload, rawResponse, normalized });
                job.abortController = null;

                if (!isRetryableAsyncError(error) || job.retryCount >= maxRetries) {
                    this.triggerFatal(error);
                    return;
                }

                resetAsyncDrawingJobForRetry(job);
                this.notifyAutomaticRetry(job, maxRetries);
                const retryAfterMs = Math.max(0, Number(error?.retryAfterMs) || 0);
                if (retryAfterMs > 60000) {
                    this.triggerFatal(Object.assign(new Error('服务端要求稍后重试，本轮已停止，未提前重发请求'), { code: 'ASYNC_RETRY_BUDGET_EXCEEDED' }));
                    return;
                }
                const delayMs = Math.max(retryAfterMs, Math.min(8000, 500 * (2 ** (job.retryCount - 1))) + Math.floor(Math.random() * 250));
                tracePipeline('request.retry-scheduled', { runId: this.runId, jobId: job.jobId, attempt: job.retryCount + 1, elapsedMs: delayMs });
                await this.retryDelay(delayMs, this.sessionAbortController.signal);
            }
        }
    }

    isJobCurrent(job) {
        return Boolean(
            this.checkOwner()
            && !this.fatal
            && job
            && job.status !== 'disposed'
            && job.generationId === this.generationId
            && this.currentJob === job,
        );
    }

    createRequestPayload(job) {
        const batch = job?.batch;
        if (!batch || !Array.isArray(batch.segments) || batch.segments.length === 0) {
            throw new AsyncDrawingLocalCommitError('async drawing job 缺少 segments batch');
        }

        return {
            [ASYNC_REQUEST_KEYS.segments]: batch.segments.map(segment => ({
                [ASYNC_SEGMENT_KEYS.id]: String(segment.id),
                [ASYNC_SEGMENT_KEYS.text]: String(segment.text ?? ''),
            })),
            [ASYNC_REQUEST_KEYS.currentTableState]: tableToWireState(this.stagedTable),
        };
    }

    assertLiveSchemaRevision() {
        if (!this.isCurrent()) {
            const error = new Error('原消息或生成身份已经变化，本轮异步结果不再提交');
            error.code = 'ASYNC_OWNER_CHANGED';
            error.retryable = false;
            throw error;
        }
        if (typeof this.getCurrentDataRevision === 'function' && this.expectedDataRevision !== null
            && this.getCurrentDataRevision() !== this.expectedDataRevision) {
            const error = new Error('人物表已被修改，已保留当前数据并停止旧结果提交');
            error.code = 'ASYNC_TABLE_DATA_CONFLICT';
            error.retryable = false;
            throw error;
        }
        if (!this.getCurrentSchemaRevision) return;

        let currentRevision;
        try {
            currentRevision = this.getCurrentSchemaRevision(this.messageId);
        } catch (error) {
            throw new AsyncDrawingSchemaChangedError(this.baseSchemaRevision, '读取失败', error);
        }

        const numericRevision = Number(currentRevision);
        if (
            !Number.isInteger(numericRevision)
            || numericRevision <= 0
            || numericRevision !== Number(this.baseSchemaRevision)
        ) {
            throw new AsyncDrawingSchemaChangedError(this.baseSchemaRevision, currentRevision);
        }
    }

    prepareJobResult(job, normalized) {
        try {
            const tableUpdates = getAsyncResultTableUpdates(normalized);
            const drawings = getAsyncResultDrawings(normalized);
            const nextTable = stageTableUpdates(tableUpdates, this.stagedTable);
            const batch = job?.batch || {};
            const drawingGroups = createDrawingGroupsFromDrawings(drawings, {
                jobId: job.jobId,
                order: job.order,
                segments: batch.segments,
            });
            const groups = resolveDrawingGroupsMacros(drawingGroups, {
                workingTable: nextTable,
                path: 'drawings',
            });
            return {
                groups,
                nextTable,
            };
        } catch (error) {
            throw new AsyncDrawingLocalCommitError(`job ${job?.jobId ?? ''} 本地表事务或绘图分组失败：${error.message}`, error);
        }
    }

    commitPreparedJob(job, prepared) {
        try {
            // prepared 的所有工作都发生在 clone 上；以下替换是本批唯一写点。
            this.groupStore.appendAll(prepared.groups);
            this.stagedTable = prepared.nextTable;
            // Publishing is part of this local commit. The consumer publishes
            // the source projection before submitting independent image work.
            this.onCommit?.(
                getAsyncDrawingJobMeta(job, this.messageId),
                prepared.groups.flatMap(group => group.drawingBlocks),
            );
        } catch (error) {
            throw new AsyncDrawingLocalCommitError(`job ${job.jobId} 本地结果发布失败：${error.message}`, error);
        }
        job.status = 'committed';
        job.abortController = null;
        disposeAsyncDrawingJob(job);
    }

    triggerFatal(error) {
        if (this.fatal) return;
        this.fatal = true;
        this.sessionAbortController.abort('async session failed');
        tracePipeline('table.rejected', { runId: this.runId, messageId: this.messageId, reason: error?.code || 'ASYNC_FATAL' });
        this.tableCommitReady = false;
        console.error(`${LOG_PREFIX} 本轮异步处理熔断:`, this.getSafeErrorSummary(error));

        this.currentJob?.abortController?.abort?.('async drawing fatal');
        if (this.currentJob) disposeAsyncDrawingJob(this.currentJob);
        for (const job of this.queue) disposeAsyncDrawingJob(job);
        this.queue = [];

        // 回复级表事务整体回滚；已经完成的绘图块属于展示产物，必须保留。
        this.stagedTable = cloneTable(this.baseTable);

        let fatalHandled = false;
        if (this.onFatal) {
            try {
                this.onFatal(error);
                fatalHandled = true;
            } catch (callbackError) {
                console.error(`${LOG_PREFIX} onFatal 回调失败:`, callbackError);
            }
        }
        if (!fatalHandled) {
            notify('error', '本轮异步绘图处理失败', 'MemoryTable');
        }
    }

    notifyAutomaticRetry(job, maxRetries) {
        notify(
            'warning',
            `异步绘图批次失败，正在自动重试（${job.retryCount}/${maxRetries}）`,
            'MemoryTable',
        );
    }

    getSafeErrorSummary(error) {
        return {
            name: String(error?.name || 'Error'),
            code: String(error?.code || ''),
            message: redactSensitiveText(error?.message, [this.settings.generalApiKey, this.settings.generalBaseUrl]).slice(0, 2000),
        };
    }

    recordJobError({ job, error, stage, requestPayload, rawResponse, normalized }) {
        try {
            recordErrorRequest({
                source: 'async-drawing',
                stage,
                settings: this.settings,
                job,
                requestPayload,
                rawResponse,
                normalized,
                error,
            });
        } catch (recordError) {
            return new AggregateError([error, recordError], `${error.message}；错误请求记录失败：${recordError.message}`, { cause: error });
        }
        return error;
    }

    isIdle() {
        return this.queue.length === 0 && this.currentJob === null && this.workerPromise === null;
    }

    async waitForIdle() {
        while (this.workerPromise || this.currentJob || this.queue.length > 0) {
            if (!this.workerPromise && this.active && !this.fatal && this.queue.length > 0) {
                this.pumpQueue();
            }
            const worker = this.workerPromise;
            if (!worker) break;
            await worker;
        }
    }
}

function isRetryableAsyncError(error) {
    return error?.retryable === true;
}

function hasNaturalBatchText(batch, sourceText = '', tableEditRanges = []) {
    const text = extractBatchTextOutsideTableEdits(batch, sourceText, tableEditRanges);
    const withoutTableEdits = text
        .replace(/<tableEdit\b[^>]*>[\s\S]*?<\/tableEdit>/gi, ' ')
        .replace(/<tableEdit\b[^>]*>[\s\S]*$/gi, ' ');
    const withoutControlTags = withoutTableEdits
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<[^>]+>/g, ' ');
    return /[\p{L}\p{N}]/u.test(withoutControlTags);
}

function extractBatchTextOutsideTableEdits(batch, sourceText, ranges) {
    const source = String(sourceText ?? '');
    if (!source || !Array.isArray(batch?.segments) || batch.segments.length === 0) {
        return Array.isArray(batch?.segments)
            ? batch.segments.map(segment => String(segment?.text ?? '')).join('\n')
            : '';
    }

    if (!Array.isArray(ranges) || ranges.length === 0) {
        return batch.segments.map(segment => segment?.text ?? '').join('\n');
    }

    return batch.segments.map(segment => {
        const start = Number(segment?.start);
        const end = Number(segment?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
            return segment?.text ?? '';
        }
        return sliceOutsideRanges(source, start, end, ranges);
    }).join('\n');
}

function collectTableEditRanges(text) {
    const ranges = [];
    const pattern = /<tableEdit\b[^>]*>[\s\S]*?(?:<\/tableEdit>|$)/gi;
    let match;
    while ((match = pattern.exec(String(text ?? ''))) !== null) {
        ranges.push({ start: match.index, end: pattern.lastIndex });
        if (match.index === pattern.lastIndex) pattern.lastIndex++;
    }
    return ranges;
}

function sliceOutsideRanges(text, start, end, ranges) {
    let cursor = start;
    let result = '';

    for (const range of ranges) {
        if (range.end <= cursor) continue;
        if (range.start >= end) break;
        if (range.start > cursor) result += text.slice(cursor, Math.min(range.start, end));
        cursor = Math.max(cursor, Math.min(range.end, end));
        if (cursor >= end) break;
    }

    if (cursor < end) result += text.slice(cursor, end);
    return result;
}
