import { renderActionBar, renderButton, renderField, renderGroup, renderNumberField, renderSelectField, renderToggle } from '../settingsUi.js';
import { getSettingDefinition } from '../../../settings/settingsSchema.js';
import { getSettings, updateSettings } from '../../../settings/settings.js';
import { notify } from '../../../utils/notifications.js';

const ROLES = [
    { value: 'system', label: 'System' },
    { value: 'user', label: 'User' },
    { value: 'assistant', label: 'Assistant' },
];

function renderInjectionFields(settings, prefix, label, hint) {
    const enabled = prefix + 'Enabled';
    const role = prefix + 'Role';
    const depth = prefix + 'Depth';
    const { min, max } = getSettingDefinition(depth);
    return renderToggle({ id: 'mt_' + enabled, label, hint, checked: settings[enabled] })
        + renderSelectField({ id: 'mt_' + role, label: '身份', options: ROLES, value: settings[role] })
        + renderNumberField({
            id: 'mt_' + depth, label: '深度', value: settings[depth], min, max, attrs: 'required',
        });
}

function renderInjectionSettingsHtml(settings) {
    const syncHint = settings.asyncProcessingEnabled
        ? '当前为异步模式，同步提示词暂停注入。切回同步模式后按此设置生效。'
        : '仅在同步模式下注入。正文留空时不注入。';
    const body = renderField({ id: 'mt_syncPrompt', label: '正文', kind: 'area' },
        `<div class="mt-macro-preview-wrapper mt-sync-prompt-wrapper">
            <textarea id="mt_syncPrompt" class="mt-macro-preview-textarea" spellcheck="false"></textarea>
            <div class="mt-drag-resizer"><div class="mt-drag-resizer-line"></div></div>
        </div>`);
    return '<div id="mt_injection_editor" class="mt-page">'
        + renderGroup({ title: '同步生成提示词' },
            renderInjectionFields(settings, 'syncPrompt', '注入提示词', syncHint) + body)
        + renderGroup({ title: '人物表数据' },
            renderInjectionFields(settings, 'tableInjection', '注入人物表',
                '同步和异步模式均可使用。自动读取当前聊天的表名、表头和人物记录。没有人物记录时不注入。'))
        + renderActionBar(
            renderButton({ id: 'mt_save_injection', label: '保存设置', kind: 'primary' }),
            settings.enabled ? '保存后从下一次生成开始生效。' : '插件已关闭。保存的设置会在启用插件后生效。')
        + '</div>';
}

let savedForm = '';

function readForm() {
    const updates = { syncPrompt: document.getElementById('mt_syncPrompt').value };
    for (const prefix of ['syncPrompt', 'tableInjection']) {
        updates[prefix + 'Enabled'] = document.getElementById(`mt_${prefix}Enabled`).checked;
        updates[prefix + 'Role'] = document.getElementById(`mt_${prefix}Role`).value;
        updates[prefix + 'Depth'] = document.getElementById(`mt_${prefix}Depth`).valueAsNumber;
    }
    return updates;
}

export const page = {
    render(container, { syncPromptHeight }) {
        const settings = getSettings();
        container.innerHTML = renderInjectionSettingsHtml(settings);
        const field = document.getElementById('mt_syncPrompt');
        field.value = settings.syncPrompt;
        if (syncPromptHeight) field.parentElement.style.height = syncPromptHeight;
        savedForm = JSON.stringify(readForm());
    },
    hasUnsavedChanges: () => JSON.stringify(readForm()) !== savedForm,
    click(event) {
        if (event.target.closest('button')?.id !== 'mt_save_injection') return false;
        for (const prefix of ['syncPrompt', 'tableInjection']) {
            if (!document.getElementById(`mt_${prefix}Depth`).reportValidity()) return true;
        }
        const updates = readForm();
        updateSettings(updates);
        savedForm = JSON.stringify(updates);
        notify('success', '提示词注入设置已保存');
        return true;
    },
};
