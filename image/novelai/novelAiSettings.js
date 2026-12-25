/**
 * MemoryTable 原生 NovelAI 设置常量。
 *
 * 这里集中维护 MemoryTable NovelAI 生成需要暴露给 UI 与请求构建器的默认值。
 * 服务端点固定为 NovelAI 官方接口。
 *
 * @module imageGen/novelAiSettings
 */

export {
    NOVELAI_DEFAULT_MODEL,
    NOVELAI_MODEL_REGISTRY,
    NOVELAI_MODELS,
    NOVELAI_NOISE_SCHEDULES,
    NOVELAI_DEFAULT_POSITIONS,
    NOVELAI_NEGATIVE_PRESETS,
    NOVELAI_POSITIVE_QUALITY_PRESETS,
    NOVELAI_SAMPLERS,
    NOVELAI_VIBE_MODELS,
    NovelAiModelRegistryError,
    getModelEncodingKey,
    getNovelAiFixedNoiseSchedule,
    getNovelAiModelMaxCharacters,
    getNovelAiModelDefinition,
    getNovelAiPayloadProfile,
    getNovelAiSamplerOptions,
    isKnownNovelAiModel,
    isNovelAiV3Model,
    isNovelAiV4Model,
    isNovelAiV45Model,
    isNovelAiV5Model,
    modelSupportsCharacterReference,
    modelSupportsDynamicThresholding,
    modelSupportsSmea,
    modelSupportsTransparency,
    modelSupportsVibeTransfer,
    resolveNovelAiVibeModel,
    resolveNovelAiNegativePresetPrompt,
    resolveNovelAiQualityPrompt,
    usesNovelAiV4Prompt,
} from './novelAiModelRegistry.js';

export {
    NOVELAI_DEFAULT_PROMPT_PRESET,
    NOVELAI_DEFAULT_PROMPT_PRESETS,
    NOVELAI_DEFAULT_SETTINGS,
} from '../model/novelAiSettingDefaults.js';

export const NOVELAI_OFFICIAL_GENERATE_URL = 'https://image.novelai.net/ai/generate-image';
export const NOVELAI_OFFICIAL_ENCODE_VIBE_URL = 'https://image.novelai.net/ai/encode-vibe';
export const NOVELAI_OFFICIAL_SUBSCRIPTION_URL = 'https://image.novelai.net/user/subscription';

export const NOVELAI_SIZE_PRESETS = {
    landscape: { width: 1216, height: 832, label: '横图 1216×832' },
    square: { width: 1024, height: 1024, label: '方图 1024×1024' },
    vertical: { width: 832, height: 1216, label: '竖图 832×1216' },
};

export const NOVELAI_REFERENCE_TYPES = [
    { value: 'character', label: 'Character' },
    { value: 'style', label: 'Style' },
    { value: 'character_style', label: 'Character & Style' },
];
