import { SETTINGS_SIDEBAR, SETTINGS_PAGES } from './settingsPages.js';
import { escapeHtml } from '../../utils/html.js';

// 图形取自 Lucide（ISC 许可）。
const ICON_PATHS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2Z"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 9v12"/>',
    prompt: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/><path d="M13 8H7M17 12H7"/>',
    macro: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 21h1a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
    columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18"/>',
    voice: '<path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3"/>',
    people: '<path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/>',
    storage: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0"/>',
    workflow: '<rect x="3" y="3" width="8" height="8" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    transfer: '<path d="m3 16 4 4 4-4M7 20V4M21 8l-4-4-4 4M17 4v16"/>',
    logs: '<path d="M15 12h-5M15 8h-5M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    updown: '<path d="m7 15 5 5 5-5M7 9l5-5 5 5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>',
    copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
    open: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
};

export function settingsIcon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

// 插件标志：一张首列着色的小表格。
export const BRAND_MARK = `<svg viewBox="0 0 28 28" aria-hidden="true">
    <rect width="28" height="28" rx="8" fill="var(--mt-solid)"/>
    <path d="M9.5 7h9A2.5 2.5 0 0 1 21 9.5v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 7 18.5v-9A2.5 2.5 0 0 1 9.5 7ZM7 11.7h14M11.7 11.7V21" fill="none" stroke="var(--mt-on-solid)" stroke-width="1.6"/>
</svg>`;

export function renderSettingsSidebarHtml() {
    return SETTINGS_SIDEBAR.map(({ title, items }) => `<section><h3>${title}</h3>${items.map(({ page, icon, label }) => `
        <button type="button" class="mt-nav-item" data-mt-settings-page="${page}">${settingsIcon(icon)}<span>${label}</span></button>`).join('')}</section>`).join('');
}

export function updateSettingsWindowNavigation(page) {
    const { title, parent, section = page } = SETTINGS_PAGES[page];
    const dialog = document.getElementById('memorytable_settings_dialog');
    dialog.dataset.page = page;
    dialog.querySelector('#memorytable_settings_title').textContent = title;
    const back = dialog.querySelector('#memorytable_settings_back');
    back.hidden = parent === null;
    back.dataset.mtSettingsPage = parent || '';
    back.title = parent ? `返回${SETTINGS_PAGES[parent].title}` : '';
    back.ariaLabel = back.title;
    for (const button of dialog.querySelectorAll('.mt-nav-item')) {
        if (button.dataset.mtSettingsPage === section) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    }
}

// 在 show() 前应用主题；酒馆的 onOpen 会等待打开动画结束。
export function styleSettingsPopup(popup) {
    const dialog = document.getElementById('memorytable_settings_dialog');
    popup.dlg.classList.add('mt-settings-popup');
    popup.dlg.dataset.colorMode = dialog.dataset.colorMode;
    popup.dlg.style.colorScheme = dialog.style.colorScheme;
    popup.dlg.style.setProperty('--mt-accent', dialog.style.getPropertyValue('--mt-accent'));
}

// ---------------------------------------------------------------------------
//  各设置页共用的版式。label、hint、note 等文案由页面直接给出；
//  来自用户或模型的内容由调用方先转义。
// ---------------------------------------------------------------------------

function renderNotes(note) {
    return [note].flat().filter(Boolean).map(text => `<p class="mt-note">${text}</p>`).join('');
}

/** 分组：标题和操作在卡片上方，补充说明在卡片下方。 */
export function renderGroup({ title = '', actions = '', note = '', className = '' }, content) {
    return `<section class="mt-group ${className}">
        ${title && `<header class="mt-group-header"><h3>${title}</h3>${actions && `<div class="mt-actions">${actions}</div>`}</header>`}
        <div class="mt-card">${content}</div>
        ${renderNotes(note)}
    </section>`;
}

/** 整块文本：编辑区本身就是卡片。 */
export function renderEditorGroup({ id, title, value, rows = 6, note = '' }) {
    return `<section class="mt-group">
        <header class="mt-group-header"><h3><label for="${id}">${title}</label></h3></header>
        <textarea id="${id}" class="mt-editor" rows="${rows}" spellcheck="false">${escapeHtml(value)}</textarea>
        ${renderNotes(note)}
    </section>`;
}

