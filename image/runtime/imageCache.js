import { createDatabaseOpener, requestToPromise, transactionToPromise, observeTransaction } from '../../utils/indexedDb.js';
/**
 * MemoryTable NovelAI 持久图片缓存。
 *
 * 持久记录没有自动 LRU/TTL/数量淘汰：只有用户明确执行逐张删除或全部清空
 * 才会减少 IndexedDB 记录。完整图片与 metadata 分离，列表和统计不读取大图。
 *
 * @module imageGen/imageCache
 */

import { acquireImageObjectUrl, releaseImageObjectUrlOwner, isBlob, requireImageBlob } from './imageObjectUrlRegistry.js';
import { awaitWithSignal, createRequestDeadline } from '../../utils/requestDeadline.js';
import { notify } from '../../utils/notifications.js';

const DB_NAME = 'memorytable_novelai_cache';
const DB_VERSION = 2;
const STORE_NAME = 'images';
const METADATA_STORE_NAME = 'imageMetadata';
const UPDATED_AT_INDEX = 'updatedAt';
const CREATED_AT_INDEX = 'createdAt';
const MODEL_INDEX = 'model';
const SIZE_INDEX = 'size';
const DEFAULT_METADATA_LIST_LIMIT = 24;
const MAX_PROMPT_SUMMARY_LENGTH = 120;

const CACHE_INDEX_DEFINITIONS = Object.freeze([
    { name: UPDATED_AT_INDEX, keyPath: 'updatedAt' },
    { name: CREATED_AT_INDEX, keyPath: 'createdAt' },
    { name: MODEL_INDEX, keyPath: 'model' },
    { name: SIZE_INDEX, keyPath: 'size' },
]);

const CACHE_IO_TIMEOUT_MS = 10000;
const cacheServicesByAccount = new Map();

export async function createImageCacheKey(parts) {
    const bytes = new TextEncoder().encode(stableStringify(parts));
    // SillyTavern already supplies SHA-256 independently of secure-context APIs.
    const { sha256 } = await import('/lib.js');
    const digest = sha256.create();
    const chunkSize = 128 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        digest.update(bytes.subarray(offset, offset + chunkSize));
        // Large reference payloads share the UI thread; yield between chunks.
        if (offset + chunkSize < bytes.length) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return `nai_${digest.hex()}`;
}

export async function getCachedImage(id) {
    return (await getDefaultCacheService()).get(id);
}

export async function putCachedImage(record) {
    const service = await getDefaultCacheService();
    const thumbnailData = await createCacheThumbnail(record.imageData);
    return service.put({ ...record, thumbnailData });
}

async function createCacheThumbnail(imageData) {
    const owner = {};
    const imageUrl = acquireImageObjectUrl(imageData, owner);
    try {
        const image = new Image();
        image.src = imageUrl;
        await image.decode();
        const scale = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d');
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/webp', 0.8);
    } finally {
        releaseImageObjectUrlOwner(owner);
    }
}

export async function deleteCachedImage(id) {
    return (await getDefaultCacheService()).delete(id);
}

export async function getNovelAiCachePage(options = {}) {
    return (await getDefaultCacheService()).getPage(options);
}

export async function clearNovelAiCache() {
    return (await getDefaultCacheService()).clear();
}

/**
 * 可注入 adapter 的缓存领域服务。测试和运行时共用完全相同的行为规则；
 * adapter 只负责原子 I/O，服务边界只接受当前 Blob 图片记录。
 */
