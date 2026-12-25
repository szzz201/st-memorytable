/** Chat-owned immutable states. Messages carry IDs; bounded delta chains share unchanged rows. */
import { cloneTable } from './tableClone.js';
import { assertTableStateV3 } from './tableModel.js';
import { stableId } from '../../utils/stableId.js';

const CHECKPOINT_INTERVAL = 32;
const recent = new WeakMap();
let lastFingerprint = null;

export function createTableStateHistory() {
    return { version: 1, head: null, states: {} };
}

export function assertTableStateHistory(history) {
    if (history?.version !== 1 || !history.states || typeof history.states !== 'object' || Array.isArray(history.states)) {
        throw new TypeError('聊天表格缺少当前版本的集中历史');
    }
}

export function storeTableState(history, table) {
    assertTableStateV3(table);
    const { rows } = table;
    const fingerprint = fingerprintTable(table);
    const { id, headerText } = fingerprint;
    if (Object.hasOwn(history.states, id)) { history.head = id; return id; }
    const previous = history.head === recent.get(history)?.id ? recent.get(history).table
        : history.head ? readTableState(history, history.head) : null;
    const parent = history.head;
    const parentDepth = parent ? history.states[parent].depth : 0;
    const changes = [];
    if (previous) rows.forEach((row, index) => {
        if (!previous.rows[index] || row.some((value, column) => value !== previous.rows[index][column])) changes.push([index, row.slice()]);
    });
    const sameHeader = previous && JSON.stringify(tableHeader(previous)) === headerText;
    const checkpoint = !sameHeader || parentDepth >= CHECKPOINT_INTERVAL - 1 || changes.length > rows.length / 2;
    const state = checkpoint
        ? { depth: 0, table: cloneTable(table) }
        : { depth: parentDepth + 1, parent, length: rows.length, changes };
    history.states[id] = state;
    history.head = id;
    recent.set(history, { id, table: fingerprint.table });
    return id;
}

export function tableStateKey(table) {
    return fingerprintTable(table).id;
}

function fingerprintTable(table) {
    const previous = lastFingerprint;
    const headerText = JSON.stringify(tableHeader(table));
    let unchanged = previous?.headerText === headerText && previous.table.rows.length === table.rows.length;
    const rowHashes = table.rows.map((row, index) => {
        const old = previous?.table.rows[index];
        if (old && old.length === row.length && row.every((value, column) => value === old[column])) return previous.rowHashes[index];
        unchanged = false;
        return stableId(JSON.stringify(row));
    });
    if (unchanged) return previous;
    const headerHash = previous?.headerText === headerText ? previous.headerHash : stableId(headerText);
    lastFingerprint = {
        id: stableId(JSON.stringify([headerHash, rowHashes])),
        headerText, headerHash, rowHashes, table: cloneTable(table),
    };
    return lastFingerprint;
}

function tableHeader(table) {
    return Object.fromEntries(Object.keys(table).filter(key => key !== 'rows').sort().map(key => [key, table[key]]));
}

export function readTableState(history, id) {
    const chain = [];
    let cursor = id;
    const seen = new Set();
    while (true) {
        if (typeof cursor !== 'string' || !Object.hasOwn(history.states, cursor) || seen.has(cursor)) throw new TypeError('表格历史状态引用无效');
        seen.add(cursor);
        const state = history.states[cursor];
        chain.push(state);
        if (state.depth === 0) break;
        cursor = state.parent;
    }
    const base = chain.pop();
    assertTableStateV3(base.table);
    const table = cloneTable(base.table);
    for (const state of chain.reverse()) {
        if (!Number.isSafeInteger(state.length) || state.length < 0 || !Array.isArray(state.changes)) throw new TypeError('表格历史变化记录无效');
        table.rows.length = state.length;
        for (const [index, row] of state.changes) {
            if (!Number.isSafeInteger(index) || index < 0 || index >= state.length || !Array.isArray(row)) throw new TypeError('表格历史行变化无效');
            table.rows[index] = row.slice();
        }
    }
    if (seen.size > 1) assertTableStateV3(table);
    return table;
}

/** Discard states no longer referenced by any retained message branch or manual fact. */
export function pruneTableStates(history, roots) {
    const retained = new Set();
    for (let id of roots) {
        while (id && !retained.has(id)) {
            if (!Object.hasOwn(history.states, id)) throw new TypeError('表格历史状态引用无效');
            retained.add(id);
            id = history.states[id].parent;
        }
    }
    for (const id of Object.keys(history.states)) if (!retained.has(id)) delete history.states[id];
    if (!retained.has(history.head)) history.head = null;
    recent.delete(history);
}