/** 一行设置：左侧名称和说明，右侧控件；kind 决定控件宽度和手机上的排布。 */
export function renderField({ id = '', rowId = '', label, hint = '', kind = 'text', hidden = false }, control) {
    const tag = id ? 'label' : 'span';
    return `<div class="mt-field mt-field-${kind}" ${rowId && `id="${rowId}"`} ${hidden ? 'hidden' : ''}>
        <${tag} class="mt-field-label" ${id && `for="${id}"`}>${label}${hint && `<small>${hint}</small>`}</${tag}>
        <div class="mt-control">${control}</div>
    </div>`;
}

export function renderInput({ id, type = 'text', value, className = '', attrs = '' }) {
    return `<input type="${type}" id="${id}" class="mt-input ${className}" value="${escapeHtml(value)}" autocomplete="off" spellcheck="false" ${attrs}>`;
}

export function renderNumberField({ id, rowId, label, hint, hidden, unit = '', value, min, max, step = 1, className, attrs = '' }) {
    const limits = Object.entries({ min, max, step }).filter(([, limit]) => limit !== undefined)
        .map(([name, limit]) => `${name}="${limit}"`).join(' ');
    return renderField({ id, rowId, label, hint, hidden, kind: 'number' },
        renderInput({ id, type: 'number', value: String(value), className, attrs: `${limits} ${attrs}` })
        + (unit && `<span class="mt-unit">${unit}</span>`));
}

export function renderAreaField({ id, label, value, rows = 3 }) {
    return renderField({ id, label, kind: 'area' },
        `<textarea id="${id}" class="mt-input" rows="${rows}" spellcheck="false">${escapeHtml(value)}</textarea>`);
}

/** 两个短字段并排，手机上改为上下排列。 */
export function renderPair(...fields) {
    return `<div class="mt-pair">${fields.join('')}</div>`;
}

export function renderOptions(options, selected) {
    return options.map(option => {
        const { value, label = value, disabled = false } = typeof option === 'string' ? { value: option } : option;
        return `<option value="${escapeHtml(value)}" ${String(value) === String(selected) ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
}

export function renderSelectField({ id, rowId, label, hint, hidden, value, options, disabled = false, className = '' }, after = '') {
    return renderField({ id, rowId, label, hint, hidden, kind: 'select' },
        `<select id="${id}" class="${className}" ${disabled ? 'disabled' : ''}>${renderOptions(options, value)}</select>${after}`);
}

/** 开关：整行可点。 */
export function renderToggle({ id, label, hint = '', checked, disabled = false, className = '' }) {
    return `<label class="mt-field mt-field-toggle">
        <span class="mt-field-label">${label}${hint && `<small>${hint}</small>`}</span>
        <input type="checkbox" id="${id}" class="${className}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
    </label>`;
}

/** kind：primary 为页面的主要操作，danger 为删除类操作。 */
export function renderButton({ id = '', label, kind = '', className = '', attrs = '' }) {
    return `<button type="button" class="mt-button ${kind && `mt-button-${kind}`} ${className}" ${id && `id="${id}"`} ${attrs}>${label}</button>`;
}

export function renderIconButton({ icon, label, className = '', attrs = '' }) {
    return `<button type="button" class="mt-icon-button ${className}" title="${label}" aria-label="${label}" ${attrs}>${settingsIcon(icon)}</button>`;
}

/** 进入下一级页面的行；on 为真假值时在说明前显示状态点。 */
export function renderSettingsLink({ page, icon, label, detail = '', on }) {
    return `<button type="button" class="mt-link" data-mt-settings-page="${page}">
        <span class="mt-link-icon">${settingsIcon(icon)}</span><span class="mt-link-label">${label}</span>
        ${detail && `<span class="mt-link-detail" ${on === undefined ? '' : `data-on="${on}"`}>${escapeHtml(detail)}</span>`}${settingsIcon('chevron')}
    </button>`;
}

/** 底部操作条：页面滚动时一直可见。 */
export function renderActionBar(buttons, note = '') {
    return `<footer class="mt-action-bar">${renderNotes(note)}<div class="mt-actions">${buttons}</div></footer>`;
}

export function renderEmpty(text) {
    return `<p class="mt-empty">${text}</p>`;
}
