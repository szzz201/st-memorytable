import { createSettingBindings } from '../settingBindings.js';
import { renderButton, renderField, renderGroup, renderInput, renderOptions } from '../settingsUi.js';
import { updateSettings, getSettings } from '../../../settings/settings.js';
import { fetchTextModels } from '../../../models/textModelClient.js';

const settingBindings = createSettingBindings([
    { key: 'generalBaseUrl', id: 'mt_generalBaseUrl', event: 'blur', read: 'trimmed' },
    { key: 'generalApiKey', id: 'mt_generalApiKey', event: 'blur', read: 'trimmed' },
    { key: 'generalModel', id: 'mt_generalModel', event: 'change', read: 'value' },
]);

let modelList = null;

export function renderTextModelOptions(settings, selectedModel) {
    const matches = modelList?.baseUrl === settings.generalBaseUrl && modelList?.apiKey === settings.generalApiKey;
    const models = new Set(matches ? modelList.models : []);
    if (selectedModel) models.add(selectedModel);
    return renderOptions([{ value: '', label: '请选择模型' }, ...[...models].sort((a, b) => a.localeCompare(b))], selectedModel);
}

export function renderGeneralModelSettingsHtml(settings) {
    return renderGroup({ title: '通用基础模型', note: '供异步处理和人物识别共用，修改后自动保存。', className: 'mt-general-model' },
        renderField({ id: 'mt_generalBaseUrl', label: 'URL' },
            renderInput({ id: 'mt_generalBaseUrl', type: 'url', value: settings.generalBaseUrl, attrs: 'placeholder="https://example.com/v1"' }))
        + renderField({ id: 'mt_generalApiKey', label: 'API Key' },
            renderInput({ id: 'mt_generalApiKey', type: 'password', value: settings.generalApiKey }))
        + renderField({ id: 'mt_generalModel', label: '模型' },
            `<select id="mt_generalModel">${renderTextModelOptions(settings, settings.generalModel)}</select>`
            + renderButton({ id: 'mt_generalFetchModels', label: '拉取模型' })));
}

export function handleGeneralModelField(event, eventType) {
    const binding = settingBindings.find(event.target.id, eventType);
    if (!binding) return false;
    if (event.target.type === 'url' && !event.target.reportValidity()) return true;
    updateSettings({ [binding.key]: settingBindings.read(event.target, binding) });
    if (eventType === 'blur') {
        document.getElementById('mt_generalModel').innerHTML = renderTextModelOptions(getSettings(), getSettings().generalModel);
    }
    return true;
}

export async function fetchGeneralModelList(button, { isCurrent, select, selectedModel }) {
    const { generalBaseUrl: baseUrl, generalApiKey: apiKey } = getSettings();
    if (!baseUrl || !apiKey) {
        toastr.warning('请先在设置总览填写通用基础模型的 URL 和 API Key');
        return;
    }
    const ownsResult = () => isCurrent() && select.isConnected
        && getSettings().generalBaseUrl === baseUrl && getSettings().generalApiKey === apiKey;
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 拉取中…';
    try {
        const models = await fetchTextModels({ baseUrl, apiKey });
        if (!ownsResult()) return;
        modelList = { baseUrl, apiKey, models };
        select.innerHTML = renderTextModelOptions(getSettings(), selectedModel());
        toastr.success(`已拉取 ${models.length} 个模型`);
    } catch (error) {
        console.error('[MemoryTable] 通用模型列表拉取失败:', error);
        if (ownsResult()) toastr.error(error.message, '记忆表格', { escapeHtml: true });
    } finally {
        button.disabled = false;
        button.textContent = '拉取模型';
    }
}
