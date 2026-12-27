/** 决定什么时候保存聊天。写入由酒馆原生保存完成，一次写入覆盖此前的全部修改。 */
import { getContext } from '/scripts/extensions.js';
import { isChatSaving, isGenerating } from '/script.js';
import { captureHostChatIdentity, hasActiveHostChat, isHostChatIdentityCurrent } from './hostGenerationContract.js';
import { PersistenceCoordinator } from '../utils/persistenceCoordinator.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { getActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { createRequestDeadline, awaitWithSignal } from '../utils/requestDeadline.js';
import { notify } from '../utils/notifications.js';

const QUIET_MS = 1000;
const MAX_REPLY_WAIT_MS = 10000;
const POLL_MS = 250;

const queuesByMetadata = new WeakMap();
const workByMessage = new WeakMap();

/** 用户操作和历史恢复的修改：停手一秒就写。 */
export function requestChatSave({ transactionKey = 'memorytable:mutation' } = {}) {
    return requestSave(transactionKey, true);
}

/** 回复自己产生的内容：等这条回复的图片和语音都有了结果，再一起写。 */
export function requestReplySave({ transactionKey, verify }) {
    return requestSave(transactionKey, false, verify);
}

/** 任务可能在切换聊天后才启动，始终使用接受任务时绑定的消息和分支。 */
export function trackReplyWork(message, branchId) {
    let counts = workByMessage.get(message);
    if (!counts) {
        counts = new Map();
        workByMessage.set(message, counts);
    }
    counts.set(branchId, (counts.get(branchId) ?? 0) + 1);
    return () => {
        const remaining = counts.get(branchId) - 1;
        if (remaining) counts.set(branchId, remaining);
        else counts.delete(branchId);
    };
}

function hasPendingReplyWork(context) {
    const message = context.chat.at(-1);
    return workByMessage.get(message)?.has(getActiveMessageBranchId(message));
}

/** 不再等待，立即写入当前聊天尚未保存的修改。 */
export function flushPendingChatSave() {
    return queuesByMetadata.get(getContext()?.chatMetadata)?.coordinator.flushNow() ?? Promise.resolve();
}

/** 页面转入后台后随时可能被系统关闭，写到一半的回复也要留住。 */
export function saveWhenPageHides(isEnabled) {
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden || !isEnabled() || !hasActiveHostChat(getContext())) return;
        if (isGenerating()) requestReplySave({ transactionKey: 'memorytable:page-hidden' });
        void flushPendingChatSave().catch(() => {});
    });
}

function requestSave(transactionKey, urgent, verify) {
    const context = getContext();
    const queue = getChatQueue(context.chatMetadata);
    const now = Date.now();
    if (queue.coordinator.isIdle()) queue.waitingSince = now;
    queue.changedAt = now;
    queue.urgent ||= urgent;
    queue.identity = captureHostChatIdentity(context);
    const check = verify && { verify };
    if (check) queue.verifications.push(check);
    const batch = queue.coordinator.requestSave(transactionKey);
    // A read failure affects everyone. After a successful read each branch
    // owns its result, even if a different branch in this batch was deleted.
    const written = check ? batch.catch(error => {
        if (!check.result) throw error;
        return check.result;
    }) : batch;
    // 失败由队列统一记录一次，调用方可以不等结果。
    void written.catch(() => {});
    return written;
}

function getChatQueue(metadata) {
    if (!metadata || typeof metadata !== 'object') throw new Error('没有可保存的聊天');
    let queue = queuesByMetadata.get(metadata);
    if (!queue) {
        queue = { identity: null, changedAt: 0, waitingSince: 0, urgent: false, verifications: [] };
        queue.coordinator = new PersistenceCoordinator({
            saveChat: () => writeChat(queue),
            scheduleFlush: flush => flushWhenSettled(queue, flush),
            onError: error => {
                tracePipeline('persistence.failed', { reason: error.code || 'HOST_SAVE_FAILED' });
                console.error('[MemoryTable] 聊天保存或核对失败:', error);
            },
        });
        queuesByMetadata.set(metadata, queue);
    }
    return queue;
}

/**
 * 正文生成期间不写：酒馆在正文结束时会保存整份聊天，这之前的修改都在里面。
 * 正文结束后等修改停下一秒；图片和语音还没处理完时继续等，但不超过十秒，
 * 避免已有的结果一直停在内存里。
 */
function flushWhenSettled(queue, flush) {
    let timer;
    const check = () => {
        const now = Date.now();
        if (isGenerating()) {
            queue.changedAt = queue.waitingSince = now;
            queue.urgent = false;
        }
        const quiet = !isChatSaving && now - queue.changedAt >= QUIET_MS;
        const context = getContext();
        const chatLeft = !isHostChatIdentityCurrent(queue.identity, context);
        const ready = queue.urgent || now - queue.waitingSince >= MAX_REPLY_WAIT_MS || !hasPendingReplyWork(context);
        if (chatLeft || (quiet && ready)) flush();
        else timer = setTimeout(check, POLL_MS);
    };
    check();
    return () => clearTimeout(timer);
}

async function writeChat(queue) {
    const { identity, urgent } = queue;
    const verifications = queue.verifications.splice(0);
    queue.urgent = false;
    // 原生酒馆的保存锁只等一秒，等不到就放弃那次写入。
    while (isChatSaving) await new Promise(resolve => setTimeout(resolve, 100));
    const context = getContext();
    if (!isHostChatIdentityCurrent(identity, context)) {
        if (urgent) notify('warning', '切换聊天前的最后一次修改没来得及保存。', 'MemoryTable');
        throw Object.assign(new Error('聊天已经切换，无法再写入原来的聊天'), { code: 'CHAT_CHANGED_BEFORE_SAVE' });
    }
    // 保存过程中用户可能换聊天。读回目标必须和这次写入一起确定。
    const readBack = verifications.length ? captureSavedChatReader(context, identity) : null;
    tracePipeline('persistence.started');
    await context.saveChat();
    // 原生酒馆可能自行提示写入失败并正常返回。只有需要确认落盘的操作才读回一次。
    if (!readBack) {
        tracePipeline('persistence.submitted');
        return;
    }
    const saved = await readBack();
    const results = await Promise.allSettled(verifications.map(check => {
        check.result = Promise.resolve().then(() => check.verify(saved));
        return check.result;
    }));
    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, '多项聊天保存结果未能通过核对');
    tracePipeline('persistence.saved');
}

function captureSavedChatReader(context, identity) {
    const url = identity.groupId ? '/api/chats/group/get' : '/api/chats/get';
    const body = JSON.stringify(identity.groupId ? { id: identity.chatId } : {
        ch_name: context.name2, avatar_url: context.characters[identity.characterId].avatar, file_name: identity.chatId,
    });
    return async () => {
        const { signal, cleanup } = createRequestDeadline();
        try {
            const response = await awaitWithSignal(fetch(url, {
                method: 'POST', headers: context.getRequestHeaders(), body, signal, cache: 'no-store',
            }), signal);
            if (!response.ok) throw new Error(`读取已保存聊天失败：HTTP ${response.status}`);
            const records = await awaitWithSignal(response.json(), signal);
            if (!Array.isArray(records) || !identity.integrity || records[0]?.chat_metadata?.integrity !== identity.integrity) {
                throw new Error('没有读到刚才保存的聊天，无法确认写入结果');
            }
            return { chatMetadata: records[0].chat_metadata, chat: records.slice(1) };
        } finally {
            cleanup();
        }
    };
}
