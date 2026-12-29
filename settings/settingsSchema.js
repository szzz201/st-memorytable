import { normalizeVoiceCategories } from '../voice/model/characterVoices.js';
import { DEFAULT_TTS_ADAPTER, getTtsAdapterOptions } from '../voice/model/adapterRegistry.js';
import { DEFAULT_QUOTE_PAIRS, normalizeQuotePairs } from '../voice/model/dialogueParser.js';
import { NOVELAI_MODELS, NOVELAI_SAMPLERS, NOVELAI_NOISE_SCHEDULES, NOVELAI_DEFAULT_POSITIONS, NOVELAI_NEGATIVE_PRESETS, assertNovelAiModelSettings } from '../image/model/novelAiModelDefinitions.js';
import { NOVELAI_DEFAULT_SETTINGS, NOVELAI_DEFAULT_PROMPT_PRESET } from '../image/model/novelAiSettingDefaults.js';
import { deepClone } from '../utils/helpers.js';
import { validateAsyncRequestTemplate } from '../asyncDrawing/asyncRequestAssembler.js';

/**
 * MemoryTable 设置字段 schema。
 *
 * 默认值、允许字段、导出脱敏和提示词预设字段
 * 都从这里派生，避免各个模块重复维护同一批字符串 key。
 *
 * @module settings/settingsSchema
 */

// This is the input contract of the request builder and paid transport.
// Preset collections, thumbnails and display controls belong to their editors.
export const NOVELAI_GENERATION_SETTING_KEYS = Object.freeze([
    'novelAiApiKey', 'novelAiRequestTimeoutMs', 'novelAiSafeRetryCount',
    'novelAiModel', 'novelAiSampler', 'novelAiNoiseSchedule',
    'novelAiSteps', 'novelAiScale', 'novelAiCfgRescale', 'novelAiSeed',
    'novelAiQualityToggle', 'novelAiPositiveQualityPreset', 'novelAiNegativePreset',
    'novelAiFixedPositivePrompt', 'novelAiFixedPositivePromptEnd', 'novelAiFixedNegativePrompt',
    'novelAiSmea', 'novelAiSmeaDyn', 'novelAiDynamicThresholding', 'novelAiVarietyBoost',
    'novelAiTransparentBackground', 'novelAiStraightAlpha', 'novelAiUseCoords', 'novelAiDefaultPosition',
    'novelAiVibeTransferEnabled', 'novelAiNormalizeReferenceStrength', 'novelAiCharacterReferenceEnabled',
]);
const INJECTION_ROLE = { default: 'system', type: 'string', choices: ['system', 'user', 'assistant'] };
const INJECTION_DEPTH = { default: 2, type: 'number', integer: true, min: 0, max: 100 };

const BASE_SETTING_DEFINITIONS = {
    enabled: { default: true, type: 'boolean' },
    syncPromptEnabled: { default: true, type: 'boolean' },
    syncPromptRole: INJECTION_ROLE,
    syncPromptDepth: INJECTION_DEPTH,
    syncPrompt: { default: '', type: 'text' },
    tableInjectionEnabled: { default: true, type: 'boolean' },
    tableInjectionRole: INJECTION_ROLE,
    tableInjectionDepth: INJECTION_DEPTH,
    voiceEnabled: { default: true, type: 'boolean' },
    voiceQuotePairs: { default: DEFAULT_QUOTE_PAIRS, type: 'array', read: normalizeQuotePairs },
    voiceCategories: { default: [], type: 'array', read: normalizeVoiceCategories },
    ttsAdapter: { default: DEFAULT_TTS_ADAPTER, type: 'string', choices: getTtsAdapterOptions().map(adapter => adapter.id) },
    ttsBaseUrl: { default: '', type: 'secret', export: false },
    ttsApiKey: { default: '', type: 'secret', export: false },
    ttsModel: { default: '', type: 'string' },
    ttsMaxConcurrency: { default: 2, type: 'number', integer: true, min: 1 },
    speakerRecognitionModel: { default: '', type: 'string' },
    // 只保存用户改过的内容；留空时使用随插件更新的内置提示词。
    speakerRecognitionPrompt: { default: '', type: 'text' },
    // 没有保存过时使用插件内置的字数。
    speakerContextCharacters: { type: 'number', integer: true, min: 50, max: 5000 },

    asyncProcessingEnabled: {
        default: false,
        type: 'boolean',

    },
    generalBaseUrl: {
        default: '',
        type: 'secret',
        export: false,

    },
    generalApiKey: {
        default: '',
        type: 'secret',
        export: false,

    },
    asyncProcessingModel: {
        default: '',
        type: 'string',

    },
    asyncProcessingHanThreshold: {
        integer: true,
        default: 1500,
        type: 'number',
        min: 1,

    },
    asyncProcessingRetryCount: {
        integer: true,
        default: 2,
        type: 'number',
        min: 0,
        max: 5,

    },
    asyncProcessingTimeoutMs: {
        integer: true,
        default: 60000,
        type: 'number',
        min: 1000,
        max: 600000,

    },
    asyncProcessingSystemPrompt: {
        default: '',
        type: 'text',

    },
    // No request template is installed until the user imports one.
    asyncRequestTemplate: { type: 'object', read: validateAsyncRequestTemplate },
};

