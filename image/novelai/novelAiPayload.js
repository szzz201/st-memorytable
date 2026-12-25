/**
 * NovelAI payload builder for MemoryTable image### blocks.
 *
 * @module imageGen/novelAiPayload
 */

import { getNovelAiAsset, getProcessedReferenceImage } from './novelAiAssetStore.js';
import { getVibeReferenceProblem } from './novelAiReferenceModel.js';
import { stripDataUrlPrefix } from './novelAiClient.js';
import { generateUUID } from '../../utils/helpers.js';
import { ownNovelAiRequest } from '../runtime/imageGenerationTask.js';
import { createImageCacheKey } from '../runtime/imageCache.js';
import {
    getNovelAiFixedNoiseSchedule,
    getNovelAiModelMaxCharacters,
    getNovelAiModelDefinition,
    getNovelAiPayloadProfile,
    isNovelAiV3Model,
    modelSupportsCharacterReference,
    modelSupportsSmea,
    modelSupportsTransparency,
    modelSupportsVibeTransfer,
    resolveNovelAiNegativePresetPrompt,
    resolveNovelAiQualityPrompt,
    usesNovelAiV4Prompt,
} from './novelAiSettings.js';
import { getDefaultCenter, ImagePromptValidationError, parseImagePrompt, resolvePromptDimensions, validateImagePrompt } from './imagePromptParser.js';
import {
    createReferencePayloadSettingsKey,
    getCachedReferencePayload,
} from './novelAiReferenceRuntimeCache.js';
import { assertResolvedImagePromptText } from '../model/imagePromptValidation.js';
import { assertNovelAiGenerationSettings } from '../../settings/settingsSchema.js';

const REFERENCE_PIXEL_COUNT = 1011712;
const DEFAULT_CHARACTER_CENTER = Object.freeze({ x: 0.5, y: 0.5 });
const NEGATIVE_PRESET_HINTS = Object.freeze({
    None: 0,
    Heavy: 2,
    Light: 3,
    'Human Focus': 4,
    'Furry Focus': 5,
});

export async function buildNovelAiRequest(rawPrompt, settings) {
    assertNovelAiGenerationSettings(settings);
    assertResolvedImagePromptText(rawPrompt, { context: 'NovelAI request prompt' });
    const parsedPrompt = parseImagePrompt(rawPrompt);
    validateImagePrompt(parsedPrompt);
    const model = settings.novelAiModel;
    const definition = getNovelAiModelDefinition(model);
    const dimensions = resolvePromptDimensions(parsedPrompt);
    const maxCharacters = getNovelAiModelMaxCharacters(model);
    if (maxCharacters > 0 && parsedPrompt.characters.length > maxCharacters) {
        throw new ImagePromptValidationError(`NovelAI ${definition.label} 最多支持 ${maxCharacters} 个角色提示，当前为 ${parsedPrompt.characters.length} 个`);
    }
    const { characters, useCoords } = resolveCharacterPositions(parsedPrompt.characters, settings, definition);
    const useCharacterCaptions = usesNovelAiV4Prompt(model);

    const basePositive = combineTags([
        settings.novelAiFixedPositivePrompt,
        parsedPrompt.scene,
        settings.novelAiFixedPositivePromptEnd,
        getQualityPrompt(model, settings),
    ]);
    const baseNegative = combineTags([
        resolveNovelAiNegativePresetPrompt(model, settings.novelAiNegativePreset),
        settings.novelAiFixedNegativePrompt,
    ]);

    const seed = getSeed(settings.novelAiSeed);
    const input = useCharacterCaptions ? basePositive : combineTags([basePositive, ...characters.map(character => character.prompt)]);
    const negativePrompt = useCharacterCaptions ? baseNegative : combineTags([baseNegative, ...characters.map(character => character.uc)]);
    let parameters = createCommonParameters({ settings, dimensions, seed, baseNegative: negativePrompt, useCoords, model });

    if (useCharacterCaptions) {
        const v4Prompt = createV4Prompt({ basePositive, characters, useCoords });
        const v4NegativePrompt = createV4NegativePrompt({ baseNegative, characters });
        parameters = {
            ...parameters,
            inpaintImg2ImgStrength: 1,
            characterPrompts: characters.map(character => ({
                enabled: true,
                prompt: character.prompt,
                center: character.center,
                uc: character.uc,
            })),
            v4_prompt: v4Prompt,
            v4_negative_prompt: v4NegativePrompt,
            dynamic_thresholding: false,
            skip_cfg_above_sigma: settings.novelAiVarietyBoost === false ? null : calculateSkipCfgAboveSigma(dimensions.width, dimensions.height, model),
        };
    }

    if (parameters.sampler === 'k_euler_ancestral') {
        parameters.deliberate_euler_ancestral_bug = false;
        parameters.prefer_brownian = true;
    }

    const referenceHashes = await applyReferences(parameters, settings, model);
    parameters = cleanPayloadForModel(parameters, model);
    validatePayload(parameters, model);

    return ownNovelAiRequest({
        input,
        model,
        parameters,
        parsedPrompt,
        dimensions,
    }, referenceHashes);
}

