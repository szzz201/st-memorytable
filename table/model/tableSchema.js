/**
 * MemoryTable V3 column schema.
 *
 * A column label is user-facing text. A column key is its permanent identity.
 * Rows are remapped only by key, never by label or position guesses.
 *
 * @module core/tableSchema
 */

export const TABLE_SCHEMA_VERSION = 3;
const IDENTITY_COLUMN_KEY = 'name';
const IDENTITY_COLUMN_ROLE = 'identity';

export function normalizeTableSchema(columns) {
    if (!Array.isArray(columns) || columns.length === 0) {
        throw new Error('TableSchemaV3 columns 必须是非空数组');
    }

    const normalized = columns.map((column, index) => normalizeColumnDefinition(column, index));
    const seenKeys = new Set();
    let identityCount = 0;

    for (let index = 0; index < normalized.length; index++) {
        const column = normalized[index];
        if (seenKeys.has(column.key)) {
            throw new Error(`TableSchemaV3 column key 重复：${column.key}`);
        }
        seenKeys.add(column.key);

        if (column.role === IDENTITY_COLUMN_ROLE) {
            identityCount++;
            if (index !== 0 || column.key !== IDENTITY_COLUMN_KEY) {
                throw new Error('TableSchemaV3 identity 必须是 key=name 的第一列');
            }
        }
    }

    if (identityCount !== 1) {
        throw new Error('TableSchemaV3 必须且只能有一个 identity 列');
    }

    return normalized;
}

function normalizeColumnDefinition(column, index = 0) {
    if (!column || typeof column !== 'object' || Array.isArray(column)) {
        throw new Error(`TableSchemaV3 columns[${index}] 必须是对象`);
    }

    const key = String(column.key ?? '').trim();
    const label = String(column.label ?? '').trim();
    const role = column.role === IDENTITY_COLUMN_ROLE ? IDENTITY_COLUMN_ROLE : null;

    if (!key) throw new Error(`TableSchemaV3 columns[${index}].key 不能为空`);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) {
        throw new Error(`TableSchemaV3 columns[${index}].key 非法：${key}`);
    }
    if (!label) throw new Error(`TableSchemaV3 columns[${index}].label 不能为空`);

    return { key, label, role };
}

export function cloneTableSchema(columns) {
    return normalizeTableSchema(columns).map(column => ({ ...column }));
}

export function findColumnIndexByKey(columns, key) {
    const target = String(key ?? '').trim();
    if (!target || !Array.isArray(columns)) return -1;
    return columns.findIndex(column => String(column?.key ?? '') === target);
}

export function getIdentityColumnIndex(columns) {
    if (!Array.isArray(columns)) return -1;
    return columns.findIndex(column => column?.role === IDENTITY_COLUMN_ROLE);
}

export function assertTableRows(rows, columnCount) {
    if (!Array.isArray(rows)) throw new TypeError('人物表 rows 必须是数组');
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
        const row = rows[rowIndex];
        if (!Array.isArray(row) || row.length !== columnCount) {
            throw new TypeError(`人物表 rows[${rowIndex}] 必须是包含 ${columnCount} 个单元格的数组`);
        }
        for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
            if (typeof row[columnIndex] !== 'string') {
                throw new TypeError(`人物表 rows[${rowIndex}][${columnIndex}] 必须是字符串`);
            }
        }
    }
}

export function remapRowsByColumnKey(rows, previousColumns, nextColumns) {
    const sourceSchema = normalizeTableSchema(previousColumns);
    const targetSchema = normalizeTableSchema(nextColumns);
    const sourceIndexes = new Map(sourceSchema.map((column, index) => [column.key, index]));

    const indexes = targetSchema.map(column => sourceIndexes.get(column.key));
    if (indexes.length !== sourceSchema.length || indexes.includes(undefined)) {
        throw new TypeError('人物表的列与当前定义不一致，无法应用表格数据');
    }

    assertTableRows(rows, sourceSchema.length);
    return rows.map(row => indexes.map(index => row[index]));
}

export function areColumnSchemasEqual(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
        const a = left[index];
        const b = right[index];
        if (a?.key !== b?.key || a?.label !== b?.label || (a?.role ?? null) !== (b?.role ?? null)) {
            return false;
        }
    }
    return true;
}