const NOVELAI_SETTING_METADATA = {
    novelAiEnabled: { type: 'boolean' },
    novelAiApiKey: {
        type: 'secret',
        export: false,

    },
    novelAiRequestTimeoutMs: {
        integer: true,
        type: 'number', min: 5000, max: 900000,

    },
    novelAiSafeRetryCount: {
        integer: true,
        type: 'number',
        min: 0,
        max: 5,

    },
    novelAiModel: {
        type: 'string',
        choices: NOVELAI_MODELS.map(option => option.value),

    },
    novelAiSampler: {
        type: 'string',
        choices: NOVELAI_SAMPLERS.map(option => option.value),

    },
    novelAiNoiseSchedule: {
        type: 'string',
        choices: NOVELAI_NOISE_SCHEDULES.map(option => option.value),

    },
    novelAiSteps: {
        integer: true,
        type: 'number',
        min: 1,
        max: 50,

    },
    novelAiScale: {
        type: 'number',
        min: 0,

    },
    novelAiCfgRescale: {
        type: 'number',
        min: 0,

    },
    novelAiSeed: {
        integer: true,
        type: 'number',
        min: -1,

    },
    novelAiQualityToggle: {
        type: 'boolean',

    },
    novelAiSmea: {
        type: 'boolean',

    },
    novelAiSmeaDyn: {
        type: 'boolean',

    },
    novelAiDynamicThresholding: {
        type: 'boolean',

    },
    novelAiVarietyBoost: {
        type: 'boolean',

    },
    novelAiTransparentBackground: {
        type: 'boolean',

    },
    novelAiStraightAlpha: {
        type: 'boolean',

    },
    novelAiUseCoords: {
        type: 'boolean',

    },
    novelAiDefaultPosition: {
        type: 'string',
        choices: NOVELAI_DEFAULT_POSITIONS.map(option => option.value),

    },
    novelAiPositiveQualityPreset: {
        type: 'string',
        nonempty: true,

    },
    novelAiFixedPositivePrompt: {
        type: 'text',

    },
    novelAiFixedPositivePromptEnd: {
        type: 'text',

    },
    novelAiNegativePreset: {
        type: 'string',
        choices: NOVELAI_NEGATIVE_PRESETS,

    },
    novelAiFixedNegativePrompt: {
        type: 'text',

    },
    novelAiPromptPresetId: { type: 'string' },
    novelAiPromptPresets: { type: 'object' },
    novelAiVibeTransferEnabled: {
        type: 'boolean',

    },
    novelAiNormalizeReferenceStrength: {
        type: 'boolean',

    },
    novelAiVibeReferences: {
        type: 'array',
    },
    novelAiCharacterReferenceEnabled: {
        type: 'boolean',

    },
    novelAiCharacterReferences: {
        type: 'array',
    },
};

const NOVELAI_SETTING_DEFINITIONS = Object.fromEntries(
    Object.entries(NOVELAI_DEFAULT_SETTINGS).map(([key, defaultValue]) => [
        key,
        {
            default: defaultValue,
            ...(NOVELAI_SETTING_METADATA[key] || {}),
        },
    ]),
);

export const SETTING_DEFINITIONS = deepFreeze({
    ...BASE_SETTING_DEFINITIONS,
    ...NOVELAI_SETTING_DEFINITIONS,
});

const SETTING_DEFINITION_ENTRIES = Object.freeze(
    Object.entries(SETTING_DEFINITIONS).map(entry => Object.freeze(entry)),
);

export const DEFAULT_SETTINGS = deepFreeze(createDefaultSettingsFromDefinitions(SETTING_DEFINITIONS));
const DEFAULT_SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));
export const NOVELAI_PROMPT_PRESET_COMPARE_KEYS = Object.freeze(Object.keys(NOVELAI_DEFAULT_PROMPT_PRESET));
const NON_EXPORTABLE_SETTING_KEYS = Object.freeze(
    SETTING_DEFINITION_ENTRIES
        .filter(([, definition]) => definition.export === false || definition.type === 'secret')
        .map(([key]) => key),
);
export function createDefaultSettingsFromSchema() {
    return cloneSettingValue(DEFAULT_SETTINGS);
}

export function getSettingDefinition(key) {
    return Object.hasOwn(SETTING_DEFINITIONS, key) ? SETTING_DEFINITIONS[key] : null;
}