function calculateSkipCfgAboveSigma(width, height, model) {
    const magic = getNovelAiModelDefinition(model).cfgDelaySigma;
    return Math.sqrt((Number(width) * Number(height)) / REFERENCE_PIXEL_COUNT) * magic;
}

function createCommonParameters({ settings, dimensions, seed, baseNegative, useCoords, model }) {
    const definition = getNovelAiModelDefinition(model);
    const sampler = settings.novelAiSampler;
    const supportsSmea = modelSupportsSmea(model, sampler);
    const fixedNoiseSchedule = getNovelAiFixedNoiseSchedule(model);
    const transparentBackground = definition.supportsTransparency === true
        && settings.novelAiTransparentBackground === true;
    return {
        params_version: definition.paramsVersion,
        width: dimensions.width,
        height: dimensions.height,
        scale: settings.novelAiScale,
        sampler,
        steps: settings.novelAiSteps,
        n_samples: 1,
        tag_hint_qt: resolveQualityPresetHint(settings),
        tag_hint_uc_preset: resolveNegativePresetHint(settings.novelAiNegativePreset),
        ...(definition.supportsSmea === true ? {
            sm: supportsSmea && settings.novelAiSmea,
            sm_dyn: supportsSmea && settings.novelAiSmea && settings.novelAiSmeaDyn,
        } : {}),
        dynamic_thresholding: definition.supportsDynamicThresholding === true
            && settings.novelAiDynamicThresholding !== false,
        controlnet_strength: 1,
        legacy: false,
        legacy_uc: false,
        add_original_image: true,
        cfg_rescale: settings.novelAiCfgRescale,
        noise_schedule: fixedNoiseSchedule || settings.novelAiNoiseSchedule,
        skip_cfg_above_sigma: settings.novelAiVarietyBoost === false ? null : calculateSkipCfgAboveSigma(dimensions.width, dimensions.height, model),
        legacy_v3_extend: false,
        image_format: 'png',
        seed,
        negative_prompt: baseNegative,
        reference_image_multiple: [],
        reference_information_extracted_multiple: [],
        reference_strength_multiple: [],
        reference_image_multiple_cached: [],
        normalize_reference_strength_multiple: shouldNormalizeVibeReferenceStrength(settings, model),
        use_coords: useCoords,
        ...(definition.supportsTransparency === true ? {
            straight_alpha: settings.novelAiStraightAlpha === true,
            ...(transparentBackground ? { tag_hint_transparent_background: true } : {}),
        } : {}),
    };
}

function createV4Prompt({ basePositive, characters, useCoords }) {
    return {
        caption: {
            base_caption: basePositive,
            char_captions: characters.map(character => ({
                char_caption: character.prompt,
                centers: [character.center],
            })),
        },
        use_coords: useCoords,
        use_order: true,
    };
}

function createV4NegativePrompt({ baseNegative, characters }) {
    return {
        caption: {
            base_caption: baseNegative,
            char_captions: characters.map(character => ({
                char_caption: character.uc,
                centers: [character.center],
            })),
        },
        legacy_uc: false,
    };
}

