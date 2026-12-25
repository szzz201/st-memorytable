/** Model capabilities shared by settings, the UI and request construction. No image runtime or prompt payloads. */

export { NOVELAI_DEFAULT_MODEL } from './novelAiSettingDefaults.js';

export const NOVELAI_SAMPLERS = deepFreeze([
    { value: 'k_euler', label: 'Euler' },
    { value: 'k_euler_ancestral', label: 'Euler Ancestral' },
    { value: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S Ancestral' },
    { value: 'k_dpmpp_2m', label: 'DPM++ 2M' },
    { value: 'k_dpmpp_sde', label: 'DPM++ SDE' },
    { value: 'ddim', label: 'DDIM' },
]);
const CHARACTER_PROMPT_SAMPLERS = Object.freeze(NOVELAI_SAMPLERS.filter(option => option.value !== 'ddim'));

export const NOVELAI_MODEL_REGISTRY = deepFreeze({
  'nai-diffusion-5-full': {
    label: 'NAI Diffusion V5 Full',
    family: 'v5',
    generation: 'v5',
    promptProfile: 'v4',
    payloadProfile: 'v5',
    paramsVersion: 4,
    cfgDelaySigma: 58,
    fixedNoiseSchedule: 'karras',
    encodingKey: 'v5full',
    supportsVibeTransfer: false,
    supportsCharacterReference: false,
    supportsCoords: true,
    supportsSmea: false,
    supportsDynamicThresholding: false,
    supportsTransparency: true,
    maxCharacters: 22,
    negativePresetNames: [
      'None',
      'Human Focus',
      'Heavy',
      'Light',
      'Furry Focus'
    ],
    maxGuidance: 10
  },
  'nai-diffusion-5-curated': {
    label: 'NAI Diffusion V5 Curated',
    family: 'v5',
    generation: 'v5',
    promptProfile: 'v4',
    payloadProfile: 'v5',
    paramsVersion: 4,
    cfgDelaySigma: 58,
    fixedNoiseSchedule: 'karras',
    encodingKey: 'v5curated',
    supportsVibeTransfer: false,
    supportsCharacterReference: false,
    supportsCoords: true,
    supportsSmea: false,
    supportsDynamicThresholding: false,
    supportsTransparency: true,
    maxCharacters: 22,
    negativePresetNames: [
      'None',
      'Human Focus',
      'Heavy',
      'Light',
      'Furry Focus'
    ],
    maxGuidance: 10
  },
  'nai-diffusion-4-5-full': {
    label: 'NAI Diffusion V4.5 Full',
    family: 'v4',
    generation: 'v4.5',
    promptProfile: 'v4',
    payloadProfile: 'v4.5',
    paramsVersion: 4,
    cfgDelaySigma: 58,
    encodingKey: 'v4-5full',
    supportsVibeTransfer: true,
    supportsCharacterReference: true,
    supportsCoords: true,
    supportsSmea: false,
    supportsDynamicThresholding: false,
    supportsTransparency: false,
    maxCharacters: 6,
    negativePresetNames: [
      'None',
      'Human Focus',
      'Heavy',
      'Light',
      'Furry Focus'
    ]
  },
  'nai-diffusion-4-5-curated': {
    label: 'NAI Diffusion V4.5 Curated',
    family: 'v4',
    generation: 'v4.5',
    promptProfile: 'v4',
    payloadProfile: 'v4.5',
    paramsVersion: 4,
    cfgDelaySigma: 58,
    encodingKey: 'v4-5curated',
    supportsVibeTransfer: true,
    supportsCharacterReference: true,
    supportsCoords: true,
    supportsSmea: false,
    supportsDynamicThresholding: false,
    supportsTransparency: false,
    maxCharacters: 6,
    negativePresetNames: [
      'None',
      'Human Focus',
      'Heavy',
      'Light'
    ]
  },
  'nai-diffusion-4-full': {
    label: 'NAI Diffusion V4 Full',
    family: 'v4',
    generation: 'v4',
    promptProfile: 'v4',
    payloadProfile: 'v4',
    paramsVersion: 4,
    cfgDelaySigma: 19,
    encodingKey: 'v4full',
    supportsVibeTransfer: true,
    supportsCharacterReference: false,
    supportsCoords: true,
    supportsSmea: false,
    supportsDynamicThresholding: false,
    supportsTransparency: false,
    maxCharacters: 6,
    negativePresetNames: [
      'None',
      'Heavy',
      'Light'
    ]
  },
  'nai-diffusion-4-curated-preview': {
    label: 'NAI Diffusion V4 Curated Preview',
    family: 'v4',
    generation: 'v4',
    promptProfile: 'v4',
    payloadProfile: 'v4',
    paramsVersion: 4,
    cfgDelaySigma: 19,
    encodingKey: 'v4curated',
    supportsVibeTransfer: true,
    supportsCharacterReference: false,
    supportsCoords: true,
    supportsSmea: false,
    supportsDynamicThresholding: false,
    supportsTransparency: false,
    maxCharacters: 6,
    negativePresetNames: [
      'None',
      'Heavy',
      'Light'
    ]
  },
  'nai-diffusion-3': {
    label: 'NAI Diffusion V3',
    family: 'v3',
    generation: 'v3',
    promptProfile: 'v3',
    payloadProfile: 'v3',
    paramsVersion: 4,
    cfgDelaySigma: 19,
    encodingKey: 'v3',
    supportsVibeTransfer: true,
    supportsCharacterReference: false,
    supportsCoords: false,
    supportsSmea: true,
    supportsDynamicThresholding: true,
    supportsTransparency: false,
    maxCharacters: 0,
    negativePresetNames: [
      'None',
      'Heavy',
      'Light',
      'Human Focus'
    ]
  }
});

export const NOVELAI_MODELS = Object.freeze(
    Object.entries(NOVELAI_MODEL_REGISTRY).map(([value, definition]) => Object.freeze({
        value,
        label: definition.label,
    })),
);

export const NOVELAI_NEGATIVE_PRESETS = Object.freeze(
    ['Heavy', 'Light', 'Human Focus', 'Furry Focus', 'None']
        .filter(preset => preset === 'None' || Object.values(NOVELAI_MODEL_REGISTRY).some(definition => definition.negativePresetNames.includes(preset))),
);

export const NOVELAI_VIBE_MODELS = Object.freeze(
    NOVELAI_MODELS.filter(({ value }) => {
        const definition = NOVELAI_MODEL_REGISTRY[value];
        return definition.supportsVibeTransfer === true;
    }),
);

export class NovelAiModelRegistryError extends Error {
    constructor(message) {
        super(message);
        this.name = 'NovelAiModelRegistryError';
        this.kind = 'validation';
    }
}

export function getNovelAiModelDefinition(model) {
    const definition = findNovelAiModelDefinition(model);
    if (!definition) {
        throw new NovelAiModelRegistryError(`未知 NovelAI 模型：${String(model ?? '')}`);
    }
    return definition;
}

export function isKnownNovelAiModel(model) {
    return typeof model === 'string' && Object.hasOwn(NOVELAI_MODEL_REGISTRY, model);
}

export function isNovelAiV4Model(model) {
    return findNovelAiModelDefinition(model)?.family === 'v4';
}

export function isNovelAiV45Model(model) {
    return findNovelAiModelDefinition(model)?.generation === 'v4.5';
}

export function isNovelAiV5Model(model) {
    return findNovelAiModelDefinition(model)?.family === 'v5';
}

export function isNovelAiV3Model(model) {
    return findNovelAiModelDefinition(model)?.family === 'v3';
}

export function getModelEncodingKey(model) {
    return getNovelAiModelDefinition(model).encodingKey;
}

export function getNovelAiPayloadProfile(model) {
    return getNovelAiModelDefinition(model).payloadProfile;
}

export function modelSupportsCharacterReference(model) {
    return getNovelAiModelDefinition(model).supportsCharacterReference === true;
}

export function modelSupportsVibeTransfer(model) {
    return getNovelAiModelDefinition(model).supportsVibeTransfer === true;
}

export function modelSupportsSmea(model, sampler) {
    return getNovelAiModelDefinition(model).supportsSmea === true && sampler !== 'ddim';
}

export function modelSupportsDynamicThresholding(model) {
    return getNovelAiModelDefinition(model).supportsDynamicThresholding === true;
}

export function modelSupportsTransparency(model) {
    return getNovelAiModelDefinition(model).supportsTransparency === true;
}

export function getNovelAiModelMaxCharacters(model) {
    return getNovelAiModelDefinition(model).maxCharacters;
}

export function getNovelAiFixedNoiseSchedule(model) {
    return getNovelAiModelDefinition(model).fixedNoiseSchedule || '';
}

export function usesNovelAiV4Prompt(model) {
    return getNovelAiModelDefinition(model).promptProfile === 'v4';
}

export function getNovelAiSamplerOptions(model) {
    const definition = getNovelAiModelDefinition(model);
    return definition.promptProfile === 'v3' ? NOVELAI_SAMPLERS : CHARACTER_PROMPT_SAMPLERS;
}

export function resolveNovelAiVibeModel(model) {
    const definition = getNovelAiModelDefinition(model);
    if (!definition.supportsVibeTransfer) throw new NovelAiModelRegistryError(`${definition.label} 不支持氛围参考`);
    return model;
}

function findNovelAiModelDefinition(model) {
    return isKnownNovelAiModel(model) ? NOVELAI_MODEL_REGISTRY[model] : null;
}

function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.freeze(value);
    for (const item of Object.values(value)) {
        deepFreeze(item);
    }
    return value;
}

