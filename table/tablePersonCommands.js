/** 人物手工修改统一维护表格、音色身份和可重放历史。 */
import { deleteRow, insertRow, updateRow } from './model/tableOperations.js';
import { getTableById, saveManualEdit } from './tableManager.js';
import { findUniqueRowByName, normalizeRowName } from './model/tableIdentityIndex.js';
import { findColumnIndexByKey } from './model/tableSchema.js';
import { renameCharacterVoiceBinding } from './characterVoiceStore.js';

export function updatePersonCell({ tableId, name, columnKey }, value) {
    const table = getTableById(tableId);
    const { rowIndex } = findUniqueRowByName(table, name);
    const columnIndex = findColumnIndexByKey(table.columns, columnKey);
    if (rowIndex < 0) throw new Error('正在编辑的人物「' + name + '」已删除，本次编辑未提交');
    if (columnIndex < 0) throw new Error('正在编辑的属性已删除，本次编辑未提交');
    if (value === table.rows[rowIndex][columnIndex]) return false;
    if (columnKey === 'name' && !normalizeRowName(value)) throw new Error('人物姓名不能为空');
    // Row operations validate uniqueness before publishing the changed row.
    updateRow(table, rowIndex, { [columnKey]: value });
    if (columnKey === 'name') renameCharacterVoiceBinding(name, normalizeRowName(value));
    saveManualEdit();
    return true;
}

export function addPerson(tableId, value) {
    const name = normalizeRowName(value);
    if (!name) throw new Error('人物姓名不能为空');
    insertRow(getTableById(tableId), { name });
    saveManualEdit();
    return name;
}

export function deletePerson({ tableId, name }) {
    const table = getTableById(tableId);
    const { rowIndex } = findUniqueRowByName(table, name);
    if (rowIndex < 0) throw new Error('人物「' + name + '」已删除');
    deleteRow(table, rowIndex);
    saveManualEdit();
}