function resolveCharacterPositions(source, settings, definition) {
    const defaultCenter = getDefaultCenter(settings);
    let hasPosition = false;
    let missingPosition = 0;
    const characters = source.map((character, index) => {
        const center = hasCenter(character.center) ? character.center : defaultCenter;
        const positioned = hasCenter(center);
        if (positioned) hasPosition = true;
        else if (!missingPosition) missingPosition = index + 1;
        return { ...character, center: positioned ? center : DEFAULT_CHARACTER_CENTER };
    });
    const useCoords = settings.novelAiUseCoords !== false && hasPosition;
    if (useCoords && !definition.supportsCoords) {
        throw new ImagePromptValidationError(`${definition.label} 不支持角色坐标`);
    }
    if (useCoords && missingPosition) {
        throw new ImagePromptValidationError(`Character ${missingPosition} 缺少坐标；请填写坐标或设置默认位置`);
    }
    return { characters, useCoords };
}

async function applyReferences(parameters, settings, model) {
    const prepared = await prepareReferencePayload(settings, model);
    if (prepared.refs.length === 0) return {};

    if (prepared.kind === 'character') {
        applyPreparedCharacterReferences(parameters, prepared.refs);
        return { director_reference_images_cached: prepared.dataHashes };
    }

    if (prepared.kind === 'vibe-v3') {
        applyPreparedV3VibeReferences(parameters, prepared.refs);
        return { reference_image_multiple: prepared.dataHashes };
    }

    if (prepared.kind === 'vibe-cached') {
        applyPreparedCachedVibeReferences(parameters, prepared.refs);
        return { reference_image_multiple_cached: prepared.dataHashes };
    }
    throw new Error(`未知参考图载荷类型：${prepared.kind}`);
}

async function prepareReferencePayload(settings, model) {
    const settingsKey = createReferencePayloadSettingsKey(settings, model);
    return getCachedReferencePayload(settingsKey, async () => {
        const prepared = await buildReferencePayload(settings, model);
        // Hash the exact prepared bytes once per cached reference set. Asset
        // updates invalidate this entry, even when the resource ID is unchanged.
        const dataHashes = await Promise.all(prepared.refs.map(ref => createImageCacheKey({ referenceData: ref.data })));
        return { ...prepared, dataHashes: Object.freeze(dataHashes) };
    });
}

async function buildReferencePayload(settings, model) {
    const charRefsEnabled = settings.novelAiCharacterReferenceEnabled === true;
    const vibeEnabled = settings.novelAiVibeTransferEnabled === true;

    if (charRefsEnabled && modelSupportsCharacterReference(model)) {
        // NovelAI 参考图与氛围转移同时启用时，角色参考图优先。
        return {
            kind: 'character',
            refs: await prepareCharacterReferences(settings),
        };
    }

    if (vibeEnabled && modelSupportsVibeTransfer(model)) {
        return {
            kind: isNovelAiV3Model(model) ? 'vibe-v3' : 'vibe-cached',
            refs: await prepareVibeReferences(settings, model),
        };
    }

    return { kind: 'none', refs: [] };
}

async function prepareCharacterReferences(settings) {
    const refs = (settings.novelAiCharacterReferences || []).filter(ref => ref && ref.enabled !== false);
    if (refs.length === 0) return [];

    const prepared = [];
    for (const ref of refs) {
        const asset = await getNovelAiAsset(ref.processedAssetId || ref.assetId);
        if (!asset?.data) throw new Error(`角色参考图 ${ref.name || ref.id} 的资源缺失`);
        const strength = clamp01(Number(ref.strength ?? 0.6));
        prepared.push({
            type: ref.type,
            data: stripDataUrlPrefix(asset.data),
            strength,
        });
    }
    return prepared;
}

function applyPreparedCharacterReferences(parameters, refs) {
    parameters.director_reference_images_cached = [];
    parameters.director_reference_descriptions = [];
    parameters.director_reference_information_extracted = [];
    parameters.director_reference_strength_values = [];
    parameters.director_reference_secondary_strength_values = [];

    for (const ref of refs) {
        parameters.director_reference_images_cached.push({
            cache_secret_key: generateUUID(),
            data: ref.data,
        });
        parameters.director_reference_descriptions.push({
            caption: {
                base_caption: getDirectorReferenceCaption(ref.type),
                char_captions: [],
            },
            legacy_uc: false,
        });
        parameters.director_reference_information_extracted.push(1);
        parameters.director_reference_strength_values.push(ref.strength);
        parameters.director_reference_secondary_strength_values.push(1 - ref.strength);
    }
}

