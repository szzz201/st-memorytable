import { renderGroup, renderSettingsLink, renderToggle } from '../settingsUi.js';
import { SETTINGS_SIDEBAR } from '../settingsPages.js';
import { getSettingsAppearanceLabel } from '../settingsAppearance.js';
import { renderGeneralModelSettingsHtml, fetchGeneralModelList, handleGeneralModelField } from './generalModelSettings.js';
import { getSettings, updateSettings } from '../../../settings/settings.js';

function injectionDetail(settings) {
    if (!settings.enabled) return '插件已关闭';
    if (!settings.syncPromptEnabled && !settings.tableInjectionEnabled) return '两项已关闭';
    if (settings.asyncProcessingEnabled && settings.syncPromptEnabled) return '同步提示词已暂停';
    if (settings.syncPromptEnabled && !settings.syncPrompt.trim()) return '同步正文待填写';
    if (settings.syncPromptEnabled && settings.tableInjectionEnabled) return '两项已开启';
    return settings.syncPromptEnabled ? '仅同步提示词' : '仅人物表数据';
}

function renderMainSettingsHtml(settings) {
    const status = {
        injection: { detail: injectionDetail(settings) },
        'voice-settings': { detail: `${settings.voiceCategories.length} 个音色分类` },
        'async-settings': {
            detail: !settings.enabled ? '插件已关闭' : settings.asyncProcessingEnabled ? '已启用' : '未启用',
            on: settings.enabled && settings.asyncProcessingEnabled,
        },
        'novelai-settings': { detail: settings.novelAiApiKey ? '已配置' : '未配置', on: Boolean(settings.novelAiApiKey) },
    };
    const details = { appearance: { detail: getSettingsAppearanceLabel() }, ...status };
    const renderLinks = items => items.map(item => renderSettingsLink({ ...item, ...details[item.page] })).join('');
    const groups = SETTINGS_SIDEBAR.map(({ title, items }) => ({ title, items: items.filter(({ page }) => page !== 'main') }));
    // 电脑上侧栏负责导航，这里只列有状态可看的功能；手机没有侧栏，列出全部入口。
    return renderGroup({}, renderToggle({ id: 'mt_enabled', label: '启用插件', checked: settings.enabled }))
        + renderGeneralModelSettingsHtml(settings)
        + renderGroup({ title: '当前配置', className: 'mt-desktop-only' },
            renderLinks(groups.flatMap(({ items }) => items).filter(({ page }) => page in status)))
        + groups.map(({ title, items }) => renderGroup({ title, className: 'mt-phone-only' }, renderLinks(items))).join('');
}

export const page = {
    render(container) { container.innerHTML = renderMainSettingsHtml(getSettings()); },
    async click(event, ctx) {
        const btn = event.target?.closest?.('button');
        if (btn?.id !== 'mt_generalFetchModels') return false;
        await fetchGeneralModelList(btn, {
            ...ctx,
            select: document.getElementById('mt_generalModel'),
            selectedModel: () => getSettings().generalModel,
        });
        return true;
    },
    change(event, ctx) {
        if (handleGeneralModelField(event, 'change')) return true;
        if (event.target?.id !== 'mt_enabled') return false;
        updateSettings({ enabled: event.target.checked });
        return ctx.render();
    },
    blur(event) { return handleGeneralModelField(event, 'blur'); },
};
