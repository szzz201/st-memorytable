import { renderExtensionTemplateAsync } from '/scripts/extensions.js';
import { EXTENSION_NAME } from '../../settings/settings.js';
import { BRAND_MARK, settingsIcon, renderSettingsSidebarHtml, updateSettingsWindowNavigation } from './settingsUi.js';
import { initSettingsSelects } from './settingsSelect.js';
import { initSettingsKeyboard } from './settingsKeyboard.js';
import { applySettingsAppearance } from './settingsAppearance.js';
import { SETTINGS_PAGES } from './settingsPages.js';

export let navigateSettingsWindow;

/** 由按需加载的设置视图提供：离开当前页前确认，参数为下一页，关闭窗口时为空。 */
let confirmLeaving = () => true;
export function setLeaveConfirmation(confirmation) { confirmLeaving = confirmation; }

export async function initSettingsWindow({ renderView }) {
    const html = await renderExtensionTemplateAsync(`third-party/${EXTENSION_NAME}/ui`, 'settingsWindow');
    document.body.insertAdjacentHTML('beforeend', html);
    const dialog = document.getElementById('memorytable_settings_dialog');
    const content = document.getElementById('memorytable_settings_content');
    const back = document.getElementById('memorytable_settings_back');
    const close = document.getElementById('memorytable_settings_close');
    back.innerHTML = settingsIcon('back');
    close.innerHTML = settingsIcon('close');
    for (const mark of dialog.querySelectorAll('.mt-brand-mark')) mark.innerHTML = BRAND_MARK;
    dialog.querySelector('.mt-sidebar nav').innerHTML = renderSettingsSidebarHtml();
    initSettingsSelects(content);
    initSettingsKeyboard(dialog, content);
    applySettingsAppearance();

    const entry = document.createElement('div');
    entry.id = 'memorytable_open_settings';
    entry.className = 'list-group-item flex-container flexGap5 interactable';
    entry.innerHTML = '<div class="fa-fw fa-solid fa-sliders extensionsMenuExtensionButton" aria-hidden="true"></div><span>打开记忆表格设置</span>';
    entry.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        entry.click();
    });
    document.getElementById('extensionsMenu').appendChild(entry);

    async function showPage(page) {
        const view = SETTINGS_PAGES[page].view;
        for (const panel of content.children) {
            panel.classList.toggle('active', panel.id === `memorytable_${view}_view`);
        }
        updateSettingsWindowNavigation(page);
        content.scrollTop = 0;
        content.setAttribute('aria-busy', 'true');
        try {
            await renderView('settings', { page });
            if (view !== 'settings') await renderView(view, { page });
        } finally {
            content.setAttribute('aria-busy', 'false');
        }
    }

    navigateSettingsWindow = showPage;

    entry.addEventListener('click', async () => {
        applySettingsAppearance();
        dialog.showModal();
        await showPage('main');
        close.focus();
    });
    const closeWindow = () => { if (confirmLeaving()) dialog.close(); };
    close.addEventListener('click', closeWindow);
    dialog.addEventListener('cancel', event => {
        if (event.target === dialog && !confirmLeaving()) event.preventDefault();
    });
    dialog.addEventListener('click', event => {
        if (event.target === dialog) {
            const rect = dialog.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right
                || event.clientY < rect.top || event.clientY > rect.bottom) closeWindow();
            return;
        }
        const target = event.target.closest('[data-mt-settings-page]');
        if (target && confirmLeaving(target.dataset.mtSettingsPage)) void showPage(target.dataset.mtSettingsPage);
    });
}
