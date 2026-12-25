import { requestChatSave } from '../host/chatPersistence.js';
/**
 * 表格数据管理模块
 *
 * 负责：单表 CRUD、快照读写、chatMetadata 同步
 * 数据模型：聊天始终只维护 1 张主表
 *
 * @module table/tableManager
 */

import { getContext } from '/scripts/extensions.js';
import { hasActiveHostChat } from '../host/hostGenerationContract.js';
import { cloneTable } from './model/tableClone.js';
import { areTablesEquivalent, normalizeTableAgainstTemplate, createTableObject, assertTableSchemaV3 } from './model/tableModel.js';
import { getEmbeddedTableEvents, getTableTimelineSnapshotEntry, invalidateTableTimelineIndex } from './tableTimelineIndex.js';
import { writeMessageSnapshot, getTableStateRoots } from './tableSnapshotStore.js';
import { createTableStateHistory, assertTableStateHistory, pruneTableStates } from './model/tableStateHistory.js';
import { createManualTableFact, embedManualTableFacts } from './manualTableHistory.js';
import { createTableTransaction, getTableTransaction, writePreparedTableTransaction } from './tableHistoryTransactions.js';
import { executeTableOperations } from './model/tableOperationModel.js';
import { compileMessageSource } from '../message/compile/messageCompiler.js';
import { syncCharacterVoiceBindings } from './characterVoiceStore.js';
import { DRAWING_TABLE } from '../settings/drawingTable.js';
import { getSettings } from '../settings/settings.js';

/** V3 uses a new namespace; legacy chatMetadata.memorytable is never read. */
const META_KEY = 'memorytable_v3';

// ---------------------------------------------------------------------------
//  数据访问
// ---------------------------------------------------------------------------

/**
 * 获取当前聊天的 chatMetadata 中的表格数据
 * @returns {{ table: Object, manualHistory: Array }}
 */
export function getTablesData() {
    const context = getContext();
    if (!hasActiveHostChat(context)) throw new Error('没有选中的聊天，不能访问聊天表格');
    const data = context.chatMetadata[META_KEY];
    assertTableSchemaV3(data?.table);
    if (!Array.isArray(data.manualHistory)) throw new TypeError('聊天表格缺少 manualHistory');
    assertTableStateHistory(data.history);
    return data;
}

/**
 * 当前聊天是否已有表格数据。
 * @returns {boolean}
 */
export function hasStoredTableData() {
    const context = getContext();
    return hasActiveHostChat(context) && context.chatMetadata[META_KEY] !== undefined;
}