async function prepareVibeReferences(settings, model) {
    const refs = (settings.novelAiVibeReferences || []).filter(ref => ref && ref.enabled !== false);
    if (refs.length === 0) return [];
    for (const ref of refs) {
        const problem = getVibeReferenceProblem(ref, model);
        if (problem) throw new Error(`氛围参考图 ${ref.name || ref.id}：${problem}`);
    }

    if (isNovelAiV3Model(model)) {
        const prepared = [];
        for (const ref of refs) {
            const asset = await getNovelAiAsset(ref.processedAssetId || ref.imageAssetId);
            if (!asset?.data) throw new Error(`氛围参考图 ${ref.name || ref.id} 的图片资源缺失`);
            const data = ref.processedAssetId
                ? stripDataUrlPrefix(asset.data)
                : await getProcessedReferenceImage(asset);
            prepared.push({
                data,
                informationExtracted: clamp01(Number(ref.informationExtracted ?? 1)),
                strength: clamp01(Number(ref.strength ?? 0.6)),
            });
        }
        return prepared;
    }

    const prepared = [];
    for (const ref of refs) {
        const encodingAsset = await getNovelAiAsset(ref.encoding.assetId);
        if (!encodingAsset?.data) throw new Error(`氛围参考图 ${ref.name || ref.id} 的编码资源缺失`);
        prepared.push({
            data: stripDataUrlPrefix(encodingAsset.data),
            strength: clamp01(Number(ref.strength ?? 0.6)),
        });
    }
    return prepared;
}

function applyPreparedV3VibeReferences(parameters, refs) {
    for (const ref of refs) {
        parameters.reference_image_multiple.push(ref.data);
        parameters.reference_information_extracted_multiple.push(ref.informationExtracted);
        parameters.reference_strength_multiple.push(ref.strength);
    }
}

function applyPreparedCachedVibeReferences(parameters, refs) {
    for (const ref of refs) {
        parameters.reference_image_multiple_cached.push({
            cache_secret_key: generateUUID(),
            data: ref.data,
        });
        parameters.reference_strength_multiple.push(ref.strength);
    }
}

function cleanPayloadForModel(parameters, model) {
    const next = { ...parameters };
    const definition = getNovelAiModelDefinition(model);
    if (getNovelAiPayloadProfile(model) === 'v3') {
        delete next.reference_image_multiple_cached;
        delete next.director_reference_images_cached;
        delete next.director_reference_descriptions;
        delete next.director_reference_information_extracted;
        delete next.director_reference_strength_values;
        delete next.director_reference_secondary_strength_values;
        delete next.v4_prompt;
        delete next.v4_negative_prompt;
        delete next.characterPrompts;
        delete next.normalize_reference_strength_multiple;
    } else {
        delete next.reference_image_multiple;
        delete next.reference_information_extracted_multiple;
    }
    if (definition.supportsVibeTransfer !== true) {
        delete next.reference_image_multiple;
        delete next.reference_information_extracted_multiple;
        delete next.reference_strength_multiple;
        delete next.reference_image_multiple_cached;
        delete next.normalize_reference_strength_multiple;
    }
    if (definition.supportsCharacterReference !== true) {
        delete next.director_reference_images_cached;
        delete next.director_reference_descriptions;
        delete next.director_reference_information_extracted;
        delete next.director_reference_strength_values;
        delete next.director_reference_secondary_strength_values;
    }
    if (definition.supportsSmea !== true) {
        delete next.sm;
        delete next.sm_dyn;
    }
    delete next.autoSmea;
    if (definition.supportsTransparency !== true) {
        delete next.tag_hint_transparent_background;
        delete next.straight_alpha;
    }
    if (definition.fixedNoiseSchedule) {
        next.noise_schedule = definition.fixedNoiseSchedule;
    }
    next.dynamic_thresholding = definition.supportsDynamicThresholding === true
        && next.dynamic_thresholding === true;
    delete next.stream;
    if (!hasAnyReference(next)) {
        delete next.normalize_reference_strength_multiple;
    }
    return next;
}

function hasAnyReference(parameters) {
    return Boolean(
        parameters.reference_image_multiple?.length
        || parameters.reference_image_multiple_cached?.length
        || parameters.director_reference_images_cached?.length,
    );
}

