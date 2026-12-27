import { createSettingBindings } from '../settingBindings.js';
import { renderField, renderGroup, renderInput, renderOptions } from '../settingsUi.js';
import { updateSettings, getSettings } from '../../../settings/settings.js';
import { fetchTextModels } from '../../../models/textModelClient.js';
import { notify } from '../../../utils/notifications.js';

const settingBindings = createSettingBindings([
    { key: 'generalBaseUrl', id: 'mt_generalBaseUrl', event: 'blur', read: 'trimmed' },
    { key: 'generalApiKey', id: 'mt_generalApiKey', event: 'blur', read: 'trimmed' },
]);

/** 最近一次拉取的模型列表，由各选择模型的页面共用，只对拉取时的 URL 和 API Key 有效。 */
let modelList = null;

export function renderTextModelOptions(settings, selectedModel) {
    const models = new Set(modelList && isCurrentConnection(modelList, settings) ? modelList.models : []);
    if (selectedModel) models.add(selectedModel);
    return renderOptions([{ value: '', label: '请选择模型' }, ...[...models].sort((a, b) => a.localeCompare(b))], selectedModel);
}

function isCurrentConnection({ baseUrl, apiKey }, settings = getSettings()) {
    return settings.generalBaseUrl === baseUrl && settings.generalApiKey === apiKey;
}

export function renderGeneralModelSettingsHtml(settings) {
    return renderGroup({ title: '通用基础模型', note: '供异步处理和人物识别共用，模型在各自页面选择。修改后自动保存。', className: 'mt-general-model' },
        renderField({ id: 'mt_generalBaseUrl', label: 'URL' },
            renderInput({ id: 'mt_generalBaseUrl', type: 'url', value: settings.generalBaseUrl, attrs: 'placeholder="https://example.com/v1"' }))
        + renderField({ id: 'mt_generalApiKey', label: 'API Key' },
            renderInput({ id: 'mt_generalApiKey', type: 'password', value: settings.generalApiKey })));
}

export function handleGeneralModelBlur(event) {
    const binding = settingBindings.find(event.target.id, 'blur');
    if (!binding) return false;
    if (event.target.type === 'url' && !event.target.reportValidity()) return true;
    updateSettings({ [binding.key]: settingBindings.read(event.target, binding) });
    return true;
}

export async function fetchGeneralModelList(button, { isCurrent, select, selectedModel }) {
    const { generalBaseUrl: baseUrl, generalApiKey: apiKey } = getSettings();
    if (!baseUrl || !apiKey) {
        notify('warning', '请先在设置总览填写通用基础模型的 URL 和 API Key');
        return;
    }
    const ownsResult = () => isCurrent() && select.isConnected && isCurrentConnection({ baseUrl, apiKey });
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 拉取中…';
    try {
        const models = await fetchTextModels({ baseUrl, apiKey });
        if (isCurrentConnection({ baseUrl, apiKey })) modelList = { baseUrl, apiKey, models };
        if (!ownsResult()) return;
        select.innerHTML = renderTextModelOptions(getSettings(), selectedModel());
        notify('success', `已拉取 ${models.length} 个模型`);
    } catch (error) {
        console.error('[MemoryTable] 通用模型列表拉取失败:', error);
        if (ownsResult()) notify('error', error.message, '记忆表格');
    } finally {
        button.disabled = false;
        button.textContent = '拉取模型';
    }
}
