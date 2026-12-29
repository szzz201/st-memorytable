import { createSettingBindings } from '../settingBindings.js';
import { renderButton, renderEditorGroup, renderField, renderGroup, renderNumberField, renderToggle } from '../settingsUi.js';
import { downloadJsonFile, readJsonFromUserFile } from '../../importExport.js';
import { getSettingDefinition } from '../../../settings/settingsSchema.js';
import { getSettings, updateSettings } from '../../../settings/settings.js';
import { getAsyncConfigError } from '../../../asyncDrawing/asyncModelClient.js';
import { renderTextModelOptions, fetchGeneralModelList } from './generalModelSettings.js';
import { notify } from '../../../utils/notifications.js';

const settingBindings = createSettingBindings([
    { key: 'asyncProcessingModel', id: 'mt_asyncProcessingModel', event: 'change', read: 'value' },
    { key: 'asyncProcessingHanThreshold', id: 'mt_asyncProcessingHanThreshold', event: 'blur', read: 'number' },
    { key: 'asyncProcessingRetryCount', id: 'mt_asyncProcessingRetryCount', event: 'blur', read: 'number' },
    { key: 'asyncProcessingTimeoutMs', id: 'mt_asyncProcessingTimeoutMs', event: 'blur', read: 'number', scale: 1000 },
    { key: 'asyncProcessingSystemPrompt', id: 'mt_asyncProcessingSystemPrompt', event: 'blur', read: 'value' },
]);

function renderRequestTemplate(configured) {
    const status = configured ? '已配置' : '请先导入预设';
    return renderGroup({
        title: '异步请求预设',
        className: 'mt-async-template',
        actions: `<output id="mt_async_template_status">${status}</output>`,
        note: [
            '导入 JSON 后立即保存。预设只定义请求格式，系统提示词在下方单独填写。',
            '在 messages 的 content 中各写一次 <code>{{MT_SYSTEM_PROMPT}}</code>（系统提示词）和 <code>{{MT_INPUT}}</code>（本批输入），至少写一次 <code>{{MT_NOVEL_CONTENT}}</code>（正文）。',
        ],
    }, `<div id="mt_async_template_actions">
        ${renderButton({ id: 'mt_async_template_import', label: '导入 JSON' })}
        ${renderButton({ id: 'mt_async_template_edit', label: configured ? '查看与编辑' : '手动填写' })}
        ${configured ? renderButton({ id: 'mt_async_template_export', label: '导出 JSON' })
            + renderButton({ id: 'mt_async_template_clear', label: '清除预设', kind: 'danger' }) : ''}
    </div>
    <div id="mt_async_template_editor" hidden>
        <textarea id="mt_asyncRequestTemplate" class="mt-input" rows="12" aria-label="异步请求预设 JSON" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
        <div class="mt-actions">
            ${renderButton({ id: 'mt_async_template_cancel', label: '取消' })}
            ${renderButton({ id: 'mt_async_template_save', label: '保存预设', kind: 'primary' })}
        </div>
    </div>
    <p id="mt_async_template_error" role="alert" hidden></p>`);
}

function renderAsyncProcessingSettingsHtml(settings) {
    const threshold = getSettingDefinition('asyncProcessingHanThreshold');
    const retry = getSettingDefinition('asyncProcessingRetryCount');
    const timeout = getSettingDefinition('asyncProcessingTimeoutMs');
    return renderGroup({ note: [
        'URL 和 API Key 使用设置总览中的通用基础模型。',
        '<span id="mt_async_config_error" role="alert" hidden></span>',
    ] },
        renderToggle({
            id: 'mt_asyncProcessingEnabled', label: '启用异步模式', checked: settings.asyncProcessingEnabled,
            hint: settings.enabled ? '开启后只暂停同步生成提示词，人物表数据仍按独立开关注入。' : '插件已关闭。可提前配置异步模式，启用插件后生效。',
        })
        + renderField({ id: 'mt_asyncProcessingModel', label: '模型' },
            `<select id="mt_asyncProcessingModel">${renderTextModelOptions(settings, settings.asyncProcessingModel)}</select>`
            + renderButton({ id: 'mt_asyncFetchModels', label: '拉取模型' }))
        + renderNumberField({
            id: 'mt_asyncProcessingHanThreshold', label: '每批汉字数', hint: '正文达到该字数后发送一批', unit: '字',
            value: settings.asyncProcessingHanThreshold, min: threshold.min,
        })
        + renderNumberField({
            id: 'mt_asyncProcessingRetryCount', label: '失败重试', unit: '次',
            value: settings.asyncProcessingRetryCount, min: retry.min, max: retry.max,
        })
        + renderNumberField({
            id: 'mt_asyncProcessingTimeoutMs', label: '请求超时', unit: '秒',
            value: settings.asyncProcessingTimeoutMs / 1000, min: timeout.min / 1000, max: timeout.max / 1000,
        }))
        + renderRequestTemplate(settings.asyncRequestTemplate !== undefined)
        + renderEditorGroup({
            id: 'mt_asyncProcessingSystemPrompt', title: '异步任务系统提示词', rows: 12,
            value: settings.asyncProcessingSystemPrompt || '',
        });
}

