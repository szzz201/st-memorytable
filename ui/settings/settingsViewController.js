import { updateSettingsWindowNavigation } from './settingsUi.js';
import { SETTINGS_PAGES } from './settingsPages.js';
import { navigateSettingsWindow, setLeaveConfirmation } from './settingsWindowController.js';
import { notify } from '../../utils/notifications.js';

/** Dispatch settings events to the active page and reject obsolete async renders. */
let settingsSubView = 'main';
let syncPromptHeight = null;
let settingsRenderVersion = 0;
let leaveSection = null;
let activePage = null;

const sectionOf = page => SETTINGS_PAGES[page].section || page;

setLeaveConfirmation(nextPage => {
    const leavesSection = !nextPage || sectionOf(nextPage) !== sectionOf(settingsSubView);
    return !activePage?.hasUnsavedChanges?.({ pageId: settingsSubView, leavesSection })
        || confirm('这一页有未保存的修改。要放弃修改并离开吗？');
});

export async function renderSettingsView({ page } = {}) {
    const container = document.getElementById('memorytable_settings_view');
    if (!container) return false;
    if (page && page !== settingsSubView) {
        if (sectionOf(page) !== sectionOf(settingsSubView)) {
            leaveSection?.();
            leaveSection = null;
        }
        settingsSubView = page;
    }
    activePage = null;
    const changedPage = container.dataset.page !== settingsSubView;
    container.dataset.page = settingsSubView;
    updateSettingsWindowNavigation(settingsSubView);
    if (changedPage) container.parentElement.scrollTop = 0;
    const requestedSubView = settingsSubView;
    const renderVersion = ++settingsRenderVersion;
    const load = SETTINGS_PAGES[requestedSubView].load;
    if (!load) return false;
    const module = await load();
    if (!isCurrentSettingsRender(container, requestedSubView, renderVersion)) return false;
    leaveSection ||= module.page.leaveSection;
    activePage = module.page;
    await module.page.render(container, createControllerContext());
    return true;
}

export function handleSettingsViewClick(event) { return dispatchSettingsEvent('click', event); }
export function handleSettingsViewChange(event) { return dispatchSettingsEvent('change', event); }
export function handleSettingsViewBlur(event) { return dispatchSettingsEvent('blur', event); }

async function dispatchSettingsEvent(type, event) {
    const ctx = createControllerContext();
    const version = settingsRenderVersion;
    const load = SETTINGS_PAGES[ctx.pageId].load;
    // 人物表说明和运行日志有自己的视图；此时到达的是上一页输入框失焦的事件。
    if (!load) return false;
    const module = await load();
    // 只看页面是否已换，不看窗口是否开着：按 Esc 时窗口先关，输入框随后才失焦保存。
    if (settingsRenderVersion !== version) return false;
    return module.page[type]?.(event, ctx) ?? false;
}

export function handleSettingsDragStart(event) {
    const resizer = event.target?.closest?.('.mt-drag-resizer');
    if (!resizer) return false;

    event.preventDefault();
    event.stopPropagation();

    const wrapper = resizer.closest('.mt-macro-preview-wrapper');
    if (!wrapper) return true;

    const isTouch = event.type === 'touchstart';
    let isDragging = true;
    const startY = isTouch ? event.touches[0].clientY : event.clientY;
    const startHeight = wrapper.offsetHeight;
    const originalTransition = wrapper.style.transition;
    wrapper.style.transition = 'none';
    document.body.style.cursor = 'ns-resize';

    function onMove(moveEvent) {
        if (!isDragging) return;
        const clientY = moveEvent.touches ? moveEvent.touches[0].clientY : moveEvent.clientY;
        const deltaY = clientY - startY;
        let newHeight = startHeight + deltaY;
        if (newHeight < 60) newHeight = 60;
        if (newHeight > window.innerHeight * 0.8) newHeight = window.innerHeight * 0.8;
        wrapper.style.height = `${newHeight}px`;
    }

    function onEnd() {
        if (!isDragging) return;
        isDragging = false;
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onEnd, true);
        document.removeEventListener('touchmove', onMove, { capture: true });
        document.removeEventListener('touchend', onEnd, { capture: true });
        document.removeEventListener('touchcancel', onEnd, { capture: true });
        document.body.style.cursor = '';
        wrapper.style.transition = originalTransition;
        if (wrapper.classList.contains('mt-sync-prompt-wrapper')) {
            syncPromptHeight = wrapper.style.height;
        }
    }

    if (isTouch) {
        document.addEventListener('touchmove', onMove, { capture: true, passive: false });
        document.addEventListener('touchend', onEnd, { capture: true });
        document.addEventListener('touchcancel', onEnd, { capture: true });
    } else {
        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('mouseup', onEnd, true);
    }

    return true;
}

function createControllerContext() {
    const container = document.getElementById('memorytable_settings_view');
    const subView = settingsSubView;
    const version = settingsRenderVersion;
    return {
        pageId: subView,
        isCurrent: () => isCurrentSettingsRender(container, subView, version),
        navigate: navigateSettingsWindow,
        render: requestSettingsRender,
        syncPromptHeight,
    };
}

function requestSettingsRender() {
    return renderSettingsView().catch(error => {
        console.error('[MemoryTable] 设置视图加载失败:', error);
        notify('error', 'MemoryTable 设置界面加载失败，请重试', 'MemoryTable');
        return false;
    });
}

function isCurrentSettingsRender(container, subView, version) {
    return settingsRenderVersion === version
        && settingsSubView === subView
        && container?.isConnected !== false
        && container.classList.contains('active')
        && document.getElementById('memorytable_settings_dialog').open;
}
