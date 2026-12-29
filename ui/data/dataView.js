/** Keyed table projection. Editing cells retain their DOM and source identity. */
import { getContext } from '/scripts/extensions.js';
import { getPrimaryTable, getTableHistoryConflict } from '../../table/tableManager.js';
import { captureHostChatIdentity, isHostChatIdentityCurrent } from '../../host/hostGenerationContract.js';
import { getActiveMessageBranchId } from '../../message/model/messageSwipeState.js';
import { normalizeRowName, assertUniqueRowNames } from '../../table/model/tableIdentityIndex.js';
import { escapeHtml } from '../../utils/html.js';

/** 手机详情页的分组标题，写在每组的第一列上。 */
const SECTION_TITLES = Object.freeze({
    name: '基本', hairColor: '头发', eyeColor: '面部', ageAppearance: '身体', topwear: '衣着', headFaceAccessory: '配饰',
});

const views = new WeakMap();
const cellBindings = new WeakMap();
const rowBindings = new WeakMap();
let renderPending = null;

export function getDataCellBinding(cell) { return cellBindings.get(cell); }
export function getDataRowBinding(element) { return rowBindings.get(element.closest('tr')); }

export function isDataBindingCurrent(binding) {
    return Boolean(binding && views.get(binding.view.container) === binding.view
        && isScopeCurrent(binding.scope, getContext()));
}

export function renderDataView() {
    const container = document.getElementById('memorytable_data_view');
    if (!container) return false;
    const context = getContext();
    const table = getPrimaryTable();
    if (!table) {
        views.delete(container);
        container.innerHTML = '<div class="no-data-message">选择聊天后显示人物表。</div>';
        return true;
    }
    assertUniqueRowNames(table);
    const names = table.rows.map(row => normalizeRowName(row[0]));
    if (names.some(name => !name)) throw new Error('人物姓名不能为空');
    const schema = JSON.stringify(table.columns.map(column => column.key));
    let view = views.get(container);
    if (!view || view.tableId !== table.id || view.schema !== schema || !isScopeCurrent(view.scope, context)) {
        // Replacing a chat/schema ends the old editor before its blur can submit.
        views.delete(container);
        container.innerHTML = renderTableShell(table);
        view = {
            container, tableId: table.id, schema, scope: captureScope(context), rows: new Map(),
            tbody: container.querySelector('tbody'),
            empty: container.querySelector('.memorytable-data-empty-hint'),
            title: container.querySelector('h4'),
            hint: container.querySelector('.memorytable-data-hint'),
            openRow: null, listScrollTop: 0,
        };
        views.set(container, view);
    }
    if (view.title.textContent !== table.name) view.title.textContent = table.name;
    container.querySelector('[data-table-history-error]').hidden = !getTableHistoryConflict();
    container.querySelectorAll('th[data-col-key]').forEach((heading, index) => {
        if (heading.textContent !== table.columns[index].label) heading.textContent = table.columns[index].label;
    });
    const scope = captureScope(context);
    const focused = document.activeElement;
    const desired = [];
    for (let index = 0; index < table.rows.length; index++) {
        const name = names[index];
        let tr = view.rows.get(name);
        if (!tr) {
            tr = createRow(table);
            view.rows.set(name, tr);
        }
        if (tr.dataset.rowName !== name) tr.dataset.rowName = name;
        if (tr.dataset.memorytableRowIndex !== String(index)) tr.dataset.memorytableRowIndex = String(index);
        rowBindings.set(tr, { view, scope, name, tableId: table.id });
        const indexCell = tr.firstElementChild;
        const title = `预览「${name}」的宏内容`;
        const [preview, open] = indexCell.children;
        setText(preview.firstElementChild, String(index + 1));
        if (preview.title !== title) preview.title = preview.ariaLabel = title;
        setText(open.firstElementChild, name);
        setText(open.lastElementChild, summarizePerson(table, table.rows[index]));
        const remove = tr.lastElementChild.firstElementChild;
        const removeTitle = `删除「${name}」`;
        if (remove.title !== removeTitle) remove.title = remove.ariaLabel = removeTitle;
        for (let column = 0; column < table.columns.length; column++) {
            const td = tr.children[column + 1];
            if (td === focused) continue;
            const value = String(table.rows[index][column] ?? '');
            setText(td, value);
            cellBindings.set(td, { view, scope, name, tableId: table.id, columnKey: table.columns[column].key, value });
        }
        desired.push(tr);
    }
    const currentNames = new Set(names);
    for (const [name, tr] of view.rows) {
        if (currentNames.has(name)) continue;
        view.rows.delete(name);
        if (view.openRow === tr) closeOpenRow(view);
        tr.remove();
    }
    // Moving the focused row cancels the browser's composition/caret. Move the
    // other rows around it; this still produces the exact desired row order.
    const activeRow = focused?.closest?.('tr');
    let next = null;
    for (let index = desired.length - 1; index >= 0; index--) {
        const tr = desired[index];
        if (tr !== activeRow && (tr.parentNode !== view.tbody || tr.nextSibling !== next)) {
            view.tbody.insertBefore(tr, next);
        }
        next = tr;
    }
    view.empty.hidden = desired.length > 0;
    view.hint.hidden = desired.length === 0;
    return true;
}

