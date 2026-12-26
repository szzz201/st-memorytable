import { renderGroup } from '../settingsUi.js';
import { DRAWING_TABLE, PART_MACROS, PART_MACRO_SEPARATOR, PART_UC_MACROS } from '../../../settings/drawingTable.js';
import { escapeHtml } from '../../../utils/html.js';

function renderMacroGroup(title, note, entries) {
    const rows = entries.map(({ macros: [macro, ...otherNames], content }) => `<div>
        <dt><code>{{${escapeHtml(macro)}}}</code>${otherNames.length ? `<small>别名　${escapeHtml(otherNames.join('、'))}</small>` : ''}</dt>
        <dd>${escapeHtml(content)}</dd>
    </div>`);
    return renderGroup({ title, note, actions: '<span>只读</span>' },
        `<dl class="mt-macro-reference-list">${rows.join('')}</dl>`);
}

function renderPartMacroReference() {
    const labels = new Map(DRAWING_TABLE.columns.map(column => [column.key, column.label]));
    const partEntries = PART_MACROS.map(({ aliases, columnKeys }) => {
        const [name, ...otherNames] = aliases.split('/');
        return {
            macros: [`人物名${PART_MACRO_SEPARATOR}${name}`, ...otherNames],
            content: columnKeys.map(key => labels.get(key)).join('、'),
        };
    });
    const ucEntries = PART_UC_MACROS.map(({ aliases, value }) => ({
        macros: aliases.split('/'),
        // 逗号后补空格只为窄屏按单词换行，宏内容本身不变。
        content: value.replaceAll(',', ', '),
    }));
    return renderMacroGroup('部位宏与对应列',
        'AI 回复中的宏在显示时替换为对应内容。将“人物名”替换为人物表中的姓名，使用同组别名会展开相同的列。', partEntries)
        + renderMacroGroup('部位 UC 宏', '用于特写图的人物负面提示词，排除远离该部位的身体结构。', ucEntries);
}

export const page = {
    render(container) { container.innerHTML = renderPartMacroReference(); },
};
