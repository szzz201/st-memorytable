/**
 * 宏预览 UI 模块。
 *
 * 固定宏参考预览和行宏预览都需要读取当前运行时表格状态，但调用者
 * 只需要知道两个动作：展示固定宏内容、展示某一行的宏展开结果。
 *
 * @module ui/macroPreview
 */

import { getTableById, getEnabledTable } from '../table/tableManager.js';
import { PART_MACROS } from '../settings/drawingTable.js';
import { createResolverSession } from '../message/compile/macroResolver.js';
import { getMacroRegistry } from '../prompt/macroProvider.js';
import { escapeHtml } from '../utils/html.js';
import { getIdentityColumnIndex } from '../table/model/tableSchema.js';

// ---------------------------------------------------------------------------
//  固定宏参考预览（设置面板中点击宏项展示内容）
// ---------------------------------------------------------------------------

/**
 * 在固定宏参考项下方展示/收起该宏的当前内容
 */
export function showFixedMacroPreview(macroName, anchorEl) {
    // 如果已展开同名预览，收起（toggle 行为）
    const existing = anchorEl.nextElementSibling;
    if (existing && existing.classList.contains('mt-macro-preview-wrapper')) {
        // 收起动画：设回 transition，从当前高度过渡到 0
        const currentHeight = existing.offsetHeight;
        existing.style.transition = 'height 0.25s ease, opacity 0.2s ease, margin 0.25s ease';
        existing.style.height = currentHeight + 'px';
        existing.style.overflow = 'hidden';
        requestAnimationFrame(() => {
            existing.style.height = '0';
            existing.style.opacity = '0';
            existing.style.marginTop = '0';
            existing.style.marginBottom = '0';
        });
        existing.addEventListener('transitionend', () => existing.remove(), { once: true });
        return;
    }

    // 多个预览可以同时打开。

    // 从 registry 中查找对应 fn 并执行
    const registry = getMacroRegistry();
    const entry = registry.find(e => e.name === macroName);
    if (!entry || typeof entry.fn !== 'function') {
        toastr.info('无法获取该宏的执行函数');
        return;
    }

    let content;
    try {
        content = entry.fn();
    } catch (error) {
        content = `[执行出错: ${error.message}]`;
    }

    if (content === undefined || content === null) content = '';
    if (content === '') content = '（当前内容为空）';

    // 容器 wrapper
    const wrapper = document.createElement('div');
    wrapper.className = 'mt-macro-preview-wrapper';

    // 文本区
    const textarea = document.createElement('textarea');
    textarea.className = 'mt-macro-preview-textarea';
    textarea.readOnly = true;
    textarea.value = String(content);

    // 自定义拖拽调高把手
    const resizer = document.createElement('div');
    resizer.className = 'mt-drag-resizer';
    resizer.innerHTML = '<div class="mt-drag-resizer-line"></div>';

    wrapper.appendChild(textarea);
    wrapper.appendChild(resizer);

    // 展开动画初始化
    wrapper.style.height = '0px';
    wrapper.style.opacity = '0';
    wrapper.style.marginTop = '0px';
    wrapper.style.marginBottom = '0px';
    wrapper.style.transition = 'height 0.25s cubic-bezier(0.25, 0.8, 0.25, 1), opacity 0.2s ease, margin 0.25s ease';

    anchorEl.after(wrapper);

    const targetHeight = 200; // 默认展开高度 px
    requestAnimationFrame(() => {
        wrapper.style.height = targetHeight + 'px';
        wrapper.style.opacity = '1';
        wrapper.style.marginTop = '6px';
        wrapper.style.marginBottom = '6px';
    });

    wrapper.addEventListener('transitionend', function onEnd(e) {
        if (e.propertyName === 'height') {
            // 动画结束后去除 height 上的过渡，以免影响拖拽时的即时响应反馈
            wrapper.style.transition = 'none';
            wrapper.removeEventListener('transitionend', onEnd);
        }
    });

}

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
    if (activeRowPreview && !activeRowPreview.contains(e.target) && !e.target.classList.contains('memorytable-row-preview-trigger')) {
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
        toastr.info('人物姓名为空，无法预览宏');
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
        const name = rowName + session.separator + aliases.split('/')[0];
        const aliasResult = session.resolve(name);
        if (aliasResult.resolved || aliasResult.displayText) {
            entries.push({ macro: `{{${name}}}`, content: aliasResult.resolved ? aliasResult.content || '（空）' : aliasResult.displayText });
        }
    }

    if (entries.length === 0) {
        toastr.info(`未匹配到任何宏: ${rowName}`);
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

    // 定位到行号下方
    const rect = anchorEl.getBoundingClientRect();
    panel.style.position = 'fixed';
    panel.style.left = rect.left + 'px';
    panel.style.top = (rect.bottom + 2) + 'px';
    panel.style.zIndex = '9999';

    // 阻止面板上的 mousedown/touchstart 冒泡到 html，防止酒馆的全局监听误判为"点击抽屉外部"而自动收起抽屉
    panel.addEventListener('mousedown', (e) => e.stopPropagation());
    panel.addEventListener('touchstart', (e) => e.stopPropagation());

    document.body.appendChild(panel);
    activeRowPreview = panel;

    document.addEventListener('click', onDocClickCloseRowPreview, true);
}
