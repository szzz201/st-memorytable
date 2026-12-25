/**
 * MemoryTable NovelAI 参考资源存储。
 *
 * Character Reference 原图/处理图、Vibe 原图/编码会写入当前用户的数据目录；
 * 生成结果缓存仍由 imageCache.js 保持浏览器本地缓存。
 *
 * @module imageGen/novelAiAssetStore
 */

import { getRequestHeaders } from '/script.js';
import { createRequestDeadline, awaitWithSignal } from '../../utils/requestDeadline.js';
import { generateUUID } from '../../utils/helpers.js';
import { stripDataUrlPrefix } from './novelAiClient.js';
import {
    getCachedProcessedReferenceImage,
    getCachedReferenceAsset,
    invalidateReferenceAsset,
    rememberReferenceAsset,
} from './novelAiReferenceRuntimeCache.js';

const ASSET_FILE_PREFIX = 'memorytable-novelai-asset-';
const SAFE_ASSET_ID = /^[a-zA-Z0-9_.-]+$/;

export async function putNovelAiAsset(asset, { timeoutMs = 60000 } = {}) {
    const now = Date.now();
    const id = normalizeAssetId(asset?.id || createId('asset'));
    const record = {
        ...asset,
        id,
        data: String(asset?.data ?? ''),
        kind: String(asset?.kind || 'asset'),
        name: String(asset?.name || ''),
        updatedAt: now,
        createdAt: Number.isFinite(Number(asset?.createdAt)) ? Number(asset.createdAt) : now,
    };

    if (!record.data) {
        throw new Error('参考资源缺少数据');
    }

    await requestAsset('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            name: getAssetFileName(id),
            data: textToBase64(JSON.stringify(record)),
        }),
    }, timeoutMs, async response => {
        if (!response.ok) throw new Error(await readResponseError(response, '参考资源保存失败'));
    });

    rememberReferenceAsset(record);
    return record;
}

export async function getNovelAiAsset(id, { timeoutMs = 60000 } = {}) {
    if (!id) return null;
    const assetId = normalizeAssetId(id);
    return getCachedReferenceAsset(assetId, () => requestAsset(`/user/files/${encodeURIComponent(getAssetFileName(assetId))}`, {
        cache: 'no-store',
    }, timeoutMs, async response => {
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(await readResponseError(response, '参考资源读取失败'));
        const record = await response.json();
        if (!record || record.id !== assetId || typeof record.data !== 'string') {
            throw new Error('参考资源数据无效');
        }
        return record;
    }));
}

export async function deleteNovelAiAsset(id, { timeoutMs = 60000 } = {}) {
    if (!id) return;
    const assetId = normalizeAssetId(id);
    await requestAsset('/api/files/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ path: `user/files/${getAssetFileName(assetId)}` }),
    }, timeoutMs, async response => {
        if (response.status !== 404 && !response.ok) throw new Error(await readResponseError(response, '参考资源删除失败'));
    });
    invalidateReferenceAsset(assetId);
}

async function requestAsset(url, options, timeoutMs, consumeResponse) {
    const { signal, cleanup } = createRequestDeadline({ totalMs: timeoutMs });
    try {
        const response = await awaitWithSignal(fetch(url, { ...options, signal }), signal);
        return await awaitWithSignal(consumeResponse(response), signal);
    } finally {
        cleanup();
    }
}

export async function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = event => resolve(event.target.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

export async function createThumbnail(dataUrl, maxSize = 256) {
    return drawImageToDataUrl(await loadImage(dataUrl), { maxSize, mimeType: 'image/jpeg', quality: 0.82 });
}

export async function processReferenceImage(dataUrlOrBase64) {
    const source = ensureImageDataUrl(dataUrlOrBase64);
    const image = await loadImage(source);
    const ratio = image.width / image.height;
    const targets = [
        { width: 1024, height: 1536, ratio: 1024 / 1536 },
        { width: 1472, height: 1472, ratio: 1 },
        { width: 1536, height: 1024, ratio: 1536 / 1024 },
    ];
    const target = targets.reduce((best, item) => Math.abs(item.ratio - ratio) < Math.abs(best.ratio - ratio) ? item : best, targets[0]);
    const dataUrl = drawImageToDataUrl(image, {
        width: target.width,
        height: target.height,
        mimeType: isMobileDevice() ? 'image/jpeg' : 'image/png',
        quality: isMobileDevice() ? 0.3 : undefined,
    });
    return stripDataUrlPrefix(dataUrl);
}

export async function getProcessedReferenceImage(asset) {
    if (!asset?.data) return '';
    if (!asset?.id) return processReferenceImage(asset.data);
    return getCachedProcessedReferenceImage(asset, processReferenceImage);
}

export function createId(prefix = 'id') {
    return `${prefix}_${generateUUID()}`;
}

function ensureImageDataUrl(dataUrlOrBase64, mimeType = 'image/png') {
    if (!dataUrlOrBase64) return '';
    if (String(dataUrlOrBase64).startsWith('data:')) return dataUrlOrBase64;
    return `data:${mimeType};base64,${dataUrlOrBase64}`;
}

function normalizeAssetId(id) {
    const value = String(id || '').trim();
    if (!value || !SAFE_ASSET_ID.test(value)) {
        throw new Error('参考资源 ID 无效');
    }
    return value;
}

function getAssetFileName(id) {
    return `${ASSET_FILE_PREFIX}${normalizeAssetId(id)}.json`;
}

function textToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
        const chunk = bytes.subarray(index, index + chunkSize);
        binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
}

async function readResponseError(response, message) {
    const text = await response.text();
    return `${message}（HTTP ${response.status}）${text ? `：${text}` : ''}`;
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('图片加载失败'));
        image.src = src;
    });
}

function drawImageToDataUrl(image, options) {
    let width = options.width || image.width;
    let height = options.height || image.height;

    if (options.maxSize) {
        const scale = Math.min(1, options.maxSize / Math.max(image.width, image.height));
        width = Math.max(1, Math.round(image.width * scale));
        height = Math.max(1, Math.round(image.height * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL(options.mimeType || 'image/png', options.quality);
}

function isMobileDevice() {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
}
