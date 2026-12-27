/**
 * iOS 弹出键盘时让设置窗口留在原位，只在窗口内部滚动露出输入框。
 *
 * iOS 默认会推动整个页面来露出输入框，键盘就位后页面又弹回，看起来像跳动和闪烁。
 * TauriTavern 自己把网页缩到键盘上方；Safari 是否缩小网页取决于版本，所以窗口按键盘实际遮住的高度避让。
 */

const TEXT_FIELD = ':is(input, textarea):read-write';
/** 输入框高过可见区域时，只保证点按位置上下这段距离可见。 */
const TAP_MARGIN = 32;

export function initSettingsKeyboard(dialog, content) {
    if (!CSS.supports('-webkit-touch-callout', 'none')) return;
    const viewport = window.visualViewport;
    /** 由当前这次点按获得焦点的输入框。 */
    let arrived = null;
    let tapOffset = 0;
    let refocusing = false;

    for (const type of ['focus', 'blur', 'focusin', 'focusout']) {
        window.addEventListener(type, event => {
            if (refocusing) event.stopImmediatePropagation();
        }, true);
    }
    content.addEventListener('pointerdown', () => { arrived = null; }, true);
    content.addEventListener('focusin', event => { arrived = event.target; });
    content.addEventListener('click', event => {
        const field = event.target;
        if (field !== arrived || !field.matches(TEXT_FIELD)) return;
        arrived = null;
        tapOffset = event.clientY - field.getBoundingClientRect().top;
        refocusWithoutScroll(field);
        reveal(field);
    }, true);
    content.addEventListener('focusout', () => requestAnimationFrame(update));
    viewport.addEventListener('resize', update);

    /**
     * 页面只能通过 preventScroll 要求 iOS 不推动页面，而点按产生的焦点不带这个选项。
     * WebKit 在一次点按中只采用最后一次聚焦的选项；同一元素连续聚焦会被忽略，所以中间经过一个临时输入框。
     */
    function refocusWithoutScroll(field) {
        const relay = document.createElement('input');
        relay.className = 'mt-focus-relay';
        relay.setAttribute('aria-hidden', 'true');
        dialog.append(relay);
        refocusing = true;
        relay.focus({ preventScroll: true });
        field.focus({ preventScroll: true });
        refocusing = false;
        relay.remove();
    }

    function update() {
        const field = content.contains(document.activeElement) && document.activeElement.matches(TEXT_FIELD) ? document.activeElement : null;
        const covered = field ? document.documentElement.clientHeight - viewport.height * viewport.scale : 0;
        dialog.style.setProperty('--mt-keyboard', `${Math.max(0, Math.round(covered))}px`);
        if (field) reveal(field);
    }

    function reveal(field) {
        const view = content.getBoundingClientRect();
        const padding = getComputedStyle(content);
        const top = view.top + parseFloat(padding.scrollPaddingTop);
        const bottom = view.bottom - parseFloat(padding.scrollPaddingBottom);
        const rect = field.getBoundingClientRect();
        const target = rect.height <= bottom - top ? rect
            : { top: rect.top + tapOffset - TAP_MARGIN, bottom: rect.top + tapOffset + TAP_MARGIN };
        const distance = target.top < top ? target.top - top : Math.max(0, target.bottom - bottom);
        if (distance) content.scrollBy({ top: distance, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
}
