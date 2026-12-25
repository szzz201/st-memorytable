/** User edits target a person and column within the rendered chat, never a row ordinal. */

import { getTableById } from '../../table/tableManager.js';
import { addPerson, deletePerson, updatePersonCell } from '../../table/tablePersonCommands.js';
import { findUniqueRowByName, normalizeRowName } from '../../table/model/tableIdentityIndex.js';
import { showRowMacroPreview } from '../macroPreview.js';
import { getDataCellBinding, getDataRowBinding, isDataBindingCurrent, isDataFormCurrent, requestDataViewRender, renameRenderedDataRow, focusDataRow } from './dataView.js';

export async function handleDataViewBlur(event) {
    const cell = event.target;
    const binding = getDataCellBinding(cell);
    if (!isDataBindingCurrent(binding)) return false;
    const value = cell.textContent;
    if (value === binding.value) return requestDataViewRender().then(() => true);
    try {
        if (updatePersonCell(binding, value) && binding.columnKey === 'name') {
            renameRenderedDataRow(binding, normalizeRowName(value));
        }
    } catch (error) {
        await requestDataViewRender();
        throw error;
    }
    return requestDataViewRender().then(() => true);
}

export async function handleDataViewSubmit(event) {
    const form = event.target;
    if (!form.matches('.memorytable-add-row-form')) return false;
    event.preventDefault();
    if (!isDataFormCurrent(form)) return false;
    const input = form.elements.personName;
    const name = addPerson(form.dataset.tableId, input.value);
    input.value = '';
    await requestDataViewRender();
    focusDataRow(name);
    return true;
}

export function handleDataViewClick(event) {
    const element = event.target.closest('.memorytable-row-preview-trigger, .memorytable-delete-row');
    if (!element) return false;
    const binding = getDataRowBinding(element);
    if (!isDataBindingCurrent(binding)) return false;
    if (element.classList.contains('memorytable-row-preview-trigger')) {
        const table = getTableById(binding.tableId);
        const { rowIndex } = findUniqueRowByName(table, binding.name);
        if (rowIndex < 0) throw new Error('人物「' + binding.name + '」已删除');
        showRowMacroPreview(table.id, rowIndex, element);
    } else {
        deletePerson(binding);
        return requestDataViewRender().then(() => true);
    }
    return true;
}
