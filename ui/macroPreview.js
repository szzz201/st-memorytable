/**
 * 行宏预览：展示某一行人物的宏展开结果。
 *
 * @module ui/macroPreview
 */

import { getTableById, getEnabledTable } from '../table/tableManager.js';
import { PART_MACROS, PART_MACRO_SEPARATOR } from '../settings/drawingTable.js';
import { createResolverSession } from '../message/compile/macroResolver.js';
import { escapeHtml } from '../utils/html.js';
import { getIdentityColumnIndex } from '../table/model/tableSchema.js';
import { notify } from '../utils/notifications.js';

// ---------------------------------------------------------------------------
//  行宏预览弹出
// ---------------------------------------------------------------------------

let activeRowPreview = null;

function closeRowPreview() {
    if (activeRowPreview) {
        const panel = activeRowPreview;
        activeRowPreview = null;
        // 播放收起动画后移除 DOM
        panel.classList.add('mt-closing');
        panel.addEventListener('animationend', () => panel.remove(), { once: true });
    }
    document.removeEventListener('click', onDocClickCloseRowPreview, true);
}

function onDocClickCloseRowPreview(e) {
    if (activeRowPreview && !activeRowPreview.contains(e.target) && !e.target.closest('.memorytable-row-preview-trigger')) {
        closeRowPreview();
    }
}

/**
 * 展示行的宏预览弹窗
 * @param {string} tableId - 表格 ID
 * @param {number} rowIdx  - 行索引
 * @param {Element} anchorEl - 触发元素
 */
export function showRowMacroPreview(tableId, rowIdx, anchorEl) {
    // 如果已显示同一行的预览，关闭即可（toggle 行为）
    if (activeRowPreview && activeRowPreview.dataset.tableId === tableId && activeRowPreview.dataset.row === String(rowIdx)) {
        closeRowPreview();
        return;
    }
    closeRowPreview();

    const table = getTableById(tableId);
    if (!table || rowIdx < 0 || rowIdx >= table.rows.length) return;

    const row = table.rows[rowIdx];
    const identityIndex = getIdentityColumnIndex(table.columns);
    const rowName = identityIndex >= 0 ? String(row[identityIndex] ?? '').trim() : '';
    if (!rowName) {
        notify('info', '人物姓名为空，无法预览宏');
        return;
    }

    // 使用 createResolverSession 解析宏
    const enabledTable = getEnabledTable();
    const session = createResolverSession(enabledTable);

    const entries = [];

    // 1. 普通行宏 {{角色名}}
    const rowResult = session.resolve(rowName);
    if (rowResult.resolved || rowResult.displayText) {
        entries.push({ macro: `{{${rowName}}}`, content: rowResult.resolved ? rowResult.content || '（空）' : rowResult.displayText });
    }

    // 2. 同一部位的别名展开相同，只预览第一个名称。
    for (const { aliases } of PART_MACROS) {
        const name = rowName + PART_MACRO_SEPARATOR + aliases.split('/')[0];
        const aliasResult = session.resolve(name);
        if (aliasResult.resolved || aliasResult.displayText) {
            entries.push({ macro: `{{${name}}}`, content: aliasResult.resolved ? aliasResult.content || '（空）' : aliasResult.displayText });
        }
    }

    if (entries.length === 0) {
        notify('info', `未匹配到任何宏: ${rowName}`);
        return;
    }

    // 构建预览 DOM
    const panel = document.createElement('div');
    panel.className = 'memorytable-row-preview-panel';
    panel.dataset.tableId = tableId;
    panel.dataset.row = String(rowIdx);

    let html = `<div class="memorytable-row-preview-title">宏预览 — ${escapeHtml(rowName)}</div>`;
    html += `<div class="memorytable-row-preview-body">`;
    for (const entry of entries) {
        html += `<div class="memorytable-row-preview-entry">`;
        html += `<code class="memorytable-row-preview-macro">${escapeHtml(entry.macro)}</code>`;
        html += `<div class="memorytable-row-preview-content">${escapeHtml(entry.content)}</div>`;
        html += `</div>`;
    }
    html += `</div>`;
    panel.innerHTML = html;

    panel.style.position = 'fixed';
    panel.style.zIndex = '9999';

    // 阻止面板上的 mousedown/touchstart 冒泡到 html，防止酒馆的全局监听误判为"点击抽屉外部"而自动收起抽屉
    panel.addEventListener('mousedown', (e) => e.stopPropagation());
    panel.addEventListener('touchstart', (e) => e.stopPropagation());

    document.body.appendChild(panel);
    // 放在按钮下方；下方或右侧放不下时往回收，始终完整留在屏幕内。
    const rect = anchorEl.getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(rect.bottom + 2, innerHeight - panel.offsetHeight - 8)) + 'px';
    activeRowPreview = panel;

    document.addEventListener('click', onDocClickCloseRowPreview, true);
}
