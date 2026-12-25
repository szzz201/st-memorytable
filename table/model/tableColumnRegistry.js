/**
 * TableSchemaV3 column registry helpers.
 *
 * @module core/tableColumnRegistry
 */

import { normalizeTableSchema } from './tableSchema.js';

export function getTemplateColumnRegistry(template) {
    const columns = normalizeTableSchema(template?.columns);
    return columns.map((column, index) => ({
        key: column.key,
        index,
        label: column.label,
        role: column.role,
    }));
}

export function renderAsyncTableSchemaFromTemplate(template) {
    return getTemplateColumnRegistry(template)
        .map(column => `${column.key}: ${column.label}${column.role === 'identity' ? ' (identity)' : ''}`)
        .join('\n');
}
