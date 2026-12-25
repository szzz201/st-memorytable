/** Key-based differences shared by model and manual history facts. */
import { normalizeTableAgainstTemplate } from './tableModel.js';

export function diffTableFacts(before, after) {
    if (!before || !after) throw new TypeError('Table transaction requires before/after tables');
    const previous = normalizeTableAgainstTemplate(before, { ...after, id: after.templateId });
    const indexRows = table => {
        const rows = new Map();
        for (const row of table.rows || []) {
            const name = String(row?.[0] ?? '').trim();
            // Empty UI draft rows are not model-visible facts.
            if (!name) continue;
            if (rows.has(name)) throw new Error('表格人物姓名重复，不能安全回放');
            rows.set(name, row);
        }
        return rows;
    };
    const oldRows = indexRows(previous);
    const newRows = indexRows(after);
    const operations = [];
    for (const name of oldRows.keys()) if (!newRows.has(name)) operations.push({ type: 'deleteRowByName', name });
    for (const [name, row] of newRows) {
        const old = oldRows.get(name);
        const data = {};
        after.columns.forEach((column, index) => {
            if (!old || String(old[index] ?? '') !== String(row[index] ?? '')) data[column.key] = String(row[index] ?? '');
        });
        if (!old) operations.push({ type: 'insertRow', data });
        else if (Object.keys(data).length) operations.push({ type: 'updateRowByName', name, data });
    }
    return operations;
}
