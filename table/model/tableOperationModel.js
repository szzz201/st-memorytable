/**
 * Atomic key-based TableSchemaV3 operations.
 *
 * @module core/tableOperationModel
 */

import { cloneRows } from './tableClone.js';
import { insertRow, updateRowByName, deleteRowByName } from './tableOperations.js';
import { getTemplateColumnRegistry } from './tableColumnRegistry.js';

const NORMALIZED_OPERATION = Symbol('MemoryTable.normalizedTableOperationV3');

export const MODEL_VISIBLE_TABLE_OPERATION_TYPES = Object.freeze([
    'insertRow',
    'updateRowByName',
    'deleteRowByName',
]);

export class TableOperationError extends Error {
    constructor(message, { source = 'tableOperation', path = source, operation = null, cause } = {}) {
        super(message, { cause });
        this.name = 'TableOperationError';
        this.kind = 'validation';
        this.source = source;
        this.path = path;
        this.operation = operation;
    }
}

export function normalizeTableOperation(input, options = {}) {
    const context = createNormalizationContext(options);
    return normalizeTableOperationWithContext(input, context.path, context);
}

export function normalizeTableOperations(operations, options = {}) {
    if (!Array.isArray(operations)) {
        throw createOperationError(`${options.path || options.source || 'tableOperations'} 必须是数组`, options);
    }
    const basePath = options.path || options.source || 'tableOperations';
    const context = createNormalizationContext({ ...options, path: basePath });
    return operations.map((operation, index) => normalizeTableOperationWithContext(
        operation,
        `${basePath}[${index}]`,
        context,
    ));
}

function normalizeTableOperationWithContext(input, path, context) {
    const { source } = context;
    if (isNormalizedTableOperation(input)) return input;
    if (!isPlainObject(input)) {
        throw createOperationError(`${path} 必须是对象`, { source, path, operation: input });
    }

    const type = String(input.type ?? '');
    if (!context.allowedTypes.has(type)) {
        throw createOperationError(`${path}.type 不受支持：${input.type}`, { source, path, operation: input });
    }

    let normalized;
    switch (type) {
        case 'insertRow':
            normalized = {
                type,
                data: normalizeOperationData(input.data, `${path}.data`, {
                    source,
                    columnByKey: getNormalizationColumnMap(context),
                    requireIdentity: true,
                    operation: input,
                }),
            };
            break;
        case 'updateRowByName':
            normalized = {
                type,
                name: normalizeOperationName(input.name, `${path}.name`, { source, operation: input }),
                data: normalizeOperationData(input.data, `${path}.data`, {
                    source,
                    columnByKey: getNormalizationColumnMap(context),
                    operation: input,
                }),
            };
            break;
        case 'deleteRowByName':
            normalized = {
                type,
                name: normalizeOperationName(input.name, `${path}.name`, { source, operation: input }),
            };
            break;
        default:
            throw createOperationError(`${path}.type 不受支持：${input.type}`, { source, path, operation: input });
    }

    Object.defineProperty(normalized, NORMALIZED_OPERATION, { value: true, enumerable: false });
    return normalized;
}

export function executeTableOperations(table, operations, { source = 'tableOperation.execute', path = source } = {}) {
    if (!table) throw createOperationError(`${path} 当前聊天不存在可写入主表`, { source, path });
    const normalized = normalizeTableOperations(operations, { source, path, columns: table.columns });
    const stagedTable = { ...table, rows: cloneRows(table.rows) };
    for (let index = 0; index < normalized.length; index++) {
        const operation = normalized[index];
        const operationPath = `${path}[${index}]`;
        try {
            executeSingleTableOperation(stagedTable, operation);
        } catch (cause) {
            throw createOperationError(`${operationPath} ${cause.message}`, { source, path: operationPath, operation, cause });
        }
    }
    table.rows = stagedTable.rows;
    return { applied: normalized.length > 0, executed: normalized.length };
}

export function isNormalizedTableOperation(operation) {
    return Boolean(operation?.[NORMALIZED_OPERATION]);
}

function executeSingleTableOperation(table, operation) {
    switch (operation.type) {
        case 'insertRow': return insertRow(table, operation.data);
        case 'updateRowByName': return updateRowByName(table, operation.name, operation.data);
        case 'deleteRowByName': return deleteRowByName(table, operation.name);
        default: throw new Error(`不支持的表格操作：${operation.type}`);
    }
}

function createNormalizationContext({
    source = 'tableOperation',
    path = source,
    columns = [],
    allowedTypes = MODEL_VISIBLE_TABLE_OPERATION_TYPES,
} = {}) {
    return {
        source,
        path,
        columns,
        allowedTypes: new Set(allowedTypes),
        columnByKey: null,
    };
}

function getNormalizationColumnMap(context) {
    if (context.columnByKey) return context.columnByKey;
    const registry = getTemplateColumnRegistry({ columns: context.columns });
    context.columnByKey = new Map(registry.map(column => [column.key, column]));
    return context.columnByKey;
}

function normalizeOperationData(data, path, {
    source,
    columnByKey,
    requireIdentity = false,
    operation,
} = {}) {
    if (!isPlainObject(data)) {
        throw createOperationError(`${path} 必须是对象`, { source, path, operation });
    }

    const result = {};
    for (const [rawKey, rawValue] of Object.entries(data)) {
        const column = columnByKey.get(rawKey);
        if (!column) {
            throw createOperationError(`${path} 包含未知列 key：${rawKey}`, { source, path, operation });
        }
        if (typeof rawValue !== 'string' && !(typeof rawValue === 'number' && Number.isFinite(rawValue))) {
            throw createOperationError(`${path}.${rawKey} ${column.label} 必须是字符串或数字`, {
                source,
                path: `${path}.${rawKey}`,
                operation,
            });
        }
        result[rawKey] = String(rawValue ?? '');
    }

    if (Object.keys(result).length === 0) {
        throw createOperationError(`${path} 至少需要一个合法列`, { source, path, operation });
    }
    if ((requireIdentity || Object.hasOwn(result, 'name')) && !String(result.name ?? '').trim()) {
        throw createOperationError(`${path}.name 人物姓名不能为空`, { source, path: `${path}.name`, operation });
    }
    return result;
}

function normalizeOperationName(value, path, { source, operation } = {}) {
    if (typeof value !== 'string') {
        throw createOperationError(`${path} 必须是字符串`, { source, path, operation });
    }
    const trimmed = value.trim();
    if (!trimmed) throw createOperationError(`${path} 不能为空`, { source, path, operation });
    return trimmed;
}

function createOperationError(message, options = {}) {
    return new TableOperationError(message, options);
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
