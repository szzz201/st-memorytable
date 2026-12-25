/**
 * 异步绘图 job 的最小瞬态模型。
 *
 * job 只描述“哪一批、按什么顺序、正在第几次尝试”。请求 payload、模型响应、
 * 表文本和规范化结果都只存在于单写者 worker 的当前调用栈中，避免排队期间冻结
 * 过期表状态，也避免同一事实被多个调度容器重复持有。
 *
 * @module asyncData/asyncDrawingJobLifecycle
 */

export function createAsyncDrawingJob(batch, {
    generationId,
    order,
} = {}) {
    if (!batch || typeof batch !== 'object') {
        throw new TypeError('async drawing batch 必须是对象');
    }

    const compactBatch = createCompactBatch(batch, order);
    const normalizedGenerationId = String(generationId ?? '').trim();
    if (!normalizedGenerationId) {
        throw new TypeError('async drawing generationId 不能为空');
    }

    return {
        generationId: normalizedGenerationId,
        jobId: `${normalizedGenerationId}:${compactBatch.id}`,
        order: normalizePositiveOrder(order),
        batch: compactBatch,
        retryCount: 0,
        status: 'queued',
        abortController: null,
    };
}

function createCompactBatch(batch, order) {
    const segments = normalizeBatchSegments(batch.segments);
    const id = String(batch.id ?? `batch-${order}`).trim();
    if (!id) throw new TypeError('async drawing batch.id 不能为空');
    return {
        id,
        segments,
    };
}

function normalizeBatchSegments(segments) {
    if (!Array.isArray(segments) || segments.length === 0) {
        throw new TypeError('async drawing batch.segments 必须是非空数组');
    }

    const ids = new Set();
    let previousEnd = 0;
    return segments.map((segment, index) => {
        const id = String(segment?.id ?? '').trim();
        const text = String(segment?.text ?? '');
        const start = Number(segment?.start);
        const end = Number(segment?.end);
        if (!id) throw new TypeError(`async drawing batch.segments[${index}].id 不能为空`);
        if (ids.has(id)) throw new TypeError(`async drawing batch segment id 重复：${id}`);
        if (!Number.isInteger(start) || start < 0 || !Number.isInteger(end) || end < start) {
            throw new TypeError(`async drawing batch.segments[${index}] 范围无效`);
        }
        if (end - start !== text.length) {
            throw new TypeError(`async drawing batch.segments[${index}] 文本长度与范围不一致`);
        }
        if (index > 0 && start < previousEnd) {
            throw new TypeError(`async drawing batch.segments[${index}] 与前一 segment 重叠`);
        }
        ids.add(id);
        previousEnd = end;
        return { id, start, end, text };
    });
}

export function resetAsyncDrawingJobForRetry(job) {
    if (!job) return;
    job.retryCount = Number.isFinite(Number(job.retryCount)) ? Number(job.retryCount) + 1 : 1;
    job.status = 'queued';
    job.abortController = null;
}

export function disposeAsyncDrawingJob(job) {
    if (!job) return;
    job.abortController = null;
    job.batch = null;
    job.status = 'disposed';
}

export function getAsyncDrawingJobMeta(job, messageId) {
    return {
        jobId: job?.jobId,
        order: job?.order,
        messageId,
    };
}

function normalizePositiveOrder(value) {
    const numeric = Number.parseInt(value, 10);
    if (!Number.isInteger(numeric) || numeric <= 0) {
        throw new TypeError(`async drawing job order 必须是正整数：${value}`);
    }
    return numeric;
}