export function normalizeSettingUpdateValue(key, value) {
    const definition = getSettingDefinition(key);
    if (!definition) {
        throw new TypeError(`Unknown MemoryTable setting: ${key}`);
    }

    switch (definition.type) {
        case 'boolean':
            if (typeof value !== 'boolean') throwSettingTypeError(key, 'boolean');
            return value;
        case 'number': {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throwSettingTypeError(key, 'finite number');
            }
            if (definition.integer && !Number.isInteger(value)) throwSettingTypeError(key, 'integer');
            if (definition.min !== undefined && value < definition.min) {
                throw new RangeError(`${key} must be >= ${definition.min}`);
            }
            if (definition.max !== undefined && value > definition.max) {
                throw new RangeError(`${key} must be <= ${definition.max}`);
            }
            return value;
        }
        case 'array':
            if (!Array.isArray(value)) throwSettingTypeError(key, 'array');
            return definition.read ? definition.read(value) : deepClone(value);
        case 'object':
            if (!isPlainObject(value)) throwSettingTypeError(key, 'plain object');
            if (definition.read) return deepClone(definition.read(value));
            return key === 'novelAiPromptPresets' ? readPromptPresets(value) : deepClone(value);
        case 'secret':
        case 'text':
        case 'string':
        default:
            if (typeof value !== 'string') throwSettingTypeError(key, 'string');
            if (definition.choices && !definition.choices.includes(value)) throw new TypeError(`${key} 不支持选项：${value}`);
            if (definition.nonempty && !value.trim()) throw new TypeError(`${key} 不能为空`);
            return definition.read ? definition.read(value) : value;
    }
}

export function getDefaultSettingKeys() {
    return DEFAULT_SETTING_KEYS.slice();
}

export function getNonExportableSettingKeys() {
    return NON_EXPORTABLE_SETTING_KEYS.slice();
}

export function createPromptPresetFromSettingsValues(settings) {
    return {
        fixedPositivePrompt: String(settings?.novelAiFixedPositivePrompt ?? '').trim(),
        fixedPositivePromptEnd: String(settings?.novelAiFixedPositivePromptEnd ?? '').trim(),
        fixedNegativePrompt: String(settings?.novelAiFixedNegativePrompt ?? '').trim(),
        positiveQualityPreset: String(settings?.novelAiPositiveQualityPreset ?? 'auto').trim() || 'auto',
        negativePreset: String(settings?.novelAiNegativePreset ?? 'Heavy').trim() || 'Heavy',
    };
}

export function promptPresetToSettingsValues(preset) {
    const normalized = normalizePromptPresetShape(preset);
    return {
        novelAiFixedPositivePrompt: normalized.fixedPositivePrompt,
        novelAiFixedPositivePromptEnd: normalized.fixedPositivePromptEnd,
        novelAiFixedNegativePrompt: normalized.fixedNegativePrompt,
        novelAiPositiveQualityPreset: normalized.positiveQualityPreset,
        novelAiNegativePreset: normalized.negativePreset,
    };
}

export function normalizePromptPresetShape(value) {
    if (!isPlainObject(value)) throw new TypeError('提示词预设必须是对象');
    for (const key of Object.keys(value)) {
        if (!NOVELAI_PROMPT_PRESET_COMPARE_KEYS.includes(key)) throw new TypeError(`提示词预设包含未知字段：${key}`);
    }
    return Object.fromEntries(NOVELAI_PROMPT_PRESET_COMPARE_KEYS.map(key => {
        if (typeof value[key] !== 'string') throw new TypeError(`提示词预设缺少字符串字段：${key}`);
        const text = value[key].trim();
        if ((key === 'positiveQualityPreset' || key === 'negativePreset') && !text) {
            throw new TypeError(`提示词预设字段不能为空：${key}`);
        }
        return [key, text];
    }));
}

export function readPromptPresets(value, { requireDefault = true } = {}) {
    if (!isPlainObject(value)) throw new TypeError('提示词预设集合必须是对象');
    const entries = Object.entries(value);
    if (!entries.length) throw new TypeError('提示词预设集合不能为空');
    if (requireDefault && !Object.hasOwn(value, '默认')) throw new TypeError('提示词预设集合缺少“默认”预设');
    return Object.fromEntries(entries.map(([name, preset]) => {
        if (!name.trim() || name !== name.trim()) throw new TypeError('提示词预设名称不能为空或包含首尾空白');
        return [name, normalizePromptPresetShape(preset)];
    }));
}

function createDefaultSettingsFromDefinitions(definitions) {
    const result = {};
    for (const [key, definition] of Object.entries(definitions)) {
        if (!Object.hasOwn(definition, 'default')) continue;
        result[key] = cloneSettingValue(definition.default);
    }
    return result;
}

function cloneSettingValue(value) {
    return value && typeof value === 'object' ? deepClone(value) : value;
}

function isPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function throwSettingTypeError(key, expected) {
    throw new TypeError(`${key} must be a ${expected}`);
}

function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.freeze(value);
    for (const item of Object.values(value)) {
        deepFreeze(item);
    }
    return value;
}

export function assertNovelAiGenerationSettings(settings) {
    for (const key of NOVELAI_GENERATION_SETTING_KEYS) normalizeSettingUpdateValue(key, settings[key]);
    assertNovelAiModelSettings(settings);
}
