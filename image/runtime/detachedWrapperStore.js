/**
 * Temporarily detached image wrapper store.
 *
 * SillyTavern replaces `.mes_text` during streaming. The complete wrapper,
 * including its decoded image and Object URL owner, is retained for a short
 * lease so the next projection can move the same node back to its natural
 * paragraph anchor. Resources are disposed only when the lease expires or the
 * store is explicitly cleared.
 *
 * @module imageGen/detachedWrapperStore
 */

import {
    releaseImageWrapperRetention,
    retainImageWrapper,
} from './imageWrapperRetention.js';

const WRAPPER_SELECTOR = '.memorytable-nai-wrapper[data-memorytable-inline-key]';
const DEFAULT_DETACHED_WRAPPER_RETENTION_MS = 10000;

export function createDetachedWrapperStore({
    disposeWrapper,
    retentionMs = DEFAULT_DETACHED_WRAPPER_RETENTION_MS,
    setTimeoutFn = globalThis.setTimeout.bind(globalThis),
    clearTimeoutFn = globalThis.clearTimeout.bind(globalThis),
    queueMicrotaskFn = globalThis.queueMicrotask.bind(globalThis),
} = {}) {
    const entriesByInlineKey = new Map();
    if (!Number.isFinite(retentionMs) || retentionMs < 0) throw new RangeError('图片节点保留时间必须是非负数');
    const leaseDuration = retentionMs;
    let disposeWrapperRef = disposeWrapper;

    function configure(options = {}) {
        if (typeof options.disposeWrapper !== 'function') throw new TypeError('图片节点释放器必须是函数');
        disposeWrapperRef = options.disposeWrapper;
        return api;
    }

    function collect(nodes) {
        const wrappers = collectUniqueWrappers(nodes);
        let retainedCount = 0;
        for (const wrapper of wrappers) {
            if (wrapper?.isConnected === true) continue;
            const inlineKey = normalizeInlineKey(wrapper?.dataset?.memorytableInlineKey);
            if (!inlineKey) continue;
            retain(inlineKey, wrapper);
            retainedCount++;
        }
        return retainedCount;
    }

    function take(inlineKey) {
        const key = normalizeInlineKey(inlineKey);
        if (!key) return null;
        const entry = entriesByInlineKey.get(key);
        if (!entry) return null;

        entriesByInlineKey.delete(key);
        cancelEntryTimer(entry);
        const wrapper = entry.wrapper;
        if (!isReusableDetachedWrapper(wrapper)) {
            releaseImageWrapperRetention(wrapper);
            if (wrapper?.isConnected !== true) disposeWrapperResources(wrapper);
            return null;
        }

        // The current projection paths reinsert claimed wrappers synchronously.
        // Keep the lease until the microtask checkpoint so renderer updates that
        // race with host replacement still target the original wrapper.
        scheduleClaimRelease(wrapper);
        return wrapper;
    }

    function clear() {
        const pending = [...entriesByInlineKey.values()];
        entriesByInlineKey.clear();
        for (const entry of pending) disposeEntry(entry);
        return pending.length;
    }

    function getState() {
        return Object.freeze({
            size: entriesByInlineKey.size,
            inlineKeys: Object.freeze([...entriesByInlineKey.keys()]),
            retentionMs: leaseDuration,
        });
    }

    function retain(inlineKey, wrapper) {
        const previous = entriesByInlineKey.get(inlineKey);
        if (previous?.wrapper === wrapper) {
            cancelEntryTimer(previous);
            previous.timer = scheduleExpiration(inlineKey, previous);
            return;
        }
        if (previous) {
            entriesByInlineKey.delete(inlineKey);
            disposeEntry(previous);
        }

        retainImageWrapper(wrapper);
        const entry = { inlineKey, wrapper, timer: null };
        entry.timer = scheduleExpiration(inlineKey, entry);
        entriesByInlineKey.set(inlineKey, entry);
    }

    function scheduleExpiration(inlineKey, entry) {
        return setTimeoutFn(() => {
            if (entriesByInlineKey.get(inlineKey) !== entry) return;
            entriesByInlineKey.delete(inlineKey);
            disposeEntry(entry, { cancelTimer: false });
        }, leaseDuration);
    }

    function scheduleClaimRelease(wrapper) {
        const release = () => {
            releaseImageWrapperRetention(wrapper);
            if (wrapper?.isConnected !== true) disposeWrapperResources(wrapper);
        };
        queueMicrotaskFn(release);
    }

    function disposeEntry(entry, { cancelTimer = true } = {}) {
        if (!entry) return;
        if (cancelTimer) cancelEntryTimer(entry);
        releaseImageWrapperRetention(entry.wrapper);
        if (entry.wrapper?.isConnected !== true) disposeWrapperResources(entry.wrapper);
    }

    function cancelEntryTimer(entry) {
        if (entry?.timer === null || entry?.timer === undefined) return;
        clearTimeoutFn(entry.timer);
        entry.timer = null;
    }

    function disposeWrapperResources(wrapper) {
        if (!wrapper) return;
        disposeWrapperRef(wrapper);
    }

    const api = {
        clear,
        collect,
        configure,
        getState,
        take,
    };
    return api;
}

const detachedWrapperStore = createDetachedWrapperStore();

export function configureDetachedWrapperStore(options = {}) {
    return detachedWrapperStore.configure(options);
}

export function takeDetachedJobWrapper(inlineKey) {
    return detachedWrapperStore.take(inlineKey);
}

export function collectDetachedJobWrappers(nodes) {
    return detachedWrapperStore.collect(nodes);
}

export function clearDetachedJobWrappers() {
    return detachedWrapperStore.clear();
}

function collectUniqueWrappers(nodes) {
    const wrappers = new Set();
    for (const node of nodes || []) {
        if (!isElementLike(node)) continue;
        if (node.matches?.(WRAPPER_SELECTOR)) wrappers.add(node);
        for (const wrapper of node.querySelectorAll?.(WRAPPER_SELECTOR) || []) {
            wrappers.add(wrapper);
        }
    }
    return wrappers;
}

function isReusableDetachedWrapper(wrapper) {
    return isElementLike(wrapper) && wrapper.isConnected !== true;
}

function isElementLike(value) {
    return Boolean(
        value
        && (value.nodeType === 1 || typeof value.matches === 'function')
        && typeof value.querySelectorAll === 'function',
    );
}

function normalizeInlineKey(value) {
    return String(value ?? '').trim();
}
