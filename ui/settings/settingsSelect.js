import { settingsIcon } from './settingsUi.js';

/** Themeable select controls; the form field remains the settings value source. */
export function initSettingsSelects(container) {
    const dialog = container.closest('dialog');
    const controls = new WeakMap();
    let sequence = 0;
    let opened = null;

    function sync(control) {
        const { select, trigger, value } = control;
        const label = select.selectedOptions[0].label;
        if (value.textContent !== label) value.textContent = label;
        trigger.disabled = select.disabled;
        trigger.title = label;
        trigger.dataset.empty = String(select.value === '');
        if (opened?.control === control) close();
    }

    function enhance(select) {
        if (controls.has(select)) {
            sync(controls.get(select));
            return;
        }
        const id = select.id || `mt_select_${++sequence}`;
        const label = select.closest('.mt-field').querySelector('label');
        const wrapper = document.createElement('div');
        wrapper.className = 'mt-select';
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.id = `${id}_trigger`;
        trigger.className = 'mt-select-trigger';
        trigger.setAttribute('role', 'combobox');
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.setAttribute('aria-controls', `${id}_listbox`);
        label.id ||= `${id}_label`;
        label.htmlFor = trigger.id;
        trigger.setAttribute('aria-labelledby', label.id);
        trigger.innerHTML = `<span class="mt-select-value"></span>${settingsIcon('updown')}`;
        const control = { select, trigger, value: trigger.firstElementChild, menuId: `${id}_listbox`, labelId: label.id };
        controls.set(select, control);
        select.before(wrapper);
        select.hidden = true;
        wrapper.append(select, trigger);
        select.addEventListener('change', () => sync(control));
        trigger.addEventListener('click', () => {
            if (opened?.control === control) close();
            else open(control);
        });
        trigger.addEventListener('keydown', event => {
            if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                open(control);
                if (event.key === 'Home') activate(opened.enabled[0]);
                if (event.key === 'End') activate(opened.enabled.at(-1));
            } else if (isSearchKey(event)) {
                event.preventDefault();
                open(control);
                search(event.key);
            }
        });
        sync(control);
    }

    function open(control) {
        close();
        const menu = document.createElement('div');
        menu.id = control.menuId;
        menu.className = 'mt-menu mt-select-menu';
        menu.setAttribute('role', 'listbox');
        menu.setAttribute('aria-labelledby', control.labelId);
        const options = Array.from(control.select.options);
        const rows = options.map((option, index) => {
            const row = document.createElement('div');
            row.id = `${menu.id}_${index}`;
            row.className = 'mt-menu-item mt-select-option';
            row.dataset.optionIndex = index;
            row.setAttribute('role', 'option');
            row.setAttribute('aria-selected', String(option.selected));
            row.setAttribute('aria-disabled', String(option.disabled));
            const text = document.createElement('span');
            text.textContent = option.label;
            row.append(text);
            if (option.selected) row.insertAdjacentHTML('beforeend', settingsIcon('check'));
            menu.appendChild(row);
            return row;
        });
        const enabled = options.map((option, index) => option.disabled ? -1 : index).filter(index => index !== -1);
        opened = { control, menu, options, rows, enabled, active: -1, search: '', searchTime: 0 };
        dialog.appendChild(menu);
        const bounds = dialog.getBoundingClientRect();
        const anchor = control.trigger.getBoundingClientRect();
        const below = bounds.bottom - anchor.bottom - 18;
        const above = anchor.top - bounds.top - 18;
        const useBelow = below >= Math.min(menu.scrollHeight, 240) || below >= above;
        menu.style.width = `${Math.min(Math.max(anchor.width, 220), bounds.width - 24)}px`;
        menu.style.maxHeight = `${Math.min(320, useBelow ? below : above)}px`;
        const rect = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(bounds.left + 12, Math.min(anchor.right - rect.width, bounds.right - rect.width - 12))}px`;
        menu.style.top = `${useBelow ? anchor.bottom + 6 : anchor.top - rect.height - 6}px`;
        control.trigger.setAttribute('aria-expanded', 'true');
        control.trigger.focus();
        activate(enabled.includes(control.select.selectedIndex) ? control.select.selectedIndex : enabled[0]);
        menu.addEventListener('pointermove', event => {
            const row = event.target.closest('.mt-select-option');
            if (row && row.getAttribute('aria-disabled') === 'false') activate(Number(row.dataset.optionIndex), false);
        });
        menu.addEventListener('mousedown', event => event.preventDefault());
        menu.addEventListener('click', event => {
            const row = event.target.closest('.mt-select-option');
            if (row && row.getAttribute('aria-disabled') === 'false') commit(Number(row.dataset.optionIndex));
        });
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', keydown, true);
        container.addEventListener('scroll', scroll, true);
        window.addEventListener('resize', close);
    }

    function close() {
        if (!opened) return;
        opened.control.trigger.setAttribute('aria-expanded', 'false');
        opened.control.trigger.removeAttribute('aria-activedescendant');
        opened.menu.remove();
        opened = null;
        document.removeEventListener('pointerdown', outside, true);
        document.removeEventListener('keydown', keydown, true);
        container.removeEventListener('scroll', scroll, true);
        window.removeEventListener('resize', close);
    }

    function activate(index, reveal = true) {
        if (opened.active !== -1) opened.rows[opened.active].removeAttribute('data-active');
        opened.active = index;
        const row = opened.rows[index];
        row.dataset.active = 'true';
        opened.control.trigger.setAttribute('aria-activedescendant', row.id);
        if (reveal) row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    function commit(index) {
        const { select, trigger } = opened.control;
        const changed = select.selectedIndex !== index;
        select.selectedIndex = index;
        sync(opened.control);
        trigger.focus();
        if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function outside(event) {
        if (!opened.menu.contains(event.target) && !opened.control.trigger.contains(event.target)) close();
    }

    function scroll() {
        close();
    }

    function keydown(event) {
        const { enabled, active } = opened;
        if (event.key === 'Tab') {
            close();
            return;
        }
        if (event.key === 'Escape') close();
        else if (event.key === 'Enter' || event.key === ' ') commit(active);
        else if (event.key === 'Home') activate(enabled[0]);
        else if (event.key === 'End') activate(enabled.at(-1));
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const step = event.key === 'ArrowDown' ? 1 : -1;
            activate(enabled[(enabled.indexOf(active) + step + enabled.length) % enabled.length]);
        } else if (isSearchKey(event)) search(event.key);
        else return;
        event.preventDefault();
        event.stopPropagation();
    }

    function isSearchKey(event) {
        return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
    }

    function search(key) {
        const now = performance.now();
        opened.search = (now - opened.searchTime > 700 ? '' : opened.search) + key.toLocaleLowerCase();
        opened.searchTime = now;
        const query = [...opened.search].every(character => character === opened.search[0]) ? opened.search[0] : opened.search;
        const start = opened.enabled.indexOf(opened.active);
        for (let offset = 1; offset <= opened.enabled.length; offset++) {
            const index = opened.enabled[(start + offset) % opened.enabled.length];
            if (opened.options[index].label.toLocaleLowerCase().startsWith(query)) {
                activate(index);
                break;
            }
        }
    }

    const observer = new MutationObserver(records => {
        if (opened && !opened.control.select.isConnected) close();
        const changed = new Set();
        for (const record of records) {
            const select = record.target.closest('select');
            if (select) changed.add(select);
            for (const node of record.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                if (node.matches('select')) changed.add(node);
                node.querySelectorAll('select').forEach(field => changed.add(field));
            }
        }
        changed.forEach(enhance);
    });
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected', 'label'] });
    container.querySelectorAll('select').forEach(enhance);
    dialog.addEventListener('close', close);
}
