/**
 * 纯表格行操作。成功后才替换行；验证失败直接抛出原始原因。
 * @module core/tableOperations
 */

import { assertRowsHaveUniqueNames, findUniqueRowByName } from './tableIdentityIndex.js';
import { findColumnIndexByKey } from './tableSchema.js';

export function insertRow(table, data) {
    const row = new Array(table.columns.length).fill('');
    applyColumnValues(table, row, data);
    assertRowsHaveUniqueNames([...table.rows, row], table.columns);
    table.rows.push(row);
    return row;
}

export function updateRow(table, rowIndex, data) {
    assertRowIndex(table, rowIndex);
    const nextRow = table.rows[rowIndex].slice();
    applyColumnValues(table, nextRow, data);
    const nextRows = table.rows.map((row, index) => index === rowIndex ? nextRow : row);
    assertRowsHaveUniqueNames(nextRows, table.columns);
    table.rows[rowIndex] = nextRow;
    return true;
}

export function updateRowByName(table, name, data) {
    return updateRow(table, requireRowIndexByName(table, name), data);
}

export function deleteRow(table, rowIndex) {
    assertRowIndex(table, rowIndex);
    const nextRows = table.rows.filter((_, index) => index !== rowIndex);
    assertRowsHaveUniqueNames(nextRows, table.columns);
    table.rows.splice(rowIndex, 1);
    return true;
}

export function deleteRowByName(table, name) {
    return deleteRow(table, requireRowIndexByName(table, name));
}

export function getCellValue(table, rowIndex, columnKeyOrIndex) {
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= table.rows.length) return undefined;
    const colIndex = Number.isSafeInteger(columnKeyOrIndex)
        ? columnKeyOrIndex
        : findColumnIndexByKey(table.columns, columnKeyOrIndex);
    if (colIndex < 0 || colIndex >= table.columns.length) return undefined;
    return table.rows[rowIndex][colIndex];
}

function requireRowIndexByName(table, name) {
    const { rowIndex, targetName } = findUniqueRowByName(table, name);
    if (rowIndex < 0) throw new Error(`未找到名称为「${targetName}」的行`);
    return rowIndex;
}

function assertRowIndex(table, rowIndex) {
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= table.rows.length) {
        throw new RangeError(`行索引 ${rowIndex} 必须是有效整数 (共 ${table.rows.length} 行)`);
    }
}

function applyColumnValues(table, row, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('人物属性必须是对象');
    for (const [columnKey, value] of Object.entries(data)) {
        const index = findColumnIndexByKey(table.columns, columnKey);
        if (index < 0) throw new Error(`未知列 key「${columnKey}」`);
        if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) {
            throw new TypeError(`人物属性「${columnKey}」必须是字符串或数字`);
        }
        row[index] = String(value);
    }
}