export const NOVELAI_NOISE_SCHEDULES = deepFreeze([
    { value: 'karras', label: 'Karras' },
    { value: 'native', label: 'Native' },
    { value: 'exponential', label: 'Exponential' },
    { value: 'polyexponential', label: 'Polyexponential' },
]);


export const NOVELAI_DEFAULT_POSITIONS = deepFreeze([
    { value: 'none', label: '不填默认位置' },
    { value: 'center', label: '中心 c3' },
    { value: 'left', label: '左侧 b3' },
    { value: 'right', label: '右侧 d3' },
]);


export function assertNovelAiModelSettings(settings) {
    const definition = getNovelAiModelDefinition(settings.novelAiModel);
    if (!getNovelAiSamplerOptions(settings.novelAiModel).some(option => option.value === settings.novelAiSampler)) {
        throw new NovelAiModelRegistryError(`${definition.label} 不支持采样器：${settings.novelAiSampler}`);
    }
    if (!definition.negativePresetNames.includes(settings.novelAiNegativePreset)) {
        throw new NovelAiModelRegistryError(`${definition.label} 不支持负面预设：${settings.novelAiNegativePreset}`);
    }
    if (settings.novelAiScale > definition.maxGuidance) {
        throw new NovelAiModelRegistryError(`${definition.label} Prompt Guidance 不能超过 ${definition.maxGuidance}：${settings.novelAiScale}`);
    }
}
