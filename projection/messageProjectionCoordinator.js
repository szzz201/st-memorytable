/**
 * Coalesce source projections for the host's numbered messages.
 * Each record owns its layers, pending request and active DOM projection.
 * Removing a record ends that ownership, even while an old dependency loads.
 */
import { getMessageId as getMessageIdFromRoot, getMessageTextElement, normalizeChatId } from '../host/messageDom.js';

const DEFAULT_REASON = 'projection-requested';

export function createMessageProjectionCoordinator({
    resolveMessageRoot = getMessageTextElement,
    projectMessageRoot = () => { throw new Error('MemoryTable 消息投影器尚未配置'); },
    requestAnimationFrameFn = callback => requestAnimationFrame(callback),
    cancelAnimationFrameFn = handle => cancelAnimationFrame(handle),
    onError = defaultProjectionErrorHandler,
} = {}) {
    const hooks = { resolveMessageRoot, projectMessageRoot, requestAnimationFrameFn, cancelAnimationFrameFn, onError };
    for (const [name, value] of Object.entries(hooks)) requireFunction(value, name);
    let records = new Map();
    const pending = new Set();
    let frame = null;
    let disposed = false;

    function configure(options = {}) {
        for (const name of Object.keys(hooks)) {
            if (!Object.hasOwn(options, name)) continue;
            requireFunction(options[name], name);
            hooks[name] = options[name];
        }
        disposed = false;
        return api;
    }

    function getRecord(id) {
        let record = records.get(id);
        if (!record) {
            record = { id, layers: Object.create(null), reasons: new Set(), running: null, deferred: 0 };
            records.set(id, record);
        }
        return record;
    }

    function owns(record) { return !disposed && records.get(record.id) === record; }
    function hasLayers(record) { return Object.keys(record.layers).length > 0; }
    function readState(record) { return Object.freeze({ ...record?.layers }); }

    function releaseIdleRecord(record) {
        if (owns(record) && !hasLayers(record) && !record.running && !record.deferred && !pending.has(record)) records.delete(record.id);
    }

    function setLayer(messageId, layerName, value, { schedule = true, reason = layerName } = {}) {
        const id = normalizeChatId(messageId);
        const name = String(layerName || '').trim();
        if (id === null || !name) return false;
        const record = getRecord(id);
        if (value === null || value === undefined) delete record.layers[name];
        else record.layers[name] = value;
        if (schedule) requestMessage(id, reason);
        else releaseIdleRecord(record);
        return true;
    }

    function clearLayer(messageId, layerName, { schedule = false, reason = 'layer-cleared' } = {}) {
        return setLayer(messageId, layerName, null, { schedule, reason });
    }

    function clearMessage(messageId, { schedule = false, reason = 'message-state-cleared' } = {}) {
        const id = normalizeChatId(messageId);
        if (id === null) return false;
        const record = records.get(id);
        const changed = records.delete(id);
        pending.delete(record);
        if (schedule) requestMessage(id, reason);
        return changed;
    }

    function cancelFrame() {
        const scheduled = frame;
        frame = null;
        if (scheduled) scheduled.cancel(scheduled.handle);
    }

    function clearAllMessages() {
        const count = records.size;
        records.clear();
        pending.clear();
        cancelFrame();
        return count;
    }

    function getMessageState(messageId) {
        return readState(records.get(normalizeChatId(messageId)));
    }

    function requestMessage(messageId, reason = DEFAULT_REASON) {
        const id = normalizeChatId(messageId);
        if (disposed || id === null) return false;
        const record = getRecord(id);
        record.reasons.add(reason);
        pending.add(record);
        scheduleFrame();
        return true;
    }

    function requestRoot(root, reason = DEFAULT_REASON) {
        const id = getMessageIdFromRoot(root);
        return id !== null && requestMessage(id, reason);
    }

    // Host DOM commits run in the MutationObserver checkpoint, before painting.
    function commitRoot(root, reason = 'host-dom-commit') {
        const id = getMessageIdFromRoot(root);
        if (disposed || id === null) return false;
        const record = getRecord(id);
        record.reasons.add(reason);
        pending.delete(record);
        project(record, root, performance.now(), 2);
        return true;
    }

    function requestAll(scope = globalThis.document, reason = 'all-visible-messages') {
        if (disposed || !scope) return 0;
        const roots = scope.matches?.('.mes_text') ? [scope] : [...scope.querySelectorAll('.mes_text')];
        let count = 0;
        for (const root of roots) if (requestRoot(root, reason)) count++;
        return count;
    }

    function scheduleFrame() {
        if (disposed || frame) return;
        const scheduled = { handle: null, cancel: hooks.cancelAnimationFrameFn };
        frame = scheduled;
        try {
            scheduled.handle = hooks.requestAnimationFrameFn(timestamp => {
                if (frame !== scheduled) return;
                frame = null;
                flushFrame(timestamp);
            });
        } catch (error) {
            frame = null;
            throw error;
        }
    }

    function flushFrame(timestamp = performance.now()) {
        cancelFrame();
        if (disposed) return 0;
        const batch = [...pending];
        pending.clear();
        let count = 0;
        for (const record of batch) {
            if (!owns(record)) continue;
            const root = hooks.resolveMessageRoot(record.id);
            if (root) {
                if (project(record, root, timestamp, 1)) count++;
            } else {
                record.reasons.clear();
                releaseIdleRecord(record);
            }
        }
        return count;
    }

    function project(record, root, timestamp, priority) {
        if (record.running?.root === root) {
            record.deferred = Math.max(record.deferred, priority);
            return false;
        }
        // A replacement root owns a new run. The old run's completion cannot
        // release this run or reapply its captured source to the replacement.
        const run = { root };
        record.running = run;
        record.deferred = 0;
        const isCurrent = () => owns(record) && record.running === run;
        const context = {
            messageId: record.id, state: readState(record), reasons: [...record.reasons], timestamp,
            isCurrent, getCurrentState: () => readState(record),
        };
        record.reasons.clear();
        const fail = error => {
            finish(true);
            hooks.onError(error, { messageId: record.id, root, reasons: context.reasons });
        };
        const finish = failed => {
            if (!isCurrent()) return;
            record.running = null;
            const deferred = record.deferred;
            record.deferred = 0;
            if (failed) {
                pending.delete(record);
                record.reasons.clear();
            } else if (deferred === 2) {
                pending.delete(record);
                const currentRoot = hooks.resolveMessageRoot(record.id);
                if (currentRoot) project(record, currentRoot, performance.now(), 2);
            } else if (deferred === 1) {
                pending.add(record);
                scheduleFrame();
            }
            releaseIdleRecord(record);
        };

        let result;
        try { result = hooks.projectMessageRoot(root, context); }
        catch (error) { fail(error); return true; }
        if (result && typeof result.then === 'function') {
            Promise.resolve(result).then(() => finish(false), fail);
        } else finish(false);
        return true;
    }

    function dispose({ clearLayers = true } = {}) {
        disposed = true;
        pending.clear();
        cancelFrame();
        const retained = clearLayers ? [] : [...records.values()].filter(hasLayers);
        records = new Map(retained.map(record => [record.id, {
            id: record.id, layers: record.layers, reasons: new Set(), running: null, deferred: 0,
        }]));
    }

    function getState() {
        const entries = [...records.values()];
        return {
            pendingMessageCount: pending.size,
            runningMessageCount: entries.filter(record => record.running).length,
            deferredMessageCount: entries.filter(record => record.deferred === 1).length,
            deferredCommitMessageCount: entries.filter(record => record.deferred === 2).length,
            layerMessageCount: entries.filter(hasLayers).length,
            hasScheduledFrame: frame !== null,
            disposed,
        };
    }

    const api = { configure, setLayer, clearLayer, clearMessage, clearAllMessages, getMessageState,
        requestMessage, requestRoot, commitRoot, requestAll, flushFrame, dispose, getState };
    return api;
}

