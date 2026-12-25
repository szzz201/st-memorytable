import { requestChatSave } from '../host/chatPersistence.js';
/**
 * 表格编辑回放生命周期模块。
 *
 * 编辑消息、切换 swipe、删除消息时都需要回到某条消息前的快照，再重放
 * 当前消息里的 <tableEdit>。这个 Module 集中这套回滚/回放规则。
 *
 * @module core/tableEditReplayLifecycle
 */

import { syncPrimaryTableToChat, getPrimaryTable, replaceCurrentTable, getBaseTableBeforeMessage, getTablesData, getTableDataRevision } from './tableManager.js';
import { cloneTable } from './model/tableClone.js';
import { getContext } from '/scripts/extensions.js';
import { writeMessageState, getTableStateRoots } from './tableSnapshotStore.js';
import { planTableHistoryReplay, writePreparedTableTransaction, getReplaySettingsKey } from './tableHistoryTransactions.js';
import { invalidateTableTimelineIndex } from './tableTimelineIndex.js';
import { getSettings } from '../settings/settings.js';
import { captureHostChatIdentity, isHostChatIdentityCurrent } from '../host/hostGenerationContract.js';
import { getActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { SupersededTaskError } from '../utils/cooperativeTask.js';
import { pruneTableStates } from './model/tableStateHistory.js';

const pendingReplays = new WeakMap();
export function getPendingTableReplay(context) {
    return pendingReplays.get(context.chatMetadata)?.promise;
}

export function resetTableToEmptyTemplate() {
    syncPrimaryTableToChat();
    const table = getPrimaryTable();
    if (table) table.rows = [];
    return cloneTable(table);
}

export function restoreTableBeforeMessage(mesId) {
    const baseTable = getBaseTableBeforeMessage(Number(mesId));
    replaceCurrentTable(baseTable);
    return cloneTable(baseTable);
}

export function isPendingGeneratedSwipe(chatMsg) {
    if (!chatMsg || !Array.isArray(chatMsg.swipes)) return false;
    if (typeof chatMsg.swipe_id !== 'number') return false;
    if (chatMsg.swipe_id < 0 || chatMsg.swipe_id >= chatMsg.swipes.length) return true;
    return !Array.isArray(chatMsg.swipe_info) || !chatMsg.swipe_info[chatMsg.swipe_id];
}

/**
 * 回滚到指定消息之前的表格状态，重新执行该消息中的 tableEdit 指令。
 * 用于消息编辑和滑动切换场景，防止指令被重复执行导致数据累积。
 *
 * @param {number} mesId - 消息在 chat 数组中的索引
 * @param {Object} chatMsg - 消息对象
 * @returns {Array} baseTable - 回滚后、重放前的基准表格深拷贝（用于宏替换）
 */
export function rollbackAndReplayTableEdits(mesId, chatMsg, options = {}) {
    const context = getContext();
    const task = {};
    pendingReplays.set(context.chatMetadata, task);
    task.promise = replayAndCommit(mesId, chatMsg, task, options).finally(() => {
        if (pendingReplays.get(context.chatMetadata) === task) pendingReplays.delete(context.chatMetadata);
    });
    return task.promise;
}

async function replayAndCommit(mesId, chatMsg, task, { onReplayed = null, persist = true }) {
    const context = getContext();
    const index = Number(mesId);
    if (context.chat?.[index] !== chatMsg) throw new Error('编辑消息身份已经变化');
    const baseTable = getBaseTableBeforeMessage(index);
    const data = getTablesData();
    const identity = captureHostChatIdentity(context);
    const revision = getTableDataRevision();
    const settings = structuredClone(getSettings());
    const settingsKey = getReplaySettingsKey(settings);
    const owners = context.chat.map(message => ({ message, source: message.mes, branch: getActiveMessageBranchId(message), swipe: message.swipe_id }));
    const isCurrent = () => isHostChatIdentityCurrent(identity, getContext())
        && pendingReplays.get(context.chatMetadata) === task && getTableDataRevision() === revision
        && getReplaySettingsKey(getSettings()) === settingsKey && context.chat.length === owners.length
        && owners.every((owner, i) => context.chat[i] === owner.message && owner.message.mes === owner.source
            && owner.message.swipe_id === owner.swipe && getActiveMessageBranchId(owner.message) === owner.branch);
    let plan;
    try {
        // Validate the complete suffix on copies. Never partly roll back live data.
        plan = await planTableHistoryReplay({ chat: context.chat, startIndex: index, baseTable, manualHistory: data.manualHistory, history: data.history, settings }, { isCurrent });
    } catch (error) {
        if (!isCurrent()) throw new SupersededTaskError();
        throw error;
    }
    if (!isCurrent()) throw new SupersededTaskError();
    pruneTableStates(plan.history, getTableStateRoots(context.chat, plan.manualHistory, new Map(plan.entries.map(entry => [entry.message, entry.stateId]))));
    data.history = plan.history;
    for (const entry of plan.entries) {
        writePreparedTableTransaction(entry.message, entry.transaction);
        writeMessageState(entry.message, entry.stateId);
    }
    replaceCurrentTable(plan.table);
    data.manualHistory = plan.manualHistory;
    delete data.replayConflict;
    invalidateTableTimelineIndex(context.chat);
    onReplayed?.(plan.entries);
    if (persist) requestChatSave();
    return baseTable;
}
