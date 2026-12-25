/**
 * NovelAI 参考图运行时缓存。
 *
 * 这个缓存只持有当前浏览器运行期内的 asset / 预处理结果 / prepared reference
 * payload。持久化仍由 novelAiAssetStore 负责；这里负责让同一批图片构建过程
 * 不反复 fetch 同一个大资源，也不重复跑 canvas 预处理。
 *
 * @module imageGen/novelAiReferenceRuntimeCache
 */

import { modelSupportsCharacterReference } from './novelAiSettings.js';

const DEFAULT_REFERENCE_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_REFERENCE_CACHE_ENTRIES = 128;

/** One byte budget for completed resources; in-flight work has separate ownership. */
export function createNovelAiReferenceRuntimeCache({
    maxBytes = DEFAULT_REFERENCE_CACHE_BYTES,
    maxEntries = DEFAULT_REFERENCE_CACHE_ENTRIES,
} = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0
        || !Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
        throw new RangeError('参考资源缓存容量必须为正整数');
    }
    const completed = new Map();
    const inFlight = new Map();
    let retainedBytes = 0;

    function cacheKey(kind, id) { return `${kind}:${id}`; }

    function discardCompleted(key) {
        const entry = completed.get(key);
        if (!entry) return;
        retainedBytes -= entry.bytes;
        completed.delete(key);
    }

    function storeCompleted(kind, key, version, value) {
        discardCompleted(key);
        const data = kind === 'asset' ? [value.data]
            : kind === 'processed' ? [value]
                : value.refs.map(ref => ref.data);
        // UTF-16 code units provide a fixed accounting rule across browsers.
        // Count the key as well; the entry limit bounds small metadata objects.
        const bytes = 2 * (key.length + data.reduce((sum, text) => sum + text.length, 0));
        if (bytes > maxBytes) return;
        completed.set(key, { kind, version, value, bytes });
        retainedBytes += bytes;
        while (retainedBytes > maxBytes || completed.size > maxEntries) {
            discardCompleted(completed.keys().next().value);
        }
    }

    function read(kind, id, version, load) {
        const key = cacheKey(kind, id);
        const cached = completed.get(key);
        if (cached?.version === version) {
            completed.delete(key);
            completed.set(key, cached);
            return Promise.resolve(cached.value);
        }
        discardCompleted(key);
        const active = inFlight.get(key);
        if (active?.version === version) return active.promise;

        const entry = { kind, version, promise: null };
        entry.promise = Promise.resolve().then(load).then(value => {
            if (inFlight.get(key) === entry) {
                inFlight.delete(key);
                if (value !== null) storeCompleted(kind, key, version, value);
            }
            return value;
        }, error => {
            if (inFlight.get(key) === entry) inFlight.delete(key);
            throw error;
        });
        inFlight.set(key, entry);
        return entry.promise;
    }

    async function getCachedReferenceAsset(assetId, loader) {
        const id = normalizeCacheId(assetId);
        const record = await read('asset', id, null, async () => {
            const loaded = await loader(id);
            return loaded === null ? null : normalizeAssetRecord(loaded, id);
        });
        return cloneRecord(record);
    }

    function remove(kind, id) {
        const key = cacheKey(kind, id);
        discardCompleted(key);
        inFlight.delete(key);
    }

    function rememberReferenceAsset(record) {
        const normalized = normalizeAssetRecord(record, record.id);
        remove('asset', normalized.id);
        remove('processed', normalized.id);
        invalidateReferencePayloadRefs();
        storeCompleted('asset', cacheKey('asset', normalized.id), null, normalized);
    }

    function invalidateReferenceAsset(assetId) {
        const id = normalizeCacheId(assetId);
        remove('asset', id);
        remove('processed', id);
        invalidateReferencePayloadRefs();
    }

    function getCachedProcessedReferenceImage(asset, processor) {
        const id = normalizeCacheId(asset.id);
        return read('processed', id, normalizeTimestamp(asset.updatedAt), async () => {
            return String(await processor(asset.data));
        });
    }

    async function getCachedReferencePayload(settingsKey, builder) {
        const value = await read('payload', String(settingsKey), null, async () => {
            return clonePreparedReferences(await builder());
        });
        return clonePreparedReferences(value);
    }

    function invalidateReferencePayloadRefs() {
        for (const [key, entry] of completed) {
            if (entry.kind === 'payload') discardCompleted(key);
        }
        for (const [key, entry] of inFlight) {
            if (entry.kind === 'payload') inFlight.delete(key);
        }
    }

    function clearNovelAiReferenceRuntimeCache() {
        completed.clear();
        inFlight.clear();
        retainedBytes = 0;
    }

    function getNovelAiReferenceRuntimeCacheStats() {
        const counts = { asset: 0, processed: 0, payload: 0 };
        for (const entry of completed.values()) counts[entry.kind]++;
        for (const entry of inFlight.values()) counts[entry.kind]++;
        return { assets: counts.asset, processed: counts.processed, payloadRefs: counts.payload };
    }

    return Object.freeze({
        getCachedReferenceAsset, rememberReferenceAsset, invalidateReferenceAsset,
        getCachedProcessedReferenceImage, getCachedReferencePayload,
        invalidateReferencePayloadRefs, clearNovelAiReferenceRuntimeCache,
        getNovelAiReferenceRuntimeCacheStats,
    });
}

export const {
    getCachedReferenceAsset, rememberReferenceAsset, invalidateReferenceAsset,
    getCachedProcessedReferenceImage, getCachedReferencePayload,
    invalidateReferencePayloadRefs, clearNovelAiReferenceRuntimeCache,
    getNovelAiReferenceRuntimeCacheStats,
} = createNovelAiReferenceRuntimeCache();

export function createReferencePayloadSettingsKey(settings, model) {
    const v45CharacterRefsActive = settings?.novelAiCharacterReferenceEnabled === true
        && modelSupportsCharacterReference(model);
    return stableStringify({
        model,
        mode: v45CharacterRefsActive ? 'character' : 'vibe',
        characterReferenceEnabled: settings?.novelAiCharacterReferenceEnabled === true,
        vibeTransferEnabled: settings?.novelAiVibeTransferEnabled === true,
        characterRefs: normalizeReferenceList(settings?.novelAiCharacterReferences, [
            'id',
            'enabled',
            'type',
            'strength',
            'assetId',
            'processedAssetId',
        ]),
        vibeRefs: normalizeReferenceList(settings?.novelAiVibeReferences, [
            'id',
            'enabled',
            'model',
            'informationExtracted',
            'strength',
            'imageAssetId',
            'processedAssetId',
            'encoding',
        ]),
    });
}

function normalizeReferenceList(items, keys) {
    if (!Array.isArray(items)) return [];
    return items.map(item => {
        const normalized = {};
        for (const key of keys) normalized[key] = item?.[key] ?? null;
        return normalized;
    });
}

function normalizeAssetRecord(record, expectedId) {
    return {
        ...record,
        id: normalizeCacheId(record?.id || expectedId),
        data: String(record?.data ?? ''),
        updatedAt: normalizeTimestamp(record?.updatedAt),
    };
}

function normalizeCacheId(value) {
    return String(value || '').trim();
}

function normalizeTimestamp(value) {
    const timestamp = Number(value);
    return Number.isFinite(timestamp) ? timestamp : 0;
}

function cloneRecord(record) {
    return record ? { ...record } : record;
}

function clonePreparedReferences(value) {
    if (!value || typeof value !== 'object') return value;
    return {
        ...value,
        refs: Array.isArray(value.refs)
            ? value.refs.map(ref => ({ ...ref }))
            : [],
    };
}

function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}
