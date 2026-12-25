/**
 * Optional runtime module loading primitives.
 *
 * Importing and initializing are deliberately separate: idle preload may fetch,
 * parse and evaluate a module, but it must not start observers, caches or network
 * work. Feature entrypoints call the module's explicit init function themselves.
 *
 * @module core/optionalModuleLoader
 */

import { createRequestDeadline, awaitWithSignal } from './requestDeadline.js';

export async function loadOptionalRuntimeWithDeadline(load, timeoutMs = 30000) {
    const deadline = createRequestDeadline({ totalMs: timeoutMs });
    try { return await awaitWithSignal(load(), deadline.signal); } finally { deadline.cleanup(); }
}

export function createMemoizedModuleLoader(importModule) {
    if (typeof importModule !== 'function') {
        throw new TypeError('createMemoizedModuleLoader requires an importer function');
    }

    let moduleValue;
    let loadPromise = null;

    function load() {
        if (moduleValue !== undefined) return Promise.resolve(moduleValue);
        if (loadPromise) return loadPromise;

        loadPromise = Promise.resolve()
            .then(() => importModule())
            .then(value => {
                moduleValue = value;
                return value;
            })
            .catch(error => {
                loadPromise = null;
                throw error;
            });
        return loadPromise;
    }

    return Object.freeze({
        load,
        preload: load,
        peek: () => moduleValue,
        isLoaded: () => moduleValue !== undefined,
    });
}

/**
 * Creates a lazy feature boundary whose module import and one-time activation
 * are separate operations. `preload()` only imports/evaluates the module;
 * `use()` shares that same promise and runs the explicit initializer once.
 */
export function createOptionalFeatureHandle(importModule, {
    initialize = null,
} = {}) {
    const loader = createMemoizedModuleLoader(importModule);
    const initializeFeature = typeof initialize === 'function' ? initialize : null;
    let initialized = false;
    let initializePromise = null;

    async function use() {
        const moduleValue = await loader.load();
        if (!initializeFeature || initialized) return moduleValue;

        if (!initializePromise) {
            initializePromise = Promise.resolve()
                .then(() => initializeFeature(moduleValue))
                .then(() => {
                    initialized = true;
                    return moduleValue;
                })
                .catch(error => {
                    initializePromise = null;
                    throw error;
                });
        }
        return initializePromise;
    }

    return Object.freeze({
        preload: loader.preload,
        load: loader.load,
        use,
        peek: loader.peek,
        isLoaded: loader.isLoaded,
        isInitialized: () => initialized,
    });
}

export function scheduleIdleModulePreload(loaders, {
    requestIdleCallbackFn = globalThis.requestIdleCallback?.bind(globalThis),
    cancelIdleCallbackFn = globalThis.cancelIdleCallback?.bind(globalThis),
    setTimeoutFn = globalThis.setTimeout?.bind(globalThis),
    clearTimeoutFn = globalThis.clearTimeout?.bind(globalThis),
    timeout = null,
    fallbackDelay = 1000,
    onError = error => console.warn('[MemoryTable] 可选模块预加载失败:', error),
} = {}) {
    const queue = (Array.isArray(loaders) ? loaders : [])
        .map(normalizeLoader)
        .filter(Boolean);
    let cancelled = false;
    let handle = null;
    let handleKind = '';

    const scheduleNext = () => {
        if (cancelled || queue.length === 0) return;
        if (typeof requestIdleCallbackFn === 'function') {
            handleKind = 'idle';
            handle = Number.isFinite(Number(timeout)) && Number(timeout) >= 0
                ? requestIdleCallbackFn(runOne, { timeout: Number(timeout) })
                : requestIdleCallbackFn(runOne);
            return;
        }
        if (typeof setTimeoutFn === 'function') {
            handleKind = 'timeout';
            handle = setTimeoutFn(
                () => runOne(createFallbackDeadline()),
                Math.max(0, Number(fallbackDelay) || 0),
            );
        }
    };

    const runOne = async () => {
        handle = null;
        handleKind = '';
        if (cancelled) return;

        const loader = queue.shift();
        try {
            await loader.preload();
        } catch (error) {
            onError?.(error);
        }
        scheduleNext();
    };

    scheduleNext();

    return Object.freeze({
        cancel() {
            if (cancelled) return;
            cancelled = true;
            if (handleKind === 'idle') cancelIdleCallbackFn?.(handle);
            if (handleKind === 'timeout') clearTimeoutFn?.(handle);
            handle = null;
            handleKind = '';
            queue.length = 0;
        },
        get pendingCount() {
            return queue.length;
        },
    });
}

function normalizeLoader(value) {
    if (value && typeof value.preload === 'function') return value;
    if (typeof value === 'function') return { preload: value };
    return null;
}

function createFallbackDeadline() {
    return {
        didTimeout: false,
        timeRemaining: () => 0,
    };
}
