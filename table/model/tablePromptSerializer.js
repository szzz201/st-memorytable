/**
 * 将当前表状态序列化为模型输入或导出数据；不补齐、转换或修复异常表格。
 * @module core/tablePromptSerializer
 */

import { assertTableStateV3 } from './tableModel.js';
import { cloneRows } from './tableClone.js';

const PURE_TABLE_DATA_FORMAT = 'memoryTableV3';

export function tableToPromptText(table, { includeRules = true, includeNote = true } = {}) {
    assertTableStateV3(table);
    const { columns, rows } = table;
    const lines = [`* ${table.name}`];
    if (includeNote && table.note) lines.push(`【说明】${table.note}`);
    lines.push(serializeCsvRow(['rowIndex', ...columns.map(column => `${column.key}:${column.label}`)]));
    if (rows.length === 0) {
        lines.push('（此表格当前为空）');
    } else {
        rows.forEach((row, index) => lines.push(serializePureTableRow(row, index)));
    }
    if (includeRules) {
        lines.push('【增删改触发条件】');
        if (table.required && rows.length === 0 && table.insertRule) {
            lines.push(`插入：${table.insertRule}`);
        } else {
            if (table.insertRule) lines.push(`插入：${table.insertRule}`);
            if (table.updateRule) lines.push(`更新：${table.updateRule}`);
            if (table.deleteRule) lines.push(`删除：${table.deleteRule}`);
        }
    }
    return `${lines.join('\n')}\n`;
}

export function tableToPureRowText(table) {
    assertTableStateV3(table);
    if (table.rows.length === 0) return '';
    return table.rows.map((row, index) => serializePureTableRow(row, index)).join('\n') + '\n';
}

export function tableToWireState(table) {
    assertTableStateV3(table);
    return {
        format: PURE_TABLE_DATA_FORMAT,
        schemaVersion: table.schemaVersion,
        schemaRevision: table.schemaRevision,
        columns: table.columns.map(column => ({ ...column })),
        rows: cloneRows(table.rows),
    };
}

export function tableToJsonExport(table) {
    assertTableStateV3(table);
    return {
        [table.id]: {
            schemaVersion: table.schemaVersion,
            schemaRevision: table.schemaRevision,
            name: table.name,
            columns: table.columns.map(column => ({ ...column })),
            rows: cloneRows(table.rows),
        },
    };
}

function serializePureTableRow(row, index) {
    return serializeCsvRow([String(index + 1), ...row]);
}

function serializeCsvRow(cells) {
    return cells.map(serializeCsvCell).join(',');
}

function serializeCsvCell(text) {
    if (!/[",\r\n]/.test(text)) return text;
    return `"${text.replace(/"/g, '""')}"`;
}
