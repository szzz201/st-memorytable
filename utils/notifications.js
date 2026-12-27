/**
 * 插件自己的通知，聊天页、设置窗口和弹窗共用，始终显示在最上层。
 *
 * @module utils/notifications
 */

// 图形取自 Lucide（ISC 许可）。
const TYPES = {
    success: { label: '成功', role: 'status', duration: 4000, icon: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>' },
    info: { label: '提示', role: 'status', duration: 4000, icon: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>' },
    warning: { label: '警告', role: 'alert', duration: 7000, icon: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3ZM12 9v4M12 17h.01"/>' },
    error: { label: '错误', role: 'alert', duration: 12000, icon: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>' },
};
const READING_MS_PER_CHARACTER = 120;
const MAX_DURATION_MS = 60000;
const HOVER_RECHECK_MS = 1500;

/** 正在显示的通知及其关闭计时。 */
const timers = new Map();
/** 只在有通知时存在。 */
let layer = null;
let stopTracking = null;

/**
 * 显示一条通知，内容按纯文本处理，换行保留。相同的通知不重复堆叠。
 *
 * @param {'success' | 'info' | 'warning' | 'error'} type
 * @param {string} message
 * @param {string} [title]
 */
export function notify(type, message, title = '') {
    if (!layer) openLayer();
    const item = createItem(TYPES[type], message, title);
    item.dataset.type = type;
    const repeated = [...timers.keys()].find(shown => shown.dataset.type === type && shown.textContent === item.textContent);
    if (repeated) {
        stopTimer(repeated);
        repeated.remove();
    }
    layer.prepend(item);
    placeLayer();
    if (!prefersReducedMotion()) {
        item.animate([{ opacity: 0, translate: '0 -10px' }, { opacity: 1, translate: '0 0' }], { duration: 200, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
    startTimer(item, getDuration(item));
}

function createItem({ label, role, icon }, message, title) {
    const item = document.createElement('div');
    item.className = 'mt-notice';
    item.setAttribute('role', role);
    item.innerHTML = `${renderIcon(icon, `role="img" aria-label="${label}"`)}<div><strong></strong><p></p></div>
        <button type="button" title="关闭" aria-label="关闭">${renderIcon('<path d="M18 6 6 18M6 6l12 12"/>', 'aria-hidden="true"')}</button>`;
    item.querySelector('strong').textContent = title;
    item.querySelector('p').textContent = message;
    return item;
}

function renderIcon(shape, attrs) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${attrs}>${shape}</svg>`;
}

/** 内容越长停留越久，保证来得及读完。 */
function getDuration(item) {
    const reading = item.querySelector('p').textContent.length * READING_MS_PER_CHARACTER;
    return Math.max(TYPES[item.dataset.type].duration, Math.min(MAX_DURATION_MS, reading));
}

function startTimer(item, delay) {
    clearTimeout(timers.get(item));
    timers.set(item, setTimeout(() => {
        // 正在用鼠标或键盘停留的通知先不收起。
        if (item.matches(':hover, :focus-within')) startTimer(item, HOVER_RECHECK_MS);
        else dismiss(item);
    }, delay));
}

function stopTimer(item) {
    clearTimeout(timers.get(item));
    return timers.delete(item);
}

function dismiss(item) {
    if (!stopTimer(item)) return;
    const remove = () => {
        item.remove();
        if (!layer.childElementCount) closeLayer();
    };
    if (prefersReducedMotion()) remove();
    else item.animate({ opacity: 0 }, { duration: 140, easing: 'ease-in', fill: 'forwards' }).onfinish = remove;
}

function openLayer() {
    layer = document.createElement('div');
    layer.id = 'memorytable_notices';
    layer.lang = 'zh-CN';
    layer.popover = 'manual';
    const dialogs = new MutationObserver(placeLayer);
    dialogs.observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });
    const listeners = new AbortController();
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click']) {
        window.addEventListener(type, handlePointer, { capture: true, signal: listeners.signal });
    }
    stopTracking = () => {
        dialogs.disconnect();
        listeners.abort();
    };
}

function closeLayer() {
    stopTracking();
    layer.remove();
    layer = null;
}

/**
 * 模态窗口之外的内容会显示却点不动，所以通知要放进最上面的模态窗口里，
 * 再作为 popover 进入顶层，不受窗口的裁切和动画影响。
 */
function placeLayer() {
    const owner = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
    if (layer.parentElement !== owner) owner.append(layer);
    if (!layer.matches(':popover-open')) layer.showPopover();
}

/** 在 window 捕获阶段处理并截住，页面其他“点外面就关闭”的监听不会收到通知上的点击。 */
function handlePointer(event) {
    if (!event.composedPath().includes(layer)) return;
    event.stopPropagation();
    // 保留正在编辑的输入框的焦点。
    if (event.type === 'mousedown') event.preventDefault();
    const item = event.target.closest('.mt-notice');
    if (event.type === 'click') dismiss(item);
    else if (timers.has(item)) startTimer(item, getDuration(item));
}

function prefersReducedMotion() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
}