export function createImageCacheService({
    adapter,
    estimateStorage = estimateOriginStorage,
    onQuotaExceeded = notifyQuotaExceeded,
    onStorageError = notifyStorageError,
    ioTimeoutMs = CACHE_IO_TIMEOUT_MS,
} = {}) {
    if (!adapter) throw new TypeError('image cache adapter 不能为空');
    const run = operation => withCacheDeadline(operation, ioTimeoutMs);

    return Object.freeze({
        async get(id) {
            if (!id) return null;
            const record = stripCachePersistenceStatus(await run(signal => adapter.get(String(id), { signal })));
            if (!record) return null;
            requireImageBlob(record.imageData, `缓存 ${id} 的 imageData`);
            return withCachePersistenceStatus(record, true);
        },

        async put(record) {
            if (!record?.id) throw new Error('NovelAI 缓存记录缺少 id');
            const next = normalizeCacheRecordForStorage(record);
            try {
                await run(signal => adapter.put(next, createCacheMetadata(next), { signal }));
                return withCachePersistenceStatus(next, true);
            } catch (error) {
                if (isQuotaExceededError(error)) onQuotaExceeded?.(error);
                else if (isStorageIoError(error)) onStorageError?.(error);
                else throw error;
                // 已获得的图片仍可显示；未确认落盘时不能更新持久引用。
                return withCachePersistenceStatus(next, false);
            }
        },

        async delete(id) {
            if (!id) return false;
            await run(signal => adapter.delete(String(id), { signal }));
            return true;
        },

        async clear() {
            await run(signal => adapter.clear({ signal }));
        },

        async listMetadata({ limit = DEFAULT_METADATA_LIST_LIMIT, cursor = null } = {}) {
            return run(signal => adapter.listMetadata({
                limit: normalizePositiveInteger(limit, DEFAULT_METADATA_LIST_LIMIT),
                cursor: readMetadataCursor(cursor),
                signal,
            }));
        },

        async getStats() {
            const [cacheStats, originEstimate] = await run(signal => Promise.all([
                adapter.getMetadataStats({ signal }),
                Promise.resolve().then(() => estimateStorage?.()).catch(() => null),
            ]));
            return normalizeCacheStats(cacheStats, originEstimate);
        },

        async getPage({ limit = DEFAULT_METADATA_LIST_LIMIT, cursor = null, stats: knownStats = null } = {}) {
            const pageLimit = normalizePositiveInteger(limit, DEFAULT_METADATA_LIST_LIMIT);
            const boundary = readMetadataCursor(cursor);
            const [candidates, stats] = await Promise.all([
                this.listMetadata({ limit: pageLimit + 1, cursor: boundary }),
                knownStats ? Promise.resolve(knownStats) : this.getStats(),
            ]);
            const entries = candidates.slice(0, pageLimit);
            const last = entries.at(-1);
            return {
                entries,
                cursor: boundary,
                nextCursor: last ? { updatedAt: last.updatedAt, id: last.id } : boundary,
                hasMore: candidates.length > pageLimit,
                stats,
            };
        },
    });
}

export function createCacheMetadata(record) {
    const id = String(record?.id || '');
    const createdAt = normalizeTimestamp(record?.createdAt, 0);
    const updatedAt = normalizeTimestamp(record?.updatedAt, createdAt);
    const prompt = String(record?.prompt || '');
    return {
        id,
        promptSummary: compactCachePrompt(prompt),
        model: String(record?.model || record?.request?.model || ''),
        createdAt,
        updatedAt,
        size: normalizeSize(record?.size, estimateCacheRecordSize(record)),
        thumbnailData: typeof record?.thumbnailData === 'string' ? record.thumbnailData : '',
    };
}

export function normalizeCacheRecordForStorage(record, now = Date.now()) {
    // cachePersisted 是本次 I/O 结果，不是持久数据字段。即使调用方把上一次
    // 返回对象再次传入，也绝不能把这个瞬时状态写进 IndexedDB。
    const source = stripCachePersistenceStatus(record) || {};
    const imageBlob = requireImageBlob(source.imageData, 'NovelAI 缓存 imageData');
    const next = {
        ...source,
        id: String(source.id || ''),
        imageData: imageBlob,
        updatedAt: now,
        createdAt: normalizeTimestamp(source.createdAt, now),
    };
    next.size = estimateCacheRecordSize(next);
    return next;
}

function estimateCacheRecordSize(record) {
    return estimateImageDataSize(record?.imageData) + estimateImageDataSize(record?.thumbnailData);
}

function isQuotaExceededError(error) {
    return Boolean(
        error?.name === 'QuotaExceededError'
        || error?.code === 22
        || error?.code === 1014,
    );
}

