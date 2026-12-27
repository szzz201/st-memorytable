/**
 * MemoryTable data and settings view router.
 *
 * The router is shared by the data drawer and the independent settings window.
 * Each view owns a memoized dynamic-import boundary, so rendering or interacting
 * with one view never evaluates the hidden views.
 *
 * @module ui/tableRenderer
 */

import { createMemoizedModuleLoader } from '../utils/optionalModuleLoader.js';
import { notify } from '../utils/notifications.js';

const VIEW_NAMES = Object.freeze(['data', 'template', 'settings', 'debug']);
const VIEW_CONTAINER_IDS = Object.freeze({
    memorytable_data_view: 'data',
    memorytable_template_view: 'template',
    memorytable_settings_view: 'settings',
    memorytable_debug_view: 'debug',
});

const DEFAULT_FEATURE_IMPORTERS = Object.freeze({
    data: importDataFeature,
    template: () => import('./template/templateViewController.js'),
    settings: importSettingsFeature,
    debug: importDebugFeature,
});

/**
 * Creates an isolated drawer router. Importers are injectable so the lazy-load
 * boundary and event ordering can be tested without evaluating SillyTavern UI
 * modules in Node.
 */
export function createTableRendererRouter({
    featureImporters = DEFAULT_FEATURE_IMPORTERS,
    documentRef = globalThis.document,
    onError = reportViewError,
} = {}) {
    const loaders = Object.fromEntries(VIEW_NAMES.map(view => [
        view,
        createMemoizedModuleLoader(requireFeatureImporter(featureImporters, view)),
    ]));
    let eventsBound = false;

    async function renderView(view, options) {
        const normalizedView = normalizeViewName(view);
        if (!normalizedView) return false;
        const feature = await loaders[normalizedView].load();
        await feature?.render?.(options);
        return true;
    }

    function refreshDataView() {
        const feature = loaders.data.peek();
        if (!feature) return false;

        try {
            const refresh = typeof feature.refresh === 'function' ? feature.refresh : feature.render;
            settleFeatureResult(refresh?.(), {
                onError,
                view: 'data',
                action: 'refresh',
            });
            return true;
        } catch (error) {
            onError?.(error, { view: 'data', action: 'refresh' });
            return false;
        }
    }

    function dispatchEvent(type, event) {
        const view = getViewNameForTarget(event?.target);
        if (!view) return false;

        try {
            const loadedFeature = loaders[view].peek();
            if (loadedFeature) {
                return invokeFeatureHandler(loadedFeature, type, event);
            }

            return loaders[view].load().then(feature => invokeFeatureHandler(feature, type, event));
        } catch (error) {
            onError?.(error, { view, action: type });
            return false;
        }
    }

    function invokeFeatureHandler(feature, type, event) {
        const handler = feature?.[type];
        return typeof handler === 'function' ? handler(event) : false;
    }

    function bindEvents() {
        if (eventsBound) return true;
        const contentAreas = ['memorytable_content_area', 'memorytable_settings_content']
            .map(id => documentRef?.getElementById?.(id)).filter(Boolean);
        if (contentAreas.length === 0) return false;
        eventsBound = true;

        for (const contentArea of contentAreas) {
            for (const [type, action, options] of [
                ['blur', 'blur', true],
                ['click', 'click'],
                ['change', 'change'],
                ['submit', 'submit'],
                ['mousedown', 'dragStart', true],
                ['touchstart', 'dragStart', { capture: true, passive: false }],
            ]) {
                contentArea.addEventListener(type, event => {
                    if (type === 'submit') event.preventDefault();
                    settleFeatureResult(dispatchEvent(action, event), {
                        onError,
                        view: getViewNameForTarget(event.target),
                        action,
                    });
                }, options);
            }
        }
        return true;
    }

    return Object.freeze({
        bindEvents,
        dispatchEvent,
        renderView,
        refreshDataView,
        isViewLoaded: view => {
            const normalizedView = normalizeViewName(view);
            return normalizedView ? loaders[normalizedView].isLoaded() : false;
        },
    });
}

const defaultRouter = createTableRendererRouter();

export function bindEvents() {
    return defaultRouter.bindEvents();
}

export function renderDataView() {
    return defaultRouter.renderView('data');
}

export function renderTemplateView() {
    return defaultRouter.renderView('template');
}

export function renderSettingsView(options) {
    return defaultRouter.renderView('settings', options);
}

export function renderDebugView() {
    return defaultRouter.renderView('debug');
}

export function refreshDataView() {
    return defaultRouter.refreshDataView();
}

async function importDataFeature() {
    const [view, controller] = await Promise.all([
        import('./data/dataView.js'),
        import('./data/dataViewController.js'),
    ]);
    return Object.freeze({
        render: view.renderDataView,
        refresh: view.renderDataView,
        blur: controller.handleDataViewBlur,
        submit: controller.handleDataViewSubmit,
        click: controller.handleDataViewClick,
    });
}

async function importSettingsFeature() {
    const controller = await import('./settings/settingsViewController.js');
    return Object.freeze({
        render: controller.renderSettingsView,
        click: controller.handleSettingsViewClick,
        change: controller.handleSettingsViewChange,
        blur: controller.handleSettingsViewBlur,
        dragStart: controller.handleSettingsDragStart,
    });
}

async function importDebugFeature() {
    const [view, controller] = await Promise.all([
        import('./debug/debugView.js'),
        import('./debug/debugViewController.js'),
    ]);
    return Object.freeze({
        render: view.renderDebugView,
        click: controller.handleDebugControllerClick,
    });
}

function requireFeatureImporter(importers, view) {
    const importer = importers?.[view];
    if (typeof importer !== 'function') {
        throw new TypeError(`Missing MemoryTable drawer importer: ${view}`);
    }
    return importer;
}

function normalizeViewName(view) {
    const normalized = String(view ?? '');
    return VIEW_NAMES.includes(normalized) ? normalized : null;
}

function getViewNameForTarget(target) {
    const element = target?.closest ? target : target?.parentElement;
    const container = element?.closest?.([
        '#memorytable_data_view',
        '#memorytable_template_view',
        '#memorytable_settings_view',
        '#memorytable_debug_view',
    ].join(','));
    return VIEW_CONTAINER_IDS[container?.id] || null;
}

function settleFeatureResult(result, { onError, view, action } = {}) {
    if (!result || typeof result.then !== 'function') return result;
    result.catch(error => onError?.(error, { view, action }));
    return result;
}

function reportViewError(error, context) {
    console.error('[MemoryTable] 抽屉视图操作失败:', context, error);
    notify('error', error.message, 'MemoryTable');
}