function shouldNormalizeVibeReferenceStrength(settings, model) {
    return settings.novelAiVibeTransferEnabled === true
        && settings.novelAiNormalizeReferenceStrength === true
        && modelSupportsVibeTransfer(model)
        && usesNovelAiV4Prompt(model)
        && !(settings.novelAiCharacterReferenceEnabled === true && modelSupportsCharacterReference(model));
}

function validatePayload(parameters, model) {
    for (const key of ['width', 'height', 'scale', 'sampler', 'steps', 'seed']) {
        if (parameters[key] === undefined || parameters[key] === null || parameters[key] === '') {
            throw new Error(`NovelAI 请求参数缺少必需字段：${key}`);
        }
    }

    const definition = getNovelAiModelDefinition(model);
    if (definition.family === 'v5') {
        const width = Number(parameters.width);
        const height = Number(parameters.height);
        if (!Number.isInteger(width) || !Number.isInteger(height) || width % 64 !== 0 || height % 64 !== 0) {
            throw new Error(`NovelAI V5 图片尺寸必须是 64 的整数倍：${width}×${height}`);
        }
        if (width * height > 2166784) {
            throw new Error(`NovelAI V5 图片像素数不能超过 2166784：${width}×${height}`);
        }
    }

    if (isNovelAiV3Model(model)) {
        const images = parameters.reference_image_multiple?.length || 0;
        const info = parameters.reference_information_extracted_multiple?.length || 0;
        const strength = parameters.reference_strength_multiple?.length || 0;
        if (images > 0 && (images !== info || images !== strength)) {
            throw new Error(`NAI3 Vibe 数组长度不匹配：images=${images}, info=${info}, strength=${strength}`);
        }
    }

    if (modelSupportsVibeTransfer(model) && usesNovelAiV4Prompt(model)) {
        const vibes = parameters.reference_image_multiple_cached?.length || 0;
        const strengths = parameters.reference_strength_multiple?.length || 0;
        if (vibes > 0 && vibes !== strengths) {
            throw new Error(`NAI4+ Vibe 数组长度不匹配：vibes=${vibes}, strength=${strengths}`);
        }
    }

    if (modelSupportsCharacterReference(model)) {
        const images = parameters.director_reference_images_cached?.length || 0;
        if (images > 0) {
            const descriptions = parameters.director_reference_descriptions?.length || 0;
            const info = parameters.director_reference_information_extracted?.length || 0;
            const strength = parameters.director_reference_strength_values?.length || 0;
            const secondary = parameters.director_reference_secondary_strength_values?.length || 0;
            if (images !== descriptions || images !== info || images !== strength || images !== secondary) {
                throw new Error(`Character Reference 数组长度不匹配：images=${images}, descriptions=${descriptions}, info=${info}, strength=${strength}, secondary=${secondary}`);
            }
        }
    }
}

function getQualityPrompt(model, settings) {
    const transparentBackground = modelSupportsTransparency(model)
        && settings.novelAiTransparentBackground === true;
    const qualityPrompt = settings.novelAiQualityToggle === false
        ? ''
        : resolveNovelAiQualityPrompt(model, settings.novelAiPositiveQualityPreset);
    return combineTags([
        transparentBackground ? 'transparent background' : '',
        qualityPrompt,
    ]);
}

function getDirectorReferenceCaption(type) {
    if (type === 'character_style') return 'character&style';
    if (type === 'style') return 'style';
    return 'character';
}

function combineTags(parts) {
    return parts
        .map(part => part.trim())
        .filter(Boolean)
        .join(', ');
}

function getSeed(seedSetting) {
    if (seedSetting === 0 || seedSetting === -1) {
        return Math.floor(Math.random() * 10000000000);
    }
    return seedSetting;
}

function resolveQualityPresetHint(settings) {
    if (settings.novelAiQualityToggle === false) return 0;
    return settings.novelAiPositiveQualityPreset === 'none' ? 0 : 1;
}

function resolveNegativePresetHint(preset) {
    return NEGATIVE_PRESET_HINTS[preset];
}

function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

function hasCenter(center) {
    return !!center && Number.isFinite(center.x) && Number.isFinite(center.y);
}