async function getDefaultCacheService() {
    const { getCurrentUserHandle } = await import('/scripts/user.js');
    const scope = getCurrentUserHandle();
    if (!cacheServicesByAccount.has(scope)) {
        cacheServicesByAccount.set(scope, createImageCacheService({
            adapter: createIndexedDbCacheAdapter({ scope }),
        }));
    }
    return cacheServicesByAccount.get(scope);
}

export function createIndexedDbCacheAdapter({ scope, indexedDB = globalThis.indexedDB, openTimeoutMs = CACHE_IO_TIMEOUT_MS } = {}) {
    if (typeof scope !== 'string' || !scope.trim()) throw new TypeError('图片缓存需要明确的酒馆用户身份');
    const openCacheDB = createDatabaseOpener({
        indexedDB, name: `${DB_NAME}:${encodeURIComponent(scope)}`, version: DB_VERSION,
        timeoutMs: normalizePositiveInteger(openTimeoutMs, CACHE_IO_TIMEOUT_MS), label: '浏览器缓存',
        upgrade(db, transaction) {
            const imageStore = getOrCreateObjectStore(db, transaction, STORE_NAME, { keyPath: 'id' });
            ensureCacheIndexes(imageStore);
            const metadataStore = getOrCreateObjectStore(db, transaction, METADATA_STORE_NAME, { keyPath: 'id' });
            ensureCacheIndexes(metadataStore);
        },
    });
    return Object.freeze({
        async get(id, { signal } = {}) {
            const db = await awaitWithSignal(openCacheDB(), signal);
            return requestToPromise(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id), signal);
        },

        async put(record, metadata, { signal } = {}) {
            const db = await awaitWithSignal(openCacheDB(), signal);
            const transaction = db.transaction([STORE_NAME, METADATA_STORE_NAME], 'readwrite');
            transaction.objectStore(STORE_NAME).put(record);
            transaction.objectStore(METADATA_STORE_NAME).put(metadata);
            await transactionToPromise(transaction, signal);
        },

        async delete(id, { signal } = {}) {
            const db = await awaitWithSignal(openCacheDB(), signal);
            const transaction = db.transaction([STORE_NAME, METADATA_STORE_NAME], 'readwrite');
            transaction.objectStore(STORE_NAME).delete(id);
            transaction.objectStore(METADATA_STORE_NAME).delete(id);
            await transactionToPromise(transaction, signal);
        },

        async clear({ signal } = {}) {
            const db = await awaitWithSignal(openCacheDB(), signal);
            const transaction = db.transaction([STORE_NAME, METADATA_STORE_NAME], 'readwrite');
            transaction.objectStore(STORE_NAME).clear();
            transaction.objectStore(METADATA_STORE_NAME).clear();
            await transactionToPromise(transaction, signal);
        },

        async listMetadata({ limit, cursor, signal }) {
            const db = await awaitWithSignal(openCacheDB(), signal);
            return collectMetadataPage(db, limit, cursor, signal);
        },

        async getMetadataStats({ signal } = {}) {
            const db = await awaitWithSignal(openCacheDB(), signal);
            return collectMetadataStats(db, signal);
        },
    });
}

function readMetadataCursor(cursor) {
    if (cursor === null) return null;
    if (!cursor || typeof cursor !== 'object' || !Number.isFinite(cursor.updatedAt)
        || typeof cursor.id !== 'string' || !cursor.id) {
        throw new TypeError('图片分页游标必须包含更新时间和图片 ID');
    }
    return { updatedAt: cursor.updatedAt, id: cursor.id };
}

function collectMetadataPage(db, limit, boundary, signal) {
    const transaction = db.transaction(METADATA_STORE_NAME, 'readonly');
    return observeTransaction(transaction, signal, (resolve, reject) => {
        const result = [];
        const range = boundary ? IDBKeyRange.upperBound(boundary.updatedAt) : null;
        const request = transaction
            .objectStore(METADATA_STORE_NAME)
            .index(UPDATED_AT_INDEX)
            .openCursor(range, 'prev');

        request.onsuccess = event => {
            const cursor = event.target.result;
            if (!cursor) {
                resolve(result);
                return;
            }
            if (boundary && cursor.key === boundary.updatedAt && cursor.primaryKey >= boundary.id) {
                if (cursor.primaryKey === boundary.id) cursor.continue();
                else cursor.continuePrimaryKey(boundary.updatedAt, boundary.id);
                return;
            }
            result.push(cursor.value);
            if (result.length === limit) resolve(result);
            else cursor.continue();
        };
        request.onerror = event => reject(event.target.error);
    });
}

