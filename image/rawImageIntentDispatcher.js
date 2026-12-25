/**
 * Source-stream raw image intent dispatcher.
 *
 * A completed intent is synchronously pinned to its source chat branch and then
 * handed to a background task. `submit()` is intentionally non-thenable: even an
 * accidental `await dispatcher.submit(...)` cannot make SillyTavern's stream
 * wait for an optional runtime import or image job acceptance.
 *
 * DOM existence and DOM projection are deliberately absent here.
 *
 * @module core/rawImageIntentDispatcher
 */

import { resolveMessageBranch, getActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { stableId } from '../utils/stableId.js';

const EMPTY_BATCH_RESULT = Object.freeze({
    accepted: false,
    intentCount: 0,
    duplicateCount: 0,
    jobIds: Object.freeze([]),
});

export function createRawImageIntentDispatcher({
    getReadyRuntime = () => null,
    loadRuntime,
    pinArtifactBinding,
    scheduleTask = scheduleBackgroundTask,
    onError = defaultDispatchErrorHandler,
} = {}) {
    requireFunction(loadRuntime, 'loadRuntime');
    requireFunction(pinArtifactBinding, 'pinArtifactBinding');
    requireFunction(scheduleTask, 'scheduleTask');

    const recordsByMessage = new WeakMap();
    const pendingMessages = new Set();
    const activeCompletions = new Set();

    function submit(intents, {
        messageId = null,
        messageObj = null,
        context = null,
        settingsSnapshot = null,
    } = {}) {
        const readyIntents = collectUniqueReadyIntents(intents);
        if (readyIntents.length === 0 || !isObjectLike(messageObj)) {
            return createSubmissionReceipt({ completion: Promise.resolve(EMPTY_BATCH_RESULT) });
        }

        const entries = [];
        const duplicateCompletions = new Set();
        let duplicateCount = 0;

        for (const intent of readyIntents) {
            const slotKey = String(intent?.slotKey || '').trim();
            if (!slotKey) continue;

            let artifactBinding;
            try {
                // Pin before scheduling any task. A runtime import may finish after
                // the user switches chats, but the paid task still belongs to this
                // exact message branch and stable image slot.
                artifactBinding = pinArtifactBinding(messageObj, slotKey, context);
            } catch (error) {
                reportDispatchError(onError, error, {
                    messageId: Number(messageId),
                    messageObj,
                    intentCount: 1,
                    slotKey,
                });
                continue;
            }

            const records = getBindingRecords(recordsByMessage, messageObj, artifactBinding);
            const existing = records.get(slotKey);
            if (existing) {
                duplicateCount++;
                if (existing.completion) duplicateCompletions.add(existing.completion);
                continue;
            }

            const record = {
                state: 'reserved',
                completion: null,
                jobId: '',
                artifactBinding,
                projectionText: String(intent.projectionText),
                promptRevision: stableId(String(intent.projectionText)),
            };
            records.set(slotKey, record);
            entries.push({
                intent: Object.freeze({ ...intent, slotKey }),
                slotKey,
                artifactBinding,
                records,
                record,
            });
        }

        if (entries.length === 0) {
            return createSubmissionReceipt({
                duplicateCount,
                completion: combineDuplicateCompletions(duplicateCompletions, duplicateCount),
            });
        }

        const batchContext = {
            messageId,
            messageObj,
            settingsSnapshot,
            duplicateCount,
        };
        // The scheduling function itself is invoked from a microtask. This makes
        // submission non-blocking even when an injected scheduler executes its
        // callback synchronously or throws before returning a Promise.
        pendingMessages.add(messageObj);
        const completion = Promise.resolve()
            .then(() => scheduleTask(() => executeBatch(entries, batchContext)))
            .catch(error => failBatch(entries, error, batchContext));
        for (const entry of entries) entry.record.completion = completion;
        activeCompletions.add(completion);
        completion.finally(() => {
            activeCompletions.delete(completion);
            releasePendingMessageIfSettled(recordsByMessage, pendingMessages, messageObj);
        });

        return createSubmissionReceipt({
            accepted: true,
            intentCount: entries.length,
            duplicateCount,
            completion,
        });
    }

    async function executeBatch(entries, {
        messageId,
        messageObj,
        duplicateCount,
        settingsSnapshot,
    }) {
        try {
            if (!isCurrentBatch(entries)) {
                return abandonBatch(entries, { duplicateCount });
            }
            const runtime = getReadyRuntime?.() || await loadRuntime(entries[0].artifactBinding);
            if (!isCurrentBatch(entries)) {
                return abandonBatch(entries, { duplicateCount });
            }
            const queue = runtime?.queueNovelAiPromptsFromRawImageIntents;
            if (typeof queue !== 'function') {
                throw new Error('MemoryTable image runtime does not expose raw image intent dispatch');
            }

            const artifactBindingsBySlot = new Map(
                entries.map(entry => [entry.slotKey, entry.artifactBinding]),
            );
            const queued = await queue.call(runtime, entries.map(entry => entry.intent), {
                messageId: Number(messageId),
                messageObj,
                artifactBindingsBySlot,
                settingsSnapshot,
                force: false,
                silent: true,
            });
            const jobIds = Array.isArray(queued) ? [...queued] : [];
            if (jobIds.length !== entries.length) {
                throw new Error(`MemoryTable image runtime accepted ${jobIds.length}/${entries.length} raw image intents`);
            }

            for (let index = 0; index < entries.length; index++) {
                entries[index].record.state = 'accepted';
                entries[index].record.jobId = String(jobIds[index] || '');
            }
            return createBatchResult({
                accepted: true,
                intentCount: entries.length,
                duplicateCount,
                jobIds,
            });
        } catch (error) {
            return failBatch(entries, error, {
                messageId,
                messageObj,
                duplicateCount,
            });
        }
    }

    function failBatch(entries, error, {
        messageId,
        messageObj,
        duplicateCount,
    }) {
        releaseBatchReservations(entries);
        reportDispatchError(onError, error, {
            messageId: Number(messageId),
            messageObj,
            intentCount: entries.length,
        });
        return createBatchResult({
            accepted: false,
            intentCount: entries.length,
            duplicateCount,
        });
    }

    function abandonBatch(entries, { duplicateCount = 0 } = {}) {
        releaseBatchReservations(entries);
        return createBatchResult({
            accepted: false,
            intentCount: entries.length,
            duplicateCount,
        });
    }

    function resetMessage(messageObj) {
        if (!isObjectLike(messageObj)) return false;
        pendingMessages.delete(messageObj);
        const branches = recordsByMessage.get(messageObj);
        if (!branches) return false;
        // Invalidate reservations synchronously. A batch that is still waiting on
        // the optional runtime import observes the cleared record before it can
        // register any paid image task. Already accepted GenerationTasks are not
        // cancelled and retain their original pinned branch semantics.
        for (const records of branches.values()) records.clear();
        recordsByMessage.delete(messageObj);
        return true;
    }

    function resetInvalidPendingBindings(chat) {
        const liveMessages = new Set((Array.isArray(chat) ? chat : []).filter(isObjectLike));
        let invalidated = 0;

        for (const messageObj of [...pendingMessages]) {
            const branches = recordsByMessage.get(messageObj);
            if (!branches) {
                pendingMessages.delete(messageObj);
                continue;
            }

            const messageIsLive = liveMessages.has(messageObj);
            for (const [branchKey, records] of branches) {
                for (const [slotKey, record] of records) {
                    if (record?.state !== 'reserved') continue;
                    if (messageIsLive && isPinnedBindingResolvable(record.artifactBinding)) continue;
                    records.delete(slotKey);
                    invalidated++;
                }
                if (records.size === 0) branches.delete(branchKey);
            }

            if (branches.size === 0) recordsByMessage.delete(messageObj);
            releasePendingMessageIfSettled(recordsByMessage, pendingMessages, messageObj);
        }

        return invalidated;
    }

    async function whenIdle() {
        const results = [];
        while (activeCompletions.size > 0) {
            const current = [...activeCompletions];
            results.push(...await Promise.all(current));
        }
        return Object.freeze(results);
    }

    function getState() {
        return Object.freeze({
            activeCompletionCount: activeCompletions.size,
            pendingMessageCount: pendingMessages.size,
        });
    }

    function reconcileImageIntents(intents, messageObj) {
        const records = recordsByMessage.get(messageObj)?.get(getActiveMessageBranchId(messageObj));
        return intents.map(intent => {
            const accepted = records?.get(intent.slotKey);
            const sourcePromptRevision = stableId(String(intent.projectionText));
            // Acceptance fixes the paid task's prompt. A later host rewrite may
            // move its token, but must neither relabel that task nor spend again.
            return Object.freeze({
                ...intent,
                projectionText: accepted?.projectionText ?? intent.projectionText,
                ready: accepted ? true : intent.ready,
                unresolvedToken: accepted ? null : intent.unresolvedToken,
                error: accepted ? null : intent.error,
                promptRevision: accepted?.promptRevision ?? sourcePromptRevision,
                sourcePromptRevision,
            });
        });
    }

    return Object.freeze({
        submit,
        resetMessage,
        resetInvalidPendingBindings,
        whenIdle,
        getState,
        reconcileImageIntents,
    });
}

function collectUniqueReadyIntents(intents) {
    const result = [];
    const seenSlotKeys = new Set();
    for (const intent of Array.isArray(intents) ? intents : []) {
        if (intent?.ready !== true) continue;
        const slotKey = String(intent?.slotKey || '').trim();
        if (!slotKey || seenSlotKeys.has(slotKey)) continue;
        seenSlotKeys.add(slotKey);
        result.push(intent);
    }
    return result;
}

function getBindingRecords(recordsByMessage, messageObj, binding) {
    let branches = recordsByMessage.get(messageObj);
    if (!branches) {
        branches = new Map();
        recordsByMessage.set(messageObj, branches);
    }

    const branchKey = createBindingBranchKey(binding);
    let records = branches.get(branchKey);
    if (!records) {
        records = new Map();
        branches.set(branchKey, records);
    }
    return records;
}

function createBindingBranchKey(binding) {
    return String(binding?.branchId || 'message');
}

function isCurrentBatch(entries) {
    return entries.every(entry => entry.records.get(entry.slotKey) === entry.record);
}

function releaseBatchReservations(entries) {
    for (const entry of entries) {
        if (entry.records.get(entry.slotKey) === entry.record) {
            entry.records.delete(entry.slotKey);
        }
    }
}

function releasePendingMessageIfSettled(recordsByMessage, pendingMessages, messageObj) {
    if (!isObjectLike(messageObj)) return;
    const branches = recordsByMessage.get(messageObj);
    if (!branches || !hasReservedRecords(branches)) {
        pendingMessages.delete(messageObj);
    }
}

function hasReservedRecords(branches) {
    for (const records of branches?.values?.() || []) {
        for (const record of records.values()) {
            if (record?.state === 'reserved') return true;
        }
    }
    return false;
}

function isPinnedBindingResolvable(binding) {
    if (!isObjectLike(binding?.messageObj)) return false;
    const branchId = String(binding?.branchId || '').trim();
    if (!branchId) return false;
    return Boolean(resolveMessageBranch(binding.messageObj, {
        branchId,
        preferredSwipeId: binding.swipeId,
    }));
}

function combineDuplicateCompletions(completions, duplicateCount) {
    if (completions.size === 0) {
        return Promise.resolve(createBatchResult({ duplicateCount }));
    }
    return Promise.all([...completions]).then(results => createBatchResult({
        accepted: results.some(result => result?.accepted === true),
        duplicateCount,
        jobIds: [...new Set(results.flatMap(result => result?.jobIds || []))],
    }));
}

function createSubmissionReceipt({
    accepted = false,
    intentCount = 0,
    duplicateCount = 0,
    completion,
} = {}) {
    return Object.freeze({
        accepted: accepted === true,
        intentCount: Math.max(0, Number(intentCount) || 0),
        duplicateCount: Math.max(0, Number(duplicateCount) || 0),
        completion: completion || Promise.resolve(EMPTY_BATCH_RESULT),
    });
}

function createBatchResult({
    accepted = false,
    intentCount = 0,
    duplicateCount = 0,
    jobIds = [],
} = {}) {
    return Object.freeze({
        accepted: accepted === true,
        intentCount: Math.max(0, Number(intentCount) || 0),
        duplicateCount: Math.max(0, Number(duplicateCount) || 0),
        jobIds: Object.freeze(Array.isArray(jobIds) ? [...jobIds] : []),
    });
}

function scheduleBackgroundTask(callback) {
    // submit() already crosses a Promise microtask before invoking this adapter.
    // Execute immediately there so runtime loading starts before the next host
    // paint without ever extending the STREAM_TOKEN_RECEIVED listener itself.
    return callback();
}

function reportDispatchError(handler, error, context) {
    try {
        handler?.(error, context);
    } catch (reportError) {
        console.error('[MemoryTable] 源流图片任务错误处理器失败:', reportError);
    }
}

function isObjectLike(value) {
    return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function requireFunction(value, name) {
    if (typeof value !== 'function') {
        throw new TypeError(`RawImageIntentDispatcher requires ${name}`);
    }
}

function defaultDispatchErrorHandler(error) {
    console.error('[MemoryTable] 源流图片任务提交失败:', error);
}
