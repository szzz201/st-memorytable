/**
 * TableSchemaV3 人物姓名身份索引。
 *
 * 同一张角色表里，trim 后的非空姓名必须唯一。按名称更新、删除和宏展开
 * 都只能命中唯一行；历史坏表中的重复名必须在入口失败，不能继续猜第一条。
 *
 * @module core/tableIdentityIndex
 */

import { getIdentityColumnIndex } from './tableSchema.js';

export function normalizeRowName(name) {
    return String(name ?? '').trim();
}

function getRowName(row, identityIndex = 0) {
    return normalizeRowName(Array.isArray(row) ? row[identityIndex] : '');
}

export function buildRowNameIndex(table) {
    const byName = new Map();
    const duplicates = new Map();
    const rows = Array.isArray(table?.rows) ? table.rows : [];
    const identityIndex = getIdentityColumnIndex(table?.columns);
    if (identityIndex < 0) throw new Error('人物表缺少 identity 列');

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
        const name = getRowName(rows[rowIndex], identityIndex);
        if (!name) continue;

        if (duplicates.has(name)) {
            duplicates.get(name).push(rowIndex);
            continue;
        }

        if (byName.has(name)) {
            duplicates.set(name, [byName.get(name), rowIndex]);
            byName.delete(name);
            continue;
        }

        byName.set(name, rowIndex);
    }

    return { byName, duplicates };
}

export function assertUniqueRowNames(table) {
    const index = buildRowNameIndex(table);
    if (index.duplicates.size === 0) return true;

    const details = [...index.duplicates.entries()]
        .map(([name, rows]) => `「${name}」(${rows.map(row => row + 1).join(',')})`)
        .join('、');
    throw new Error(`人物姓名必须唯一，发现重复：${details}`);
}

export function findUniqueRowByName(table, name) {
    const targetName = normalizeRowName(name);
    if (!targetName || !table || !Array.isArray(table.rows)) {
        return { rowIndex: -1, targetName };
    }

    const index = buildRowNameIndex(table);
    const duplicateRows = index.duplicates.get(targetName);
    if (duplicateRows) {
        throw new Error(`人物姓名「${targetName}」存在重复行：${duplicateRows.map(row => row + 1).join(',')}`);
    }

    return {
        rowIndex: index.byName.has(targetName) ? index.byName.get(targetName) : -1,
        targetName,
    };
}

export function assertRowsHaveUniqueNames(rows, columns) {
    assertUniqueRowNames({ rows: Array.isArray(rows) ? rows : [], columns });
}
