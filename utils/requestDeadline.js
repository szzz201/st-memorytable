/** Abortable total and inactivity budgets, also usable with non-cooperative adapters. */
export function createRequestDeadline({ signal: external, idleMs = 0, totalMs = 60000 } = {}) {
    const controller = new AbortController();
    let idleTimer = null;
    let totalTimer = null;
    let disposed = false;
    const expire = reason => {
        const error = new Error(reason);
        error.name = 'TimeoutError';
        error.code = 'REQUEST_TIMEOUT';
        controller.abort(error);
    };
    const markActivity = () => {
        if (disposed || controller.signal.aborted) return;
        clearTimeout(idleTimer);
        if (Number.isFinite(idleMs) && idleMs > 0) idleTimer = setTimeout(() => expire('请求等待数据超时'), idleMs);
    };
    const abortExternal = () => controller.abort(external.reason);
    if (external?.aborted) abortExternal();
    else external?.addEventListener('abort', abortExternal, { once: true });
    if (!controller.signal.aborted) {
        if (Number.isFinite(totalMs) && totalMs > 0) totalTimer = setTimeout(() => expire('请求超过总时间上限'), totalMs);
        markActivity();
    }
    return {
        signal: controller.signal,
        markActivity,
        cleanup() {
            disposed = true;
            clearTimeout(idleTimer);
            clearTimeout(totalTimer);
            external?.removeEventListener('abort', abortExternal);
        },
    };
}
export function abortReason(signal) {
    if (signal?.reason instanceof Error) return signal.reason;
    const error = new Error('请求已取消');
    error.name = 'AbortError';
    error.code = 'REQUEST_CANCELLED';
    error.retryable = false;
    return error;
}
export function awaitWithSignal(promise, signal) {
    if (!signal) return Promise.resolve(promise);
    return new Promise((resolve, reject) => {
        const abort = () => reject(abortReason(signal));
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
        Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}
export function sleepWithSignal(ms, signal) {
    let timer;
    return awaitWithSignal(new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, ms)); }), signal)
        .finally(() => clearTimeout(timer));
}