let openedTemplate = '';

function showTemplateEditor(editing) {
    document.getElementById('mt_async_template_actions').hidden = editing;
    document.getElementById('mt_async_template_editor').hidden = !editing;
    const field = document.getElementById('mt_asyncRequestTemplate');
    field.value = editing ? JSON.stringify(getSettings().asyncRequestTemplate, null, 2) ?? '' : '';
    openedTemplate = field.value;
    if (editing) field.focus();
    else document.getElementById('mt_async_template_edit').focus();
}

async function saveTemplate(fromFile, ctx) {
    const errorText = document.getElementById('mt_async_template_error');
    const actions = fromFile ? document.getElementById('mt_async_template_actions').querySelectorAll('button') : [];
    for (const action of actions) action.disabled = true;
    try {
        const template = fromFile ? await readJsonFromUserFile() : JSON.parse(document.getElementById('mt_asyncRequestTemplate').value);
        if (template === undefined || !ctx.isCurrent()) return;
        // null 是设置层的清除指令，只能由用户确认清除后提交。
        if (template === null) throw new TypeError('请求预设不能为 null。要移除预设，请使用“清除预设”。');
        updateSettings({ asyncRequestTemplate: template });
    } catch (error) {
        errorText.textContent = error instanceof SyntaxError ? `JSON 格式有误，未保存。${error.message}` : error.message;
        errorText.hidden = false;
        throw error;
    } finally {
        for (const action of actions) action.disabled = false;
    }
    await ctx.render();
    notify('success', '异步请求预设已保存');
}

export const page = {
    render(container) { container.innerHTML = renderAsyncProcessingSettingsHtml(getSettings()); },
    hasUnsavedChanges() {
        const field = document.getElementById('mt_asyncRequestTemplate');
        return !document.getElementById('mt_async_template_editor').hidden && field.value !== openedTemplate;
    },
    async click(event, ctx) {
        const button = event.target.closest('button');
        if (!button) return false;
        document.getElementById('mt_async_template_error').hidden = true;
        switch (button.id) {
            case 'mt_asyncFetchModels':
                await fetchGeneralModelList(button, {
                    isCurrent: ctx.isCurrent,
                    select: document.getElementById('mt_asyncProcessingModel'),
                    selectedModel: () => getSettings().asyncProcessingModel,
                });
                break;
            case 'mt_async_template_edit': showTemplateEditor(true); break;
            case 'mt_async_template_cancel': showTemplateEditor(false); break;
            case 'mt_async_template_save':
            case 'mt_async_template_import':
                await saveTemplate(button.id === 'mt_async_template_import', ctx);
                break;
            case 'mt_async_template_export':
                downloadJsonFile('memorytable-async-request.json', getSettings().asyncRequestTemplate);
                break;
            case 'mt_async_template_clear':
                if (!confirm('确定清除已保存的异步请求预设？异步模式将同时关闭，系统提示词会保留。')) return true;
                updateSettings({ asyncRequestTemplate: null, asyncProcessingEnabled: false });
                await ctx.render();
                break;
            default: return false;
        }
        return true;
    },
    change({ target }) {
        const errorText = document.getElementById('mt_async_config_error');
        const binding = settingBindings.find(target.id, 'change');
        if (binding) {
            updateSettings({ [binding.key]: settingBindings.read(target, binding) });
            errorText.hidden = true;
            return true;
        }
        if (target.id !== 'mt_asyncProcessingEnabled') return false;
        const reason = target.checked && getAsyncConfigError({ ...getSettings(), asyncProcessingEnabled: true });
        errorText.hidden = !reason;
        if (reason) {
            target.checked = false;
            errorText.textContent = reason;
            notify('warning', reason, 'MemoryTable');
            return true;
        }
        updateSettings({ asyncProcessingEnabled: target.checked });
        return true;
    },
    blur({ target }) {
        const binding = settingBindings.find(target.id, 'blur');
        if (!binding) return false;
        settingBindings.save(target, binding, { getSettings, updateSettings });
        if (target.id === 'mt_asyncProcessingSystemPrompt') document.getElementById('mt_async_config_error').hidden = true;
        return true;
    },
};
