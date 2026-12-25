/**
 * 聊天级表快照时间线索引。
 *
 * 将“消息 i 生成前可见的最近表快照”从每次倒扫 chat 改为：
 * - chat 快照写入/手工事实变化时失效
 * - 索引只保存消息和手工事实的引用，不复制整段聊天的表格历史
 * - 查询时二分定位 startIndex 之前的最后一个 entry
 *
 * @module core/tableTimelineIndex
 */

import { readTableState } from './model/tableStateHistory.js';
import { getMessageSnapshot, hasMessageSnapshot } from './tableSnapshotStore.js';
import { getActiveManualTableHistory } from './manualTableHistory.js';

const MESSAGE_SOURCE_PRIORITY = 0;
const MANUAL_SOURCE_PRIORITY = 1;

let cache = null;
let revision = 0;

export function invalidateTableTimelineIndex(chat = null) {
    revision++;
    if (!chat || cache?.chat === chat) {
        cache = null;
    }
}

export function getTableTimelineSnapshotEntry({ chat, startIndex, manualHistory = [], history } = {}) {
    const safeChat = Array.isArray(chat) ? chat : [];
    if (safeChat.length === 0 && !manualHistory.length) return null;

    const normalizedStart = Number.isInteger(startIndex)
        ? startIndex
        : safeChat.length - 1;

    const index = getCachedTimelineIndex(safeChat, manualHistory, history);
    return index.findLatest(normalizedStart);
}

export function getEmbeddedTableEvents(chat, messageId, { manualHistory, history }) {
    if (!manualHistory.length) return [];
    return getCachedTimelineIndex(chat, manualHistory, history).embedded.get(messageId) || [];
}

export function buildTableTimelineIndex(chat, manualHistory = [], history) {
    const safeChat = Array.isArray(chat) ? chat : [];
    const entries = [];
    const embedded = new Map();

    for (let i = 0; i < safeChat.length; i++) {
        const message = safeChat[i];
        if (!message || message.is_user) continue;

        // 只索引快照位置，查询命中时再校验正文，避免打开长聊天时计算全部正文的哈希。
        if (hasMessageSnapshot(message, { allowSourceMismatch: true })) {
            entries.push({
                index: i,
                source: 'message',
                message,
            });
        }
    }

    for (const fact of getActiveManualTableHistory(safeChat, manualHistory)) {
        if (fact.embedded) {
            if (!embedded.has(fact.afterMessageId)) embedded.set(fact.afterMessageId, []);
            embedded.get(fact.afterMessageId).push(fact);
            continue;
        }
        entries.push({ index: fact.afterMessageId, source: 'manual', fact });
    }

    entries.sort(compareEntries);

    return new TableTimelineIndex(entries, history, embedded);
}

class TableTimelineIndex {
    constructor(entries, history, embedded) {
        this.entries = entries;
        this.history = history;
        this.embedded = embedded;
    }

    findLatest(startIndex) {
        if (this.entries.length === 0) return null;

        const boundary = Number.isInteger(startIndex) ? startIndex : Number.MAX_SAFE_INTEGER;
        let left = 0;
        let right = this.entries.length - 1;
        let found = -1;

        while (left <= right) {
            const mid = (left + right) >> 1;
            if (this.entries[mid].index <= boundary) {
                found = mid;
                left = mid + 1;
            } else {
                right = mid - 1;
            }
        }

        for (; found >= 0; found--) {
            const entry = this.entries[found];
            const snapshot = entry.source === 'message'
                ? getMessageSnapshot(entry.message, this.history)
                : readTableState(this.history, entry.fact.stateId);
            // 消息已被编辑时跳过旧正文的快照。损坏的历史仍由读取函数直接报错。
            if (snapshot) return { index: entry.index, source: entry.source, snapshot };
        }
        return null;
    }
}

function getCachedTimelineIndex(chat, manualHistory, history) {
    if (
        cache
        && cache.revision === revision
        && cache.chat === chat
        && cache.chatLength === chat.length
        && cache.manualHistory === manualHistory
        && cache.history === history
    ) {
        return cache.index;
    }

    const index = buildTableTimelineIndex(chat, manualHistory, history);
    cache = {
        revision,
        chat,
        chatLength: chat.length,
        manualHistory,
        history,
        index,
    };
    return index;
}

function compareEntries(left, right) {
    if (left.index !== right.index) return left.index - right.index;
    return getSourcePriority(left.source) - getSourcePriority(right.source);
}

function getSourcePriority(source) {
    return source === 'manual' ? MANUAL_SOURCE_PRIORITY : MESSAGE_SOURCE_PRIORITY;
}
