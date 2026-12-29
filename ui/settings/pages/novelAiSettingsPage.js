import { Popup, PopupUtils, POPUP_TYPE } from '/scripts/popup.js';
import { styleSettingsPopup } from '../settingsUi.js';
import { renderNovelAiSettingsHtml, handleNovelAiSettingsClick, handleNovelAiSettingsChange, handleNovelAiSettingsBlur } from './novelAiSettingsUi.js';
import { renderPromptSettingsSection } from './novelAiPromptPresetsUi.js';
import { getSettings, updateSettings } from '../../../settings/settings.js';

async function requestPromptPresetName() {
    const popup = new Popup(
        PopupUtils.BuildTextWithHeader('另存为提示词预设', '请输入新预设名称'),
        POPUP_TYPE.INPUT,
        '',
        {
            okButton: '保存',
            cancelButton: '取消',
        },
    );
    styleSettingsPopup(popup);
    const value = await popup.show();
    return typeof value === 'string' ? value : null;
}

export const page = {
    render(container, { pageId }) {
        container.innerHTML = (pageId === 'novelai-prompts' ? renderPromptSettingsSection : renderNovelAiSettingsHtml)(getSettings());
    },
    click(event, { render, isCurrent }) {
        return handleNovelAiSettingsClick(event, {
            getSettings, updateSettings, isCurrent, requestPromptPresetName,
            render: () => { if (isCurrent()) render(); },
        });
    },
    change(event, { render }) { return handleNovelAiSettingsChange(event, { getSettings, updateSettings, render }); },
    blur(event, { render }) { return handleNovelAiSettingsBlur(event, { getSettings, updateSettings, render }); },
};