export function getTableDataRevision() {
    const value = Number(getTablesData().dataRevision);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function getTableHistoryConflict() {
    const context = getContext();
    return hasActiveHostChat(context) ? context.chatMetadata[META_KEY]?.replayConflict : undefined;
}

export function getEffectiveGenerationTable(type) {
    if (getTableHistoryConflict()) throw new Error('历史表格回放存在冲突，请先修复报错后重试');
    if (type === 'regenerate' || type === 'swipe') {
        return getBaseTableBeforeMessage((getContext()?.chat?.length || 0) - 1);
    }
    // The live table includes manual checkpoints made after the last reply.
    return cloneTable(getPrimaryTable());
}

/** Return the current chat's table, or null when no chat/table is selected. */
export function getPrimaryTable() {
    const context = getContext();
    if (!hasActiveHostChat(context) || context.chatMetadata[META_KEY] === undefined) return null;
    return getTablesData().table;
}

/**
 * 确保当前聊天只保留一张主表，并按项目定义同步结构
 * @returns {{ table: Object|null, created: boolean, changed: boolean }}
 */
export function syncPrimaryTableToChat() {
    const context = getContext();
    if (!hasActiveHostChat(context)) return { table: null, created: false, changed: false };
    if (context.chatMetadata[META_KEY] === undefined) {
        const table = createTableObject(DRAWING_TABLE);
        context.chatMetadata[META_KEY] = { table, manualHistory: [], history: createTableStateHistory(), dataRevision: 1 };
        return { table, created: true, changed: true };
    }
    const data = getTablesData();
    const previousTable = data.table;
    const candidateTable = normalizeTableAgainstTemplate(previousTable, DRAWING_TABLE);
    const changed = !areTablesEquivalent(previousTable, candidateTable);

    if (changed) {
        data.table = candidateTable;
        data.dataRevision = getTableDataRevision() + 1;
    }

    return {
        table: data.table,
        created: false,
        changed,
    };
}

export function replaceCurrentTable(table) {
    const next = normalizeTableAgainstTemplate(table, DRAWING_TABLE);
    const data = getTablesData();
    const changed = !areTablesEquivalent(data.table, next);
    if (changed) {
        data.table = next;
        data.dataRevision = getTableDataRevision() + 1;
    }
    syncCharacterVoiceBindings(data.table);
    return { table: data.table, changed };
}

/**
 * 获取当前启用的主表。
 * @returns {Object|null}
 */
export function getEnabledTable() {
    const table = getPrimaryTable();
    return table && table.enable !== false ? table : null;
}

/**
 * 按 ID 获取表格
 * @param {string} id
 * @returns {Object|undefined}
 */
export function getTableById(id) {
    const table = getPrimaryTable();
    return table?.id === id ? table : undefined;
}

// ---------------------------------------------------------------------------
//  快照管理
// ---------------------------------------------------------------------------

/**
 * 将当前表格状态保存为快照到指定消息对象
 * @param {Object} [messageObj]
 */
export function saveSnapshot(messageObj, { continuePrefix = null } = {}) {
    const target = messageObj || getLastAIMessage();
    if (!target) {
        console.warn('[MemoryTable] saveSnapshot: 没有可用的消息对象');
        return;
    }
    if (continuePrefix !== null) embedManualTableFacts(getTablesData().manualHistory, target, continuePrefix);
    writeMessageSnapshot(target, getPrimaryTable(), getTablesData().history);
    invalidateTableTimelineIndex(getContext().chat);
}

export function commitMessageTableResult(message, { baseTable, resultTable, kind, continuePrefix = null, settings }) {
    // Validate history and continuation ownership before replacing any live data.
    const transaction = createTableTransaction(message, { baseTable, resultTable, kind, settings: settings || getSettings() });
    if (continuePrefix !== null) embedManualTableFacts(getTablesData().manualHistory, message, continuePrefix);
    replaceCurrentTable(resultTable);
    writePreparedTableTransaction(message, transaction);
    saveSnapshot(message);
}

function findLatestSnapshotEntry(startIndex) {
    const context = getContext();
    const chat = context.chat || [];
    const { manualHistory, history } = getTablesData();
    return getTableTimelineSnapshotEntry({ chat, startIndex, manualHistory, history });
}

/**
 * 从聊天记录中向上搜索最近一条包含快照的 AI 消息
 * @param {number} [startIndex]
 * @returns {{ index: number, snapshot: Array } | null}
 */
export function findLatestSnapshot(startIndex) {
    const found = findLatestSnapshotEntry(startIndex);
    if (!found) return null;
    return {
        index: found.index,
        snapshot: found.snapshot,
    };
}

/**
 * 获取某条消息生成前可见的表格基准数据
 * @param {number|null|undefined} messageId
 * @returns {Array}
 */
export function getBaseTableBeforeMessage(messageId) {
    const chat = getContext().chat;
    if (!chat || chat.length === 0) {
        return normalizeTableAgainstTemplate(getPrimaryTable(), DRAWING_TABLE);
    }

    const explicitIndex = Number.isInteger(messageId) && messageId >= 0;
    const searchStart = explicitIndex ? messageId - 1 : chat.length - 1;
    const found = findLatestSnapshotEntry(searchStart);
    const current = getPrimaryTable();
    if (found?.snapshot) {
        return normalizeTableAgainstTemplate(found.snapshot, DRAWING_TABLE);
    }
    if (!explicitIndex) return cloneTable(current);
    // No earlier fact exists. Never substitute the current/future rows.
    return cloneTable({ ...current, rows: [] });
}

/**
 * 基于消息生成前的基准数据创建工作副本
 * @param {number|null|undefined} messageId
 * @returns {Array}
 */
export function createWorkingTableFromMessage(messageId) {
    return cloneTable(getBaseTableBeforeMessage(messageId));
}

export function compileStoredMessage(messageId, message, { baseTable, settings } = {}) {
    const record = getTableTransaction(message);
    const retained = record?.kind === 'async';
    // 回放会修改传入的表；历史查询本身已返回独立副本，正文编译器也有自己的工作表。
    let table = baseTable || getBaseTableBeforeMessage(messageId);
    if (retained) {
        if (baseTable) table = cloneTable(baseTable);
        executeTableOperations(table, record.operations, { source: 'history.display' });
    }
    const tableEvents = retained ? [] : getEmbeddedTableEvents(getContext().chat, messageId, getTablesData());
    return compileMessageSource({ sourceText: message.mes, baseTable: table, settings, tableEvents });
}

/**
 * 从最近的快照恢复表格数据到 chatMetadata
 * @param {number} [startIndex]
 * @returns {boolean}
 */
export function restoreFromLatestSnapshot(startIndex) {
    const found = findLatestSnapshot(startIndex);
    if (!found) return false;
    replaceCurrentTable(found.snapshot);
    return true;
}

// ---------------------------------------------------------------------------
//  持久化
// ---------------------------------------------------------------------------

/**
 * 保存用户手动编辑的当前表状态。
 *
 * 手工操作独立保留在聊天历史中；快照不会删除这些事实。
 */
export function saveManualEdit() {
    syncCharacterVoiceBindings(getTablesData().table);
    getTablesData().dataRevision = getTableDataRevision() + 1;
    recordManualTableEdit();
    return requestChatSave();
}

function recordManualTableEdit() {
    const context = getContext();
    const afterMessageId = Array.isArray(context.chat) ? context.chat.length - 1 : -1;
    const data = getTablesData();
    const before = findLatestSnapshotEntry(afterMessageId)?.snapshot
        || { ...data.table, rows: [] };
    const fact = createManualTableFact(context.chat, afterMessageId, before, data.table, data.history);
    if (fact.operations.length) data.manualHistory.push(fact);
    invalidateTableTimelineIndex(context.chat);
}

// ---------------------------------------------------------------------------
//  内部辅助
// ---------------------------------------------------------------------------

/**
 * 获取最后一条 AI 消息对象
 * @returns {Object|null}
 */
function getLastAIMessage() {
    const chat = getContext().chat;
    if (!chat || chat.length === 0) return null;
    for (let i = chat.length - 1; i >= 0; i--) {
        if (!chat[i].is_user) return chat[i];
    }
    return null;
}

export function pruneTableHistory() {
    const data = getTablesData();
    pruneTableStates(data.history, getTableStateRoots(getContext().chat, data.manualHistory));
}
