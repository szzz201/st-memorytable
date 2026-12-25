/**
 * NovelAI 独立生成任务的串行队列。
 *
 * 队列只负责串行和请求冷却。任务一旦登记便会运行到完成；聊天、消息、
 * swipe 和 DOM 可见性不属于任务取消条件，也不存在排队 TTL。
 *
 * @module imageGen/generationQueue
 */

import { sleep } from './imageDomUtils.js';

const GENERATION_COOLDOWN_MS = 1000;

export function createGenerationQueue({
    cooldownMs = GENERATION_COOLDOWN_MS,
    now = () => Date.now(),
    sleepFn = sleep,
} = {}) {
    if (typeof now !== 'function') throw new TypeError('GenerationQueue requires now to be a function');
    if (typeof sleepFn !== 'function') throw new TypeError('GenerationQueue requires sleepFn to be a function');

    const normalizedCooldownMs = Math.max(0, Number(cooldownMs) || 0);
    let queueTail = Promise.resolve();
    let lastGenerationAt = 0;

    function enqueue(item) {
        const task = normalizeGenerationQueueItem(item);
        const run = queueTail.catch(() => undefined).then(async () => {
            const waitMs = Math.max(0, lastGenerationAt + normalizedCooldownMs - Number(now()));
            if (waitMs > 0) await sleepFn(waitMs);

            try {
                return await task.run();
            } finally {
                lastGenerationAt = Number(now());
            }
        });
        // 队列尾只保存“已完成”信号，不保留上一张图片的 task result / Blob。
        queueTail = run.then(() => undefined, () => undefined);
        return run;
    }

    async function whenIdle() {
        while (true) {
            const observed = queueTail;
            await observed;
            if (observed === queueTail) return;
        }
    }

    return Object.freeze({ enqueue, whenIdle });
}

const defaultGenerationQueue = createGenerationQueue();

export function enqueueGeneration(item) {
    return defaultGenerationQueue.enqueue(item);
}

function normalizeGenerationQueueItem(item) {
    if (!item || typeof item !== 'object' || typeof item.run !== 'function') {
        throw new TypeError('enqueueGeneration requires an ImageGenerationTask queue item');
    }

    return Object.freeze({
        id: String(item.id || ''),
        requestKey: String(item.requestKey || ''),
        artifactId: String(item.artifactId || ''),
        run: item.run,
    });
}
