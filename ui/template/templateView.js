/** 固定人物表的只读说明与列标识，供编辑提示词时查阅。 */
import { escapeHtml } from '../../utils/html.js';
import { renderGroup } from '../settings/settingsUi.js';

export function renderDrawingTableHtml(table) {
    const rules = [
        ['用途', table.note],
        ['新增行', table.insertRule],
        ['更新行', table.updateRule],
        ['删除行', table.deleteRule],
    ];
    return renderGroup({
        title: escapeHtml(table.name),
        actions: '<span>只读</span>',
        note: '表格结构和规则由插件统一维护。人物数据可在顶部的表格中查看和修改。',
    }, `<dl class="mt-table-rules">${rules.map(([name, text]) => `
        <div><dt>${name}</dt><dd>${text ? escapeHtml(text) : '<small>未指定</small>'}</dd></div>`).join('')}
    </dl>`)
        + renderGroup({
            title: '列名与标识',
            actions: `<span>共 ${table.columns.length} 列</span>`,
        }, `<dl class="mt-table-fields">${table.columns.map(({ label, key, role }) => `
            <div>
                <dt>${escapeHtml(label)}${role === 'identity' ? ' · 人物标识' : ''}</dt>
                <dd><code>${escapeHtml(key)}</code></dd>
            </div>`).join('')}
        </dl>`);
}