function collectMetadataStats(db, signal) {
    const transaction = db.transaction(METADATA_STORE_NAME, 'readonly');
    return observeTransaction(transaction, signal, (resolve, reject) => {
        let totalCount = 0;
        let totalBytes = 0;
        const request = transaction.objectStore(METADATA_STORE_NAME).openCursor();
        request.onsuccess = event => {
            const cursor = event.target.result;
            if (!cursor) {
                resolve({ totalCount, totalBytes });
                return;
            }
            totalCount++;
            totalBytes += normalizeSize(cursor.value?.size, 0);
            cursor.continue();
        };
        request.onerror = event => reject(event.target.error);
    });
}

function normalizeCacheStats(cacheStats, originEstimate) {
    return {
        totalCount: normalizeNonNegativeInteger(cacheStats?.totalCount, 0),
        totalBytes: normalizeSize(cacheStats?.totalBytes, 0),
        originUsage: normalizeNullableSize(originEstimate?.usage),
        originQuota: normalizeNullableSize(originEstimate?.quota),
    };
}

async function estimateOriginStorage() {
    if (typeof navigator === 'undefined' || typeof navigator.storage?.estimate !== 'function') return null;
    return navigator.storage.estimate();
}

function notifyQuotaExceeded() {
    const message = '浏览器存储空间不足，本次图片未保存；已有图片不会被自动删除。请在缓存页手动选择要删除的图片。';
    notify('error', message, 'MemoryTable');
}

function notifyStorageError(error) {
    console.error('[MemoryTable] 图片本地保存失败:', error);
    const message = '图片已生成，但本地保存失败。请在关闭页面前保存图片；已有图片不会被删除。';
    notify('warning', message, 'MemoryTable');
}

function isStorageIoError(error) {
    return ['AbortError', 'UnknownError', 'InvalidStateError', 'NotReadableError', 'SecurityError', 'VersionError', 'TimeoutError'].includes(error?.name);
}

async function withCacheDeadline(run, timeoutMs) {
    const deadline = createRequestDeadline({ totalMs: normalizePositiveInteger(timeoutMs, CACHE_IO_TIMEOUT_MS) });
    try {
        return await awaitWithSignal(run(deadline.signal), deadline.signal);
    } finally {
        deadline.cleanup();
    }
}

function estimateImageDataSize(value) {
    if (isBlob(value)) return value.size;
    if (typeof value !== 'string' || !value) return 0;
    return new TextEncoder().encode(value).byteLength;
}

function normalizePositiveInteger(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeNonNegativeInteger(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function normalizeTimestamp(value, fallback) {
    const timestamp = Number(value);
    return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : fallback;
}

function normalizeSize(value, fallback) {
    const size = Number(value);
    return Number.isFinite(size) && size >= 0 ? size : fallback;
}

function normalizeNullableSize(value) {
    const size = Number(value);
    return Number.isFinite(size) && size >= 0 ? size : null;
}

function compactCachePrompt(text, maxLength = MAX_PROMPT_SUMMARY_LENGTH) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (value.length <= maxLength) return value;
    return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function getOrCreateObjectStore(db, transaction, storeName, options) {
    if (db.objectStoreNames.contains(storeName)) return transaction.objectStore(storeName);
    return db.createObjectStore(storeName, options);
}

function ensureCacheIndexes(store) {
    for (const index of CACHE_INDEX_DEFINITIONS) {
        if (!store.indexNames.contains(index.name)) {
            store.createIndex(index.name, index.keyPath, { unique: false });
        }
    }
}

function stripCachePersistenceStatus(record) {
    if (!record || typeof record !== 'object') return record;
    const { cachePersisted: _cachePersisted, ...storedRecord } = record;
    return storedRecord;
}

function withCachePersistenceStatus(record, cachePersisted) {
    return {
        ...record,
        cachePersisted,
    };
}

function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}
