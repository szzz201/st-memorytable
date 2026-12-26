import { renderActionBar, renderButton, renderEmpty, renderField, renderGroup, renderIconButton, renderInput, renderSettingsLink, settingsIcon } from '../settingsUi.js';
import { getSettings, updateSettings } from '../../../settings/settings.js';
import { DRAWING_TABLE, PART_MACROS, PART_UC_MACROS } from '../../../settings/drawingTable.js';
import { escapeHtml } from '../../../utils/html.js';
import { getMacroRegistry } from '../../../prompt/macroProvider.js';
import { saveConfiguredTextMacroEntries, getConfiguredTextMacroEntries } from '../../../message/compile/macroResolver.js';
import { showFixedMacroPreview } from '../../macroPreview.js';

let configuredTextMacroDraft = null;

function renderMacroSettingsHtml() {
    const separator = getSettings().rowMacroSeparator;
    const references = getMacroRegistry().map(({ name, description }) => `
        <button type="button" class="mt-link mt-macro-reference-item" data-macro-name="${escapeHtml(name)}">
            <span class="mt-link-label"><code>{{${escapeHtml(name)}}}</code><small>${escapeHtml(description)}</small></span>${settingsIcon('chevron')}
        </button>`).join('');
    return renderGroup({ title: '输出宏', note: 'AI 回复中的 {{宏}} 显示时替换为对应内容。' },
        renderSettingsLink({ page: 'advanced-macros', icon: 'macro', label: '高级文本宏', detail: `${getConfiguredTextMacroEntries().length} 条` })
        + renderSettingsLink({ page: 'advanced-row-macros', icon: 'columns', label: '部位宏说明', detail: `${PART_MACROS.length + PART_UC_MACROS.length} 组` })
        + renderField({
            id: 'mt_rowMacroSeparator', label: '部位宏分隔符', kind: 'number',
            hint: `{{人物名${escapeHtml(separator)}部位名}} 只展开该部位对应的列`,
        }, renderInput({ id: 'mt_rowMacroSeparator', value: separator })))
        + renderGroup({ title: '固定宏', note: '已注册到酒馆，可在提示词中使用。点击查看当前内容。' }, references);
}

function renderMacroReferenceEntry(names, macroName, content) {
    const [name, ...otherNames] = names;
    return `<div>
        <dt><code>{{${escapeHtml(macroName(name))}}}</code>${otherNames.length ? `<small>别名　${escapeHtml(otherNames.join('、'))}</small>` : ''}</dt>
        <dd>${escapeHtml(content)}</dd>
    </div>`;
}

function renderPartMacroReference() {
    const separator = getSettings().rowMacroSeparator;
    const columns = new Map(DRAWING_TABLE.columns.map(column => [column.key, column]));
    const partEntries = PART_MACROS.map(({ aliases, columnKeys }) => renderMacroReferenceEntry(
        aliases.split('/'), name => `人物名${separator}${name}`, columnKeys.map(key => columns.get(key).label).join('、')));
    // 逗号后补空格只为窄屏按单词换行，宏内容本身不变。
    const ucEntries = PART_UC_MACROS.map(({ aliases, value }) => renderMacroReferenceEntry(
        aliases.split('/'), name => name, value.replaceAll(',', ', ')));
    return renderGroup({
        title: '部位宏与对应列',
        actions: '<span>只读</span>',
        note: '将“人物名”替换为人物表中的姓名。使用同组别名会展开相同的列。',
    }, `<dl class="mt-macro-reference-list">${partEntries.join('')}</dl>`)
        + renderGroup({
            title: '部位 UC 宏',
            actions: '<span>只读</span>',
            note: '用于特写图的人物负面提示词，排除远离该部位的身体结构。',
        }, `<dl class="mt-macro-reference-list">${ucEntries.join('')}</dl>`);
}

function renderTextMacros() {
    configuredTextMacroDraft ??= getConfiguredTextMacroEntries();
    const entries = configuredTextMacroDraft.map(({ aliases, value }, index) => `
        <div class="memorytable-macro-entry">
            <input type="text" class="mt-input mt-input-title mt_advanced_macro_aliases" value="${escapeHtml(aliases)}" placeholder="宏名/别名" aria-label="宏名 / 别名" autocomplete="off" spellcheck="false">
            ${renderIconButton({ icon: 'trash', label: '删除', className: 'mt_advanced_macro_delete', attrs: `data-macro-index="${index}"` })}
            <textarea class="mt-input mt_advanced_macro_value" rows="1" placeholder="tag1, tag2" aria-label="宏内容" spellcheck="false">${escapeHtml(value)}</textarea>
        </div>`);
    return `<div class="mt-page">
        <section class="mt-group">
            <header class="mt-group-header">
                <p class="mt-note">上方填写宏名，多个别名用 / 分隔。下方填写展开内容。</p>
                <div class="mt-actions">${renderButton({ id: 'mt_advanced_macro_add', label: '新增宏' })}</div>
            </header>
            <div id="mt_advanced_macro_list" class="mt-card">${entries.join('') || renderEmpty('暂无高级文本宏。')}</div>
        </section>
        ${renderActionBar(renderButton({ id: 'mt_advanced_macro_save', label: '保存', kind: 'primary' }), '修改保存后生效。')}
    </div>`;
}

function captureTextMacros() {
    const list = document.getElementById('mt_advanced_macro_list');
    configuredTextMacroDraft = [...list.querySelectorAll('.memorytable-macro-entry')].map(entry => ({
        aliases: entry.querySelector('.mt_advanced_macro_aliases').value,
        value: entry.querySelector('.mt_advanced_macro_value').value,
    }));
    return configuredTextMacroDraft;
}

export const page = {
    render(container, { pageId }) {
        if (pageId === 'advanced-macros') container.innerHTML = renderTextMacros();
        else if (pageId === 'advanced-row-macros') container.innerHTML = renderPartMacroReference();
        else container.innerHTML = renderMacroSettingsHtml();
    },
    async click(event, ctx) {
        const button = event.target.closest('button');
        if (!button) return false;
        if (button.classList.contains('mt-macro-reference-item')) {
            showFixedMacroPreview(button.dataset.macroName, button);
        } else if (button.id === 'mt_advanced_macro_add') {
            captureTextMacros().push({ aliases: '', value: '' });
            if (await ctx.render()) document.getElementById('mt_advanced_macro_list').lastElementChild.querySelector('input').focus();
        } else if (button.id === 'mt_advanced_macro_save') {
            saveConfiguredTextMacroEntries(captureTextMacros());
            configuredTextMacroDraft = null;
            await ctx.navigate('macro-settings');
            toastr.success('高级文本宏已保存');
        } else if (button.classList.contains('mt_advanced_macro_delete')) {
            captureTextMacros().splice(Number(button.dataset.macroIndex), 1);
            await ctx.render();
        } else return false;
        return true;
    },
    blur({ target }) {
        if (target.id !== 'mt_rowMacroSeparator') return false;
        updateSettings({ rowMacroSeparator: target.value.trim() });
        return true;
    },
    leaveSection() { configuredTextMacroDraft = null; },
};
