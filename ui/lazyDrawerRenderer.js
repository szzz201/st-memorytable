/**
 * Drawer 视图模块的按需加载与 dirty 状态协调器。
 *
 * shell 可以先完成初始化；只有用户首次打开抽屉或切换视图时才加载完整
 * tableRenderer 依赖图。所有并发触发共享同一个 memoized import promise。
 *
 * @module ui/lazyDrawerRenderer
 */

import { createMemoizedModuleLoader } from '../utils/optionalModuleLoader.js';

const VIEW_RENDERERS = Object.freeze({
    data: 'renderDataView',
    template: 'renderTemplateView',
    settings: 'renderSettingsView',
    debug: 'renderDebugView',
});

export function createLazyDrawerRenderer(importRenderer) {
    const loader = createMemoizedModuleLoader(importRenderer);
    let eventsBound = false;
    let dataViewDirty = true;

    async function ensureRenderer() {
        const renderer = await loader.load();
        if (!eventsBound) {
            renderer.bindEvents?.();
            eventsBound = true;
        }
        return renderer;
    }

    return Object.freeze({
        async open({ dataViewActive = false, isDataViewActive = null } = {}) {
            const renderer = await ensureRenderer();
            const active = typeof isDataViewActive === 'function'
                ? isDataViewActive()
                : dataViewActive;
            if (active && dataViewDirty) {
                dataViewDirty = false;
                try {
                    const rendered = await renderer.renderDataView?.();
                    if (rendered === false) dataViewDirty = true;
                } catch (error) {
                    dataViewDirty = true;
                    throw error;
                }
            }
            return renderer;
        },

        async renderView(view, options) {
            const renderName = VIEW_RENDERERS[String(view ?? '')];
            if (!renderName) return false;
            const renderer = await ensureRenderer();
            if (view === 'data') dataViewDirty = false;
            try {
                const rendered = await renderer[renderName]?.(options);
                if (view === 'data' && rendered === false) dataViewDirty = true;
                return rendered !== false;
            } catch (error) {
                if (view === 'data') dataViewDirty = true;
                throw error;
            }
        },

        refreshDataView({ dataViewActive = false } = {}) {
            const renderer = loader.peek();
            if (!renderer || !dataViewActive) {
                dataViewDirty = true;
                return false;
            }
            const refresh = typeof renderer.refreshDataView === 'function'
                ? renderer.refreshDataView
                : renderer.renderDataView;
            const refreshed = refresh?.();
            if (refreshed === false) {
                dataViewDirty = true;
                return false;
            }
            dataViewDirty = false;
            return true;
        },

        markDataViewDirty() {
            dataViewDirty = true;
        },

        isLoaded: loader.isLoaded,
        preload: loader.preload,
    });
}
