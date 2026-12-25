import { renderGroup, settingsIcon } from '../settingsUi.js';
import { readAppearance, PALETTES, writeAppearance, applySettingsAppearance } from '../settingsAppearance.js';

const MODES = { host: '跟随酒馆', light: '浅色', dark: '深色' };

function renderSettingsAppearanceHtml() {
    const { mode, palette } = readAppearance();
    const modes = Object.entries(MODES).map(([value, label]) => `
        <button type="button" class="mt-mode" data-mt-appearance-mode="${value}" aria-pressed="${mode === value}">
            <span class="mt-mode-window" data-preview="${value}"><span></span><span></span></span>${label}
        </button>`).join('');
    const swatches = Object.entries(PALETTES).map(([value, { label, color }]) => `
        <button type="button" class="mt-swatch" data-mt-appearance-palette="${value}" aria-pressed="${palette === value}">
            <span style="--swatch: ${color}">${settingsIcon('check')}</span>${label}
        </button>`).join('');
    return `<section class="mt-group">
        <header class="mt-group-header"><h3>显示模式</h3></header>
        <div class="mt-modes" role="group" aria-label="显示模式">${modes}</div>
    </section>`
        + renderGroup({ title: '基准配色', note: '只作用于设置窗口，保存在当前浏览器。' },
            `<div class="mt-swatches" role="group" aria-label="基准配色">${swatches}</div>`);
}

function handleSettingsAppearanceClick(event) {
    const button = event.target.closest('[data-mt-appearance-mode], [data-mt-appearance-palette]');
    if (!button) return false;
    const appearance = readAppearance();
    if (button.dataset.mtAppearanceMode) appearance.mode = button.dataset.mtAppearanceMode;
    if (button.dataset.mtAppearancePalette) appearance.palette = button.dataset.mtAppearancePalette;
    writeAppearance(appearance);
    applySettingsAppearance();
    for (const option of button.parentElement.children) option.setAttribute('aria-pressed', String(option === button));
    return true;
}

export const page = {
    render(container) { container.innerHTML = renderSettingsAppearanceHtml(); },
    click: handleSettingsAppearanceClick,
};
