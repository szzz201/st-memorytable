/**
 * 表状态专用复制工具。
 *
 * 表模型形状稳定，热路径不需要通用 deepClone。这里显式复制 table/list/rows
 * 的数组边界，保留标量字段，避免 structuredClone/JSON clone 带来的额外成本。
 *
 * @module core/tableClone
 */

export function cloneRows(rows) {
    return rows.map(row => row.slice());
}

export function cloneTable(table) {
    if (table === null) return null;
    return {
        ...table,
        columns: table.columns.map(column => ({ ...column })),
        rows: cloneRows(table.rows),
    };
}

export function freezeTableSnapshot(table) {
    if (table === null) return null;
    const snapshot = cloneTable(table);
    for (const column of snapshot.columns) Object.freeze(column);
    Object.freeze(snapshot.columns);
    for (const row of snapshot.rows) Object.freeze(row);
    Object.freeze(snapshot.rows);
    return Object.freeze(snapshot);
}
