/**
 * NovelAI 设置的无副作用默认值。
 *
 * 核心设置 schema 只需要字段默认值，不应因此加载模型注册表、图片请求、
 * 缓存或 DOM 运行时。图片模块反向复用这里的常量，保证默认值只有一个来源。
 *
 * @module core/novelAiSettingDefaults
 */

export const NOVELAI_DEFAULT_MODEL = 'nai-diffusion-5-full';

export const NOVELAI_DEFAULT_PROMPT_PRESET = Object.freeze({
    fixedPositivePrompt: '',
    fixedPositivePromptEnd: '',
    fixedNegativePrompt: '',
    positiveQualityPreset: 'auto',
    negativePreset: 'Heavy',
});

export const NOVELAI_DEFAULT_PROMPT_PRESETS = Object.freeze({
    默认: { ...NOVELAI_DEFAULT_PROMPT_PRESET },
});

export const NOVELAI_DEFAULT_SETTINGS = Object.freeze({
    // MemoryTable NovelAI
    novelAiEnabled: true,
    novelAiApiKey: '',
    novelAiSafeRetryCount: 1,
    novelAiRequestTimeoutMs: 180000,
    novelAiModel: NOVELAI_DEFAULT_MODEL,
    novelAiSampler: 'k_euler_ancestral',
    novelAiNoiseSchedule: 'karras',
    novelAiSteps: 23,
    novelAiScale: 7,
    novelAiCfgRescale: 0,
    novelAiSeed: 0,
    novelAiQualityToggle: true,
    novelAiSmea: false,
    novelAiSmeaDyn: false,
    novelAiDynamicThresholding: false,
    novelAiVarietyBoost: false,
    novelAiTransparentBackground: false,
    novelAiStraightAlpha: false,
    novelAiUseCoords: true,
    novelAiDefaultPosition: 'none',
    novelAiPositiveQualityPreset: 'auto',
    novelAiFixedPositivePrompt: '',
    novelAiFixedPositivePromptEnd: '',
    novelAiNegativePreset: 'Heavy',
    novelAiFixedNegativePrompt: '',
    novelAiPromptPresetId: '默认',
    novelAiPromptPresets: {
        默认: { ...NOVELAI_DEFAULT_PROMPT_PRESETS.默认 },
    },

    // Web/Vibe Transfer
    novelAiVibeTransferEnabled: false,
    novelAiNormalizeReferenceStrength: false,
    novelAiVibeReferences: [],

    // Character Reference
    novelAiCharacterReferenceEnabled: false,
    novelAiCharacterReferences: [],
});
