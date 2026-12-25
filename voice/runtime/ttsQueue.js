/** 同一语音连接与模型共用的 FIFO 并发队列；识别请求不进入此队列。 */
function createTtsQueue(maxConcurrency) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) throw new TypeError('TTS 最大并发量必须为正整数');
    let limit = maxConcurrency;
    let active = 0;
    const pending = [];
    const idle = new Set();

    function drain() {
        while (active < limit && pending.length) {
            const task = pending.shift();
            task.signal?.removeEventListener('abort', task.cancel);
            if (task.signal?.aborted) {
                task.reject(task.signal.reason);
                continue;
            }
            active++;
            Promise.resolve().then(task.run).then(task.resolve, task.reject).finally(() => {
                active--;
                drain();
            });
        }
        if (active === 0 && pending.length === 0) {
            for (const resolve of idle) resolve();
            idle.clear();
        }
    }

    return {
        enqueue(run, { signal } = {}) {
            signal?.throwIfAborted();
            return new Promise((resolve, reject) => {
                const task = { run, signal, resolve, reject };
                task.cancel = () => {
                    pending.splice(pending.indexOf(task), 1);
                    reject(signal.reason);
                    drain();
                };
                signal?.addEventListener('abort', task.cancel, { once: true });
                pending.push(task);
                drain();
            });
        },
        setConcurrency(value) {
            if (!Number.isInteger(value) || value < 1) throw new TypeError('TTS 最大并发量必须为正整数');
            limit = value;
            drain();
        },
        getState: () => ({ active, pending: pending.length, limit }),
        whenIdle() {
            return active === 0 && pending.length === 0 ? Promise.resolve() : new Promise(resolve => idle.add(resolve));
        },
    };
}

const queues = new Map();

export function getTtsQueue(connection, maxConcurrency) {
    const key = JSON.stringify([connection.adapter, connection.baseUrl, connection.apiKey, connection.model]);
    if (!queues.has(key)) queues.set(key, createTtsQueue(maxConcurrency));
    return queues.get(key);
}
