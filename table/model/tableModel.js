/**
 * MemoryTable V3 single-table model.
 *
 * Tables are created from an explicit schema. A malformed stored table is an error.
 *
 * @module core/tableModel
 */

import { generateId } from '../../utils/helpers.js';
import { assertUniqueRowNames } from './tableIdentityIndex.js';
import { TABLE_SCHEMA_VERSION, assertTableRows, areColumnSchemasEqual, cloneTableSchema, normalizeTableSchema, remapRowsByColumnKey } from './tableSchema.js';

const TABLE_PERSISTED_KEYS = Object.freeze([
    'schemaVersion',
    'schemaRevision',
    'id',
    'templateId',
    'name',
    'columns',
    'rows',
    'note',
    'insertRule',
    'updateRule',
    'deleteRule',
    'enable',
    'required',
]);

const TABLE_PERSISTED_KEY_SET = new Set(TABLE_PERSISTED_KEYS);

/** Header validation is cheap enough for live table access; row validation belongs to data boundaries. */
export function assertTableSchemaV3(table) {
    if (table?.schemaVersion !== TABLE_SCHEMA_VERSION) throw new TypeError('聊天表格必须使用 TableSchemaV3');
    if (!Number.isSafeInteger(table.schemaRevision) || table.schemaRevision < 1) {
        throw new TypeError('聊天表格 schemaRevision 必须为正整数');
    }
    normalizeTableSchema(table.columns);
}

export function assertTableStateV3(table) {
    assertTableSchemaV3(table);
    assertTableRows(table.rows, table.columns.length);
    assertUniqueRowNames(table);
}

export function createTableObject(template) {
    const safeTemplate = normalizeTemplate(template);
    return {
        schemaVersion: TABLE_SCHEMA_VERSION,
        schemaRevision: safeTemplate.schemaRevision,
        id: generateId('tbl'),
        templateId: safeTemplate.id,
        name: safeTemplate.name,
        columns: cloneTableSchema(safeTemplate.columns),
        rows: [],
        note: safeTemplate.note,
        insertRule: safeTemplate.insertRule,
        updateRule: safeTemplate.updateRule,
        deleteRule: safeTemplate.deleteRule,
        enable: safeTemplate.defaultEnabled !== false,
        required: safeTemplate.required,
    };
}

export function normalizeTableAgainstTemplate(sourceTable, template) {
    assertTableStateV3(sourceTable);
    const safeTemplate = normalizeTemplate(template);

    return {
        schemaVersion: TABLE_SCHEMA_VERSION,
        schemaRevision: safeTemplate.schemaRevision,
        id: sourceTable.id,
        templateId: safeTemplate.id,
        name: safeTemplate.name,
        columns: cloneTableSchema(safeTemplate.columns),
        rows: remapRowsByColumnKey(sourceTable.rows, sourceTable.columns, safeTemplate.columns),
        note: safeTemplate.note,
        insertRule: safeTemplate.insertRule,
        updateRule: safeTemplate.updateRule,
        deleteRule: safeTemplate.deleteRule,
        enable: sourceTable.enable !== false,
        required: safeTemplate.required,
    };
}

export function areTablesEquivalent(left, right) {
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return left === right;
    if (hasUnexpectedPersistedKeys(left) || hasUnexpectedPersistedKeys(right)) return false;

    for (const key of TABLE_PERSISTED_KEYS) {
        if (key === 'columns' || key === 'rows') continue;
        if (left[key] !== right[key]) return false;
    }

    return areColumnSchemasEqual(left.columns, right.columns)
        && areRowsEqual(left.rows, right.rows);
}

function hasUnexpectedPersistedKeys(table) {
    return Object.keys(table || {}).some(key => !TABLE_PERSISTED_KEY_SET.has(key));
}

function areRowsEqual(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let rowIndex = 0; rowIndex < left.length; rowIndex++) {
        const a = left[rowIndex];
        const b = right[rowIndex];
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let columnIndex = 0; columnIndex < a.length; columnIndex++) {
            if (a[columnIndex] !== b[columnIndex]) return false;
        }
    }
    return true;
}

function normalizeTemplate(schema) {
    if (schema?.schemaVersion !== TABLE_SCHEMA_VERSION) throw new TypeError('表结构必须使用 TableSchemaV3');
    if (!Number.isSafeInteger(schema.schemaRevision) || schema.schemaRevision < 1) throw new TypeError('表结构 schemaRevision 必须为正整数');
    if (typeof schema.id !== 'string' || !schema.id.trim()) throw new TypeError('表结构 id 不能为空');
    if (typeof schema.name !== 'string' || !schema.name.trim()) throw new TypeError('表结构 name 不能为空');
    return {
        schemaVersion: TABLE_SCHEMA_VERSION,
        schemaRevision: schema.schemaRevision,
        id: schema.id,
        name: schema.name,
        columns: normalizeTableSchema(schema.columns),
        note: String(schema.note ?? ''),
        insertRule: String(schema.insertRule ?? ''),
        updateRule: String(schema.updateRule ?? ''),
        deleteRule: String(schema.deleteRule ?? ''),
        required: schema.required === true,
        defaultEnabled: schema.defaultEnabled !== false,
    };
}
