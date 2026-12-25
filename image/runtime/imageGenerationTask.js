/**
 * 独立 NovelAI GenerationTask 与不可变请求身份。
 *
 * @module imageGen/imageGenerationTask
 */

import { createImageCacheKey } from './imageCache.js';
import { generateUUID } from '../../utils/helpers.js';
import { createImageArtifactRef } from '../model/imageArtifactRef.js';
import { NOVELAI_GENERATION_SETTING_KEYS } from '../../settings/settingsSchema.js';

const ownedFrozenSnapshots = new WeakSet();
const ownedSettingsSnapshots = new WeakSet();
const referenceHashesByRequest = new WeakMap();

const CHARACTER_REFERENCE_KEYS = Object.freeze([
    'id', 'name', 'enabled', 'type', 'strength', 'assetId', 'processedAssetId',
]);
const VIBE_REFERENCE_KEYS = Object.freeze([
    'id', 'name', 'enabled', 'model', 'informationExtracted', 'strength',
    'imageAssetId', 'processedAssetId', 'encoding',
]);

/** Request identity describes image content, independently of transport nonces and logs. */
export async function createNovelAiRequestIdentity(request, { randomSeed = false } = {}) {
    const parameters = { ...request.parameters };
    const referenceHashes = referenceHashesByRequest.get(request);
    if (randomSeed) parameters.seed = 'random';
    for (const field of ['reference_image_multiple', 'reference_image_multiple_cached', 'director_reference_images_cached']) {
        if (!Array.isArray(parameters[field])) continue;
        parameters[field] = await Promise.all(parameters[field].map(async (value, index) => {
            const knownHash = referenceHashes?.[field]?.[index];
            if (field === 'reference_image_multiple') {
                return knownHash ?? createImageCacheKey({ referenceData: value });
            }
            const { cache_secret_key: _transportSecret, data, ...semanticFields } = value;
            return { ...semanticFields, data: knownHash ?? await createImageCacheKey({ referenceData: data }) };
        }));
    }
    return { input: request.input, model: request.model, parameters };
}

export function createNovelAiSettingsSnapshot(settings) {
    if (ownedSettingsSnapshots.has(settings)) return settings;
    const snapshot = cloneAndDeepFreeze({
        ...pickFields(settings, NOVELAI_GENERATION_SETTING_KEYS),
        novelAiCharacterReferences: settings.novelAiCharacterReferences.map(ref => pickFields(ref, CHARACTER_REFERENCE_KEYS)),
        novelAiVibeReferences: settings.novelAiVibeReferences.map(ref => pickFields(ref, VIBE_REFERENCE_KEYS)),
    });
    ownedSettingsSnapshots.add(snapshot);
    return snapshot;
}

/** Transfer the builder's finished request into immutable task ownership. */
export function ownNovelAiRequest(request, referenceHashes) {
    deepFreeze(request);
    ownedFrozenSnapshots.add(request);
    referenceHashesByRequest.set(request, deepFreeze(referenceHashes));
    return request;
}

function pickFields(value, keys) {
    return Object.fromEntries(keys.map(key => [key, value[key]]));
}

export function createUniqueArtifactId(requestKey) {
    const normalizedRequestKey = requireNonEmptyString(requestKey, 'requestKey');
    return `${normalizedRequestKey}_artifact_${generateUUID()}`;
}

export function createImageGenerationTask({
    logicalJobId,
    prompt,
    requestKey,
    artifactId,
    request,
    settingsSnapshot,
    createdAt = Date.now(),
} = {}) {
    const normalizedLogicalJobId = requireNonEmptyString(logicalJobId, 'logicalJobId');
    const normalizedRequestKey = requireNonEmptyString(requestKey, 'requestKey');
    const normalizedArtifactId = requireNonEmptyString(artifactId, 'artifactId');
    const frozenRequest = isOwnedFrozenSnapshot(request) ? request : cloneAndDeepFreeze(request);
    const frozenSettings = isOwnedFrozenSnapshot(settingsSnapshot)
        ? settingsSnapshot
        : cloneAndDeepFreeze(settingsSnapshot || {});
    const abortController = new AbortController();
    const artifactRef = createImageArtifactRef({
        logicalJobId: normalizedLogicalJobId,
        requestKey: normalizedRequestKey,
        artifactId: normalizedArtifactId,
    });

    const task = {
        id: `task:${normalizedArtifactId}`,
        logicalJobId: normalizedLogicalJobId,
        prompt: String(prompt ?? ''),
        requestKey: normalizedRequestKey,
        artifactId: normalizedArtifactId,
        requestSnapshot: frozenRequest,
        settingsSnapshot: frozenSettings,
        artifactRef,
        createdAt: Number(createdAt) || Date.now(),
        signal: abortController.signal,
    };
    Object.defineProperty(task, 'abortController', {
        value: abortController,
        enumerable: false,
        configurable: false,
        writable: false,
    });
    return Object.freeze(task);
}

function cloneAndDeepFreeze(value) {
    const clone = structuredClone(value);
    const frozen = deepFreeze(clone);
    if (frozen && typeof frozen === 'object') ownedFrozenSnapshots.add(frozen);
    return frozen;
}

function isOwnedFrozenSnapshot(value) {
    return Boolean(value && typeof value === 'object' && ownedFrozenSnapshots.has(value));
}

function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
    return value;
}

function requireNonEmptyString(value, field) {
    const normalized = String(value ?? '').trim();
    if (!normalized) throw new TypeError(`ImageGenerationTask requires ${field}`);
    return normalized;
}
