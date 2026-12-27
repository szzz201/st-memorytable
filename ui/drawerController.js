/**
 * MemoryTable 的宿主入口。
 *
 * 顶部导航只展示表格数据；扩展菜单打开独立设置窗口。
 * 两个容器共享按需加载的视图路由与事件委托。
 *
 * @module ui/drawerController
 */

import { renderExtensionTemplateAsync } from '/scripts/extensions.js';
import { doNavbarIconClick } from '/script.js';
import { EXTENSION_NAME } from '../settings/settings.js';
import { createLazyDrawerRenderer } from './lazyDrawerRenderer.js';
import { initSettingsWindow } from './settings/settingsWindowController.js';
import { notify } from '../utils/notifications.js';

const lazyRenderer = createLazyDrawerRenderer(() => import('./viewRouter.js'));

/**
 * 初始化 MemoryTable 抽屉。
 */
export async function initDrawer() {
    const drawerHtml = await renderExtensionTemplateAsync(`third-party/${EXTENSION_NAME}/ui`, 'drawer');
    $('#extensions-settings-button').after(drawerHtml);
    await initSettingsWindow({
        renderView: (view, options) => runRendererAction(() => lazyRenderer.renderView(view, options)),
    });

    const drawerToggle = $('#memorytable_drawer .drawer-toggle');
    const drawerIcon = $('#memorytable_drawer_icon');
    const drawerContent = $('#memorytable_drawer_content');
    let isDrawerTogglePending = false;

    drawerToggle.on('click', async function (e) {
        e.stopPropagation();
        if (isDrawerTogglePending) return;
        isDrawerTogglePending = true;

        try {
            await doNavbarIconClick.call(this);

            if (drawerIcon.hasClass('openIcon') && drawerContent.hasClass('openDrawer')) {
                await runRendererAction(() => lazyRenderer.open({
                    isDataViewActive: () => $('#memorytable_data_view').hasClass('active'),
                }));
            }
        } finally {
            isDrawerTogglePending = false;
        }
    });

}

/**
 * 刷新数据视图。
 */
export function refreshDataView() {
    try {
        return lazyRenderer.refreshDataView({
            dataViewActive: $('#memorytable_drawer_content').hasClass('openDrawer')
                && $('#memorytable_data_view').hasClass('active'),
        });
    } catch (error) {
        reportRendererError(error);
        return false;
    }
}

async function runRendererAction(action) {
    try {
        return await action();
    } catch (error) {
        reportRendererError(error);
        return false;
    }
}

function reportRendererError(error) {
    console.error('[MemoryTable] 界面加载失败:', error);
    notify('error', 'MemoryTable 界面加载失败，请重试', 'MemoryTable');
}
