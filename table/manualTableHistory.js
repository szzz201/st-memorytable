/** Manual edits are durable facts; message snapshots are only replay checkpoints. */
import { ensureActiveMessageBranchId, getActiveMessageBranchId, createMessageBranchId } from '../message/model/messageSwipeState.js';
import { storeTableState } from './model/tableStateHistory.js';
import { diffTableFacts } from './model/tableFacts.js';
import { stableId } from '../utils/stableId.js';

export function getActiveManualTableHistory(chat, history = []) {
    if (history.length === 0) return [];
    const indices = new Map();
    chat.forEach((message, index) => {
        const branch = getActiveMessageBranchId(message);
        if (branch) indices.set(branch, index);
    });
    return history.flatMap(entry => {
        const index = entry.afterMessageId === -1 ? -1 : indices.get(entry.branchId);
        return index === undefined ? [] : [{ ...entry, afterMessageId: index }];
    });
}

export function createManualTableFact(chat, index, before, after, history) {
    const message = chat[index];
    const source = String(message?.mes ?? '');
    return {
        id: createMessageBranchId(),
        afterMessageId: index,
        branchId: message ? ensureActiveMessageBranchId(message) : '',
        sourceLength: source.length,
        sourceHash: stableId(source),
        embedded: false,
        operations: diffTableFacts(before, after),
        stateId: storeTableState(history, after),
    };
}

export function embedManualTableFacts(history, message, prefix) {
    const branch = getActiveMessageBranchId(message);
    const source = String(message.mes ?? '');
    const candidates = history.filter(entry => !entry.embedded && entry.branchId === branch);
    for (const entry of candidates) {
        if (entry.sourceLength > String(prefix).length
            || stableId(String(prefix).slice(0, entry.sourceLength)) !== entry.sourceHash
            || stableId(source.slice(0, entry.sourceLength)) !== entry.sourceHash) {
            throw new Error('续写改变了手工改表的原始边界，未覆盖当前表格');
        }
    }
    for (const entry of candidates) entry.embedded = true;
}