export function requestDataViewRender() {
    if (!renderPending) {
        renderPending = Promise.resolve().then(renderDataView).finally(() => { renderPending = null; });
    }
    return renderPending;
}

export function renameRenderedDataRow(binding, nextName) {
    const { rows } = binding.view;
    const tr = rows.get(binding.name);
    rows.delete(binding.name);
    rows.set(nextName, tr);
}

/** 手机上人物表分两级：先列出人物，点开后只显示这一个人。电脑上始终是整张表格。 */
export function openPerson({ view, name }) {
    const area = view.container.parentElement;
    if (!view.openRow) view.listScrollTop = area.scrollTop;
    view.openRow?.removeAttribute('data-person-open');
    view.openRow = view.rows.get(name);
    view.openRow.dataset.personOpen = '';
    view.container.dataset.personOpen = '';
    area.scrollTop = 0;
}

export function closePerson() {
    closeOpenRow(views.get(document.getElementById('memorytable_data_view')));
}

function closeOpenRow(view) {
    view.openRow.removeAttribute('data-person-open');
    view.openRow = null;
    view.container.removeAttribute('data-person-open');
    view.container.parentElement.scrollTop = view.listScrollTop;
}

export function focusDataRow(name) {
    const container = document.getElementById('memorytable_data_view');
    const view = views.get(container);
    const row = view.rows.get(name);
    openPerson({ view, name });
    (row.children[2] || row.children[1]).focus();
}

export function isDataFormCurrent(form) {
    const container = form.closest('#memorytable_data_view');
    const view = views.get(container);
    return Boolean(view && isScopeCurrent(view.scope, getContext()));
}

function captureScope(context) {
    const anchor = context.chat.at(-1);
    return {
        identity: captureHostChatIdentity(context), anchor,
        swipeId: anchor?.swipe_id,
        branchId: getActiveMessageBranchId(anchor),
    };
}

function isScopeCurrent(scope, context) {
    if (!isHostChatIdentityCurrent(scope.identity, context)) return false;
    return !scope.anchor || (context.chat.includes(scope.anchor)
        && scope.anchor.swipe_id === scope.swipeId
        && (!scope.branchId || getActiveMessageBranchId(scope.anchor) === scope.branchId));
}

function renderTableShell(table) {
    const headings = table.columns.map(column => '<th data-col-key="' + escapeHtml(column.key) + '">' + escapeHtml(column.label) + '</th>').join('');
    return '<div id="memorytable_data_sections"><div class="memorytable-section">'
        + '<p data-table-history-error role="status" hidden>表格历史同步失败。以下是当前保留的表格，尚未与消息同步；请先修复报错后重试。</p>'
        + '<button type="button" class="memorytable-person-back"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i>人物列表</button>'
        + '<div class="memorytable-header"><div class="memorytable-titlebar"><h4>' + escapeHtml(table.name) + '</h4>'
        + '<form class="memorytable-add-row-form" data-table-id="' + escapeHtml(table.id) + '">'
        + '<input class="text_pole" name="personName" aria-label="新人物姓名" placeholder="人物姓名" autocomplete="off" required>'
        + '<button type="submit" class="menu_button interactable memorytable-add-row">添加行</button></form></div></div>'
        + '<p class="memorytable-data-hint">点每行开头的序号，可以预览这个人物的宏内容。</p>'
        + '<div class="memorytable-data-table-shell"><table class="memorytable-table memorytable-data-table">'
        + '<thead><tr><th class="row-index">行</th>' + headings + '<th class="memorytable-row-action-col"></th></tr></thead>'
        + '<tbody></tbody></table></div><div class="memorytable-data-empty-hint">当前暂无表格数据</div></div></div>';
}

function createRow(table) {
    const tr = document.createElement('tr');
    const indexCell = document.createElement('td');
    indexCell.className = 'row-index';
    indexCell.innerHTML = '<button type="button" class="memorytable-row-preview-trigger"><span></span><span class="memorytable-phone-label">预览宏内容</span></button>'
        + '<button type="button" class="memorytable-person-open"><strong></strong><small></small></button>';
    tr.appendChild(indexCell);
    for (const column of table.columns) {
        const td = document.createElement('td');
        td.contentEditable = 'true';
        td.dataset.colKey = column.key;
        td.dataset.label = column.label.replace('（可选）', '');
        if (SECTION_TITLES[column.key]) td.dataset.section = SECTION_TITLES[column.key];
        tr.appendChild(td);
    }
    const actionCell = document.createElement('td');
    actionCell.className = 'memorytable-row-action-cell';
    actionCell.innerHTML = '<button type="button" class="menu_button menu_button_icon interactable memorytable-delete-row"><i class="fa-solid fa-minus"></i><span class="memorytable-phone-label">删除人物</span></button>';
    tr.appendChild(actionCell);
    return tr;
}

/** 列表第二行：年龄感、头发，以及穿在最外面的衣服。原样显示表格里的内容，没填的跳过。 */
function summarizePerson(table, row) {
    const read = key => String(row[table.columns.findIndex(column => column.key === key)] ?? '').trim();
    return [read('ageAppearance'), read('hairColor'), read('hairLength'), read('hairStyle'), read('onepieceOuterwear') || read('topwear')]
        .filter(Boolean).join(' · ');
}

function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
}