const messageProjectionCoordinator = createMessageProjectionCoordinator();

export function configureMessageProjectionCoordinator(options = {}) {
    return messageProjectionCoordinator.configure(options);
}

export function setMessageProjectionLayer(messageId, layerName, value, options = {}) {
    return messageProjectionCoordinator.setLayer(messageId, layerName, value, options);
}

export function clearMessageProjectionLayer(messageId, layerName, options = {}) {
    return messageProjectionCoordinator.clearLayer(messageId, layerName, options);
}

export function clearMessageProjectionState(messageId, options = {}) {
    return messageProjectionCoordinator.clearMessage(messageId, options);
}

export function clearAllMessageProjectionStates() {
    return messageProjectionCoordinator.clearAllMessages();
}

export function getMessageProjectionState(messageId) {
    return messageProjectionCoordinator.getMessageState(messageId);
}

export function requestMessageProjection(messageId, reason) {
    return messageProjectionCoordinator.requestMessage(messageId, reason);
}

export function commitMessageRootProjection(root, reason) {
    return messageProjectionCoordinator.commitRoot(root, reason);
}

export function requestAllMessageProjections(scope, reason) {
    return messageProjectionCoordinator.requestAll(scope, reason);
}

function requireFunction(value, name) {
    if (typeof value !== 'function') throw new TypeError(`消息投影 ${name} 必须是函数`);
}

function defaultProjectionErrorHandler(error, context) {
    console.error('[MemoryTable] 消息差量投影失败:', context, error);
}
