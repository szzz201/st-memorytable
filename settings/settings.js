/**
 * MemoryTable 设置模块。
 *
 * 这是插件设置的单一 seam：其它模块只依赖这里的 interface，
 * 不再反向导入入口文件 index.js。
 *
 * @module core/settings
 */

import { extension_settings } from '/scripts/extensions.js';
import { saveSettingsDebounced } from '/script.js';
import { deepClone } from '../utils/helpers.js';
import { assertNovelAiModelSettings } from '../image/model/novelAiModelDefinitions.js';
import {
    DEFAULT_SETTINGS,
    createDefaultSettingsFromSchema,
    getDefaultSettingKeys,
    getNonExportableSettingKeys,
    normalizeSettingUpdateValue,
} from './settingsSchema.js';

export { DEFAULT_SETTINGS };

export const EXTENSION_NAME = 'st-memorytable';
export const SETTINGS_KEY = 'memorytable_v2';

const normalizedSettingsObjects = new WeakSet();
let settingsRevision = 0;

function cloneSettingValue(value) {
    return value && typeof value === 'object' ? deepClone(value) : value;
}

function createDefaultSettings() {
    return createDefaultSettingsFromSchema();
}

/**
 * 读取当前设置。已有设置必须符合当前字段契约，不进行补齐或迁移。
 *
 * @returns {Object}
 */
export function getSettings() {
    const fresh = !Object.hasOwn(extension_settings, SETTINGS_KEY);
    const settings = fresh ? createDefaultSettings() : extension_settings[SETTINGS_KEY];

    if (!normalizedSettingsObjects.has(settings)) {
        for (const key of Object.keys(settings)) {
            normalizeSettingUpdateValue(key, settings[key]);
        }

        for (const key of getDefaultSettingKeys()) {
            if (!Object.hasOwn(settings, key)) throw new TypeError(`MemoryTable setting is missing: ${key}`);
        }

        assertNovelAiModelSettings(settings);
        normalizedSettingsObjects.add(settings);
        if (fresh) {
            extension_settings[SETTINGS_KEY] = settings;
            settingsRevision++;
            saveSettingsDebounced();
        }
    }

    return settings;
}

/**
 * 更新插件设置。
 *
 * @param {Object} updates
 */
export function updateSettings(updates) {
    const settings = getSettings();
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        throw new TypeError('MemoryTable settings update must be an object');
    }

    const validated = Object.entries(updates).map(([key, value]) => [
        key, key === 'asyncRequestTemplate' && value === null ? undefined : normalizeSettingUpdateValue(key, value),
    ]);
    assertNovelAiModelSettings({ ...settings, ...Object.fromEntries(validated) });
    let changed = false;
    const changedKeys = [];
    for (const [key, nextValue] of validated) {
        if (Object.is(settings[key], nextValue)) continue;
        if (nextValue === undefined) delete settings[key];
        else settings[key] = nextValue;
        changed = true;
        changedKeys.push(key);
    }

    if (changed) {
        settingsRevision++;
        saveSettingsDebounced();
    }
    return { changed, revision: settingsRevision, changedKeys };
}

export function getSettingsRevision() {
    return settingsRevision;
}

export function replaceSettings(importedSettings) {
    if (!importedSettings || typeof importedSettings !== 'object' || Array.isArray(importedSettings)) {
        throw new TypeError('设置文件必须是 JSON 对象');
    }
    const previous = getSettings();
    const nextSettings = createDefaultSettings();
    const localOnlyKeys = new Set(getNonExportableSettingKeys());
    for (const key of localOnlyKeys) nextSettings[key] = cloneSettingValue(previous[key]);

    for (const key of getDefaultSettingKeys()) {
        if (localOnlyKeys.has(key)) continue;
        if (!Object.hasOwn(importedSettings, key)) throw new TypeError(`设置文件缺少字段：${key}`);
    }
    for (const key of Object.keys(importedSettings)) {
        if (localOnlyKeys.has(key)) continue;
        nextSettings[key] = normalizeSettingUpdateValue(key, importedSettings[key]);
    }

    assertNovelAiModelSettings(nextSettings);

    extension_settings[SETTINGS_KEY] = nextSettings;
    normalizedSettingsObjects.add(nextSettings);
    settingsRevision++;
    saveSettingsDebounced();
    return nextSettings;
}
