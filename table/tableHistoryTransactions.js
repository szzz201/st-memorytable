/** Replayable table facts. Planning is pure; callers publish only after the entire suffix succeeds. */

import { DRAWING_TABLE, PART_MACROS, PART_UC_MACROS } from '../settings/drawingTable.js';
import { cloneTable } from './model/tableClone.js';
import { diffTableFacts } from './model/tableFacts.js';
import { executeTableOperations } from './model/tableOperationModel.js';
import { getActiveSwipeInfo, ensureExtra, getMessageSourceHash } from '../message/model/messageSwipeState.js';
import { stableId } from '../utils/stableId.js';
import { compileMessageSource } from '../message/compile/messageCompiler.js';
import { getActiveManualTableHistory } from './manualTableHistory.js';
import { readTableState, tableStateKey, storeTableState } from './model/tableStateHistory.js';
import { getMessageStateId } from './tableSnapshotStore.js';
import { runCooperatively } from '../utils/cooperativeTask.js';

export { diffTableFacts } from './model/tableFacts.js';

const DRAWING_RULES_KEY = stableId(JSON.stringify([DRAWING_TABLE, PART_MACROS, PART_UC_MACROS]));
const TABLE_TRANSACTION_KEY = 'memorytable_table_transaction';

export function getTableTransaction(message, { allowEdited = false } = {}) {
    const extra = getActiveSwipeInfo(message)?.extra || message?.extra;
    const record = extra?.[TABLE_TRANSACTION_KEY];
    if (record?.version !== 1 || !Array.isArray(record.operations)) return null;
    if (!allowEdited && record.sourceHash !== getMessageSourceHash(message)) return null;
    return structuredClone(record);
}

export function createTableTransaction(message, { kind, baseTable, resultTable, retainedOperations = null, settings, inputHash = tableStateKey(baseTable), outputHash = tableStateKey(resultTable) }) {
    const record = {
        version: 1, kind,
        sourceHash: getMessageSourceHash(message),
        schemaRevision: resultTable?.schemaRevision,
        inputHash,
        outputHash,
        settingsKey: getReplaySettingsKey(settings),
        operations: retainedOperations === null
            ? diffTableFacts(baseTable, resultTable)
            : structuredClone(retainedOperations),
    };
    return record;
}

export function writePreparedTableTransaction(message, record) {
    ensureExtra(message)[TABLE_TRANSACTION_KEY] = record;
    const swipe = getActiveSwipeInfo(message);
    if (swipe) ensureExtra(swipe)[TABLE_TRANSACTION_KEY] = structuredClone(record);
    return record;
}

export function writeTableTransaction(message, options) {
    return writePreparedTableTransaction(message, createTableTransaction(message, options));
}

export function getReplaySettingsKey(settings) {
    return stableId(JSON.stringify([DRAWING_RULES_KEY, settings?.configuredTextMacros, settings?.rowMacroSeparator]));
}

export function planTableHistoryReplay(input, scheduling) {
    return runCooperatively(replayTableHistory(input), scheduling);
}

function* replayTableHistory({ chat, startIndex, baseTable, manualHistory = [], history, settings }) {
    if (!Array.isArray(chat) || !Number.isInteger(startIndex) || startIndex < 0 || startIndex >= chat.length) {
        throw new TypeError('Invalid table replay boundary');
    }
    let working = cloneTable(baseTable);
    let workingId = tableStateKey(working);
    const settingsKey = getReplaySettingsKey(settings);
    const nextStates = { ...history, states: { ...history.states } };
    const entries = [];
    const nextHistory = manualHistory.slice();
    const activeHistory = getActiveManualTableHistory(chat, nextHistory);
    const historyByMessage = new Map();
    for (const fact of activeHistory) {
        if (!historyByMessage.has(fact.afterMessageId)) historyByMessage.set(fact.afterMessageId, []);
        historyByMessage.get(fact.afterMessageId).push(fact);
    }
    const updatesById = new Map();
    for (let index = startIndex; index < chat.length; index++) {
        const message = chat[index];
        const manualFacts = historyByMessage.get(index) || [];
        if (message && !message.is_user) {
            const record = getTableTransaction(message, { allowEdited: index === startIndex });
            const sourceText = String(message.mes ?? '');
            const snapshotId = getMessageStateId(message);
            if (index > startIndex && manualFacts.length === 0 && snapshotId && record?.sourceHash === getMessageSourceHash(message)
                && record.settingsKey === settingsKey && record.inputHash === workingId && record.outputHash === snapshotId) {
                workingId = snapshotId;
                working = null;
                yield;
                continue;
            }
            working ??= readTableState(history, workingId);
            const base = working;
            const inputHash = workingId;
            const retainedOperations = record?.kind === 'async' ? record.operations : null;
            const kind = retainedOperations ? 'async' : 'tableEdit';
            if (retainedOperations) {
                working = cloneTable(working);
                executeTableOperations(working, retainedOperations, { source: 'history.replay' });
            }
            const tableEvents = retainedOperations ? [] : manualFacts.filter(entry => entry.embedded);
            const compilation = compileMessageSource({ sourceText, baseTable: working, settings, tableEvents });
            if (compilation.tableErrors.length) throw compilation.tableErrors[0];
            working = compilation.workingTable;
            const table = working;
            const stateId = storeTableState(nextStates, table);
            const transaction = createTableTransaction(message, { kind, baseTable: base, resultTable: table, retainedOperations, settings, inputHash, outputHash: stateId });
            workingId = stateId;
            entries.push({ index, message, baseTable: base, table, stateId, kind, retainedOperations, transaction, compilation });
        }
        for (const fact of manualFacts.filter(entry => !entry.embedded)) {
            working = cloneTable(working ?? readTableState(history, workingId));
            executeTableOperations(working, fact.operations, { source: 'history.manual' });
            const source = String(chat[index]?.mes ?? '');
            workingId = storeTableState(nextStates, working);
            updatesById.set(fact.id, { ...fact, sourceLength: source.length, sourceHash: stableId(source), stateId: workingId });
        }
        yield;
    }
    return { table: working ?? readTableState(history, workingId), entries, history: nextStates, manualHistory: nextHistory.map(entry => updatesById.get(entry.id) || entry) };
}
