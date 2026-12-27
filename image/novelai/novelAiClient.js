/**
 * NovelAI 官方接口 client。
 *
 * @module imageGen/novelAiClient
 */

import {
    NOVELAI_OFFICIAL_ENCODE_VIBE_URL,
    NOVELAI_OFFICIAL_GENERATE_URL,
    NOVELAI_OFFICIAL_SUBSCRIPTION_URL,
} from './novelAiSettings.js';
import { getExtensionAssetUrl } from '../../host/extensionRuntime.js';
import { withPaidRequestDeadline } from '../runtime/paidRequestDeadline.js';
import { createRequestDeadline, awaitWithSignal } from '../../utils/requestDeadline.js';
import { notify } from '../../utils/notifications.js';

let jsZipLoadPromise = null;

export class NovelAiRequestError extends Error {
    constructor(message, { kind = 'unknown', status = 0, statusText = '', body = '', cause } = {}) {
        super(message);
        this.name = 'NovelAiRequestError';
        this.kind = kind;
        this.status = status;
        this.statusText = statusText;
        this.body = body;
        if (cause !== undefined) this.cause = cause;
    }
}

/**
 * 只读查询 NovelAI 订阅与 Opus V5 免费生成额度。
 *
 * 此请求只会在调用方主动触发时执行，不生成图片，也不会消耗额度。
 */
export async function fetchNovelAiSubscriptionUsage({ apiKey, fetchFn = globalThis.fetch, signal: externalSignal, timeoutMs = 30000 } = {}) {
    const { signal, cleanup } = createRequestDeadline({ signal: externalSignal, totalMs: timeoutMs });
    try {
        return await awaitWithSignal(readNovelAiSubscriptionUsage({ apiKey, fetchFn, signal }), signal);
    } finally {
        cleanup();
    }
}

async function readNovelAiSubscriptionUsage({ apiKey, fetchFn, signal }) {
    const normalizedApiKey = String(apiKey || '').trim();
    if (!normalizedApiKey) {
        throw new Error('请先填写 NovelAI API Key');
    }
    if (typeof fetchFn !== 'function') {
        throw new TypeError('NovelAI client requires fetch');
    }

    let response;
    try {
        response = await fetchFn(NOVELAI_OFFICIAL_SUBSCRIPTION_URL, {
            method: 'GET',
            headers: getDirectHeaders('application/json', `Bearer ${normalizedApiKey}`),
            cache: 'no-store',
            signal,
        });
    } catch (error) {
        throw new NovelAiRequestError(`NovelAI 网络连接失败：${error?.message || error}`, {
            kind: 'network',
            cause: error,
        });
    }

    if (!response.ok) {
        throw await createNovelAiResponseError(response, {
            url: NOVELAI_OFFICIAL_SUBSCRIPTION_URL,
        });
    }

    let payload;
    try {
        payload = await response.json();
    } catch (error) {
        throw new NovelAiRequestError('NovelAI 订阅信息响应不是有效 JSON', {
            kind: 'response',
            status: response.status,
            statusText: response.statusText,
            cause: error,
        });
    }

    const usage = payload?.usage;
    if (!usage) {
        throw new NovelAiRequestError('NovelAI 订阅信息中没有 V5 免费额度数据', {
            kind: 'response',
            status: response.status,
            statusText: response.statusText,
        });
    }
    if (
        !Number.isInteger(payload.tier) || payload.tier < 0 || payload.tier > 3
        || typeof payload.active !== 'boolean'
        || !Number.isFinite(usage.percent)
        || typeof usage.isNegative !== 'boolean'
        || !Number.isFinite(usage.timeUntilNextPercent) || usage.timeUntilNextPercent < 0
    ) {
        throw new NovelAiRequestError('NovelAI 订阅额度响应字段不符合契约', {
            kind: 'response', status: response.status, statusText: response.statusText,
        });
    }

    return {
        tier: payload.tier,
        active: payload.active,
        usage: {
            percent: usage.percent,
            isNegative: usage.isNegative,
            timeUntilNextPercent: usage.timeUntilNextPercent,
        },
    };
}

export function formatNovelAiSubscriptionUsage(subscription) {
    const tierName = getNovelAiTierName(subscription.tier);
    const activeLabel = subscription.active ? '有效' : '未激活';
    const usage = subscription.usage;
    const percent = usage.isNegative ? 0 : Math.max(0, usage.percent);
    const status = !subscription.active
        ? '订阅未激活'
        : usage.isNegative
            ? '免费额度已耗尽'
            : '额度可用，尚未耗尽';
    const refill = percent >= 100
        ? '额度已满，当前无需恢复'
        : formatDuration(usage.timeUntilNextPercent);

    return {
        subscription: `${tierName}（${activeLabel}）`,
        percent,
        status,
        refill,
    };
}

function getNovelAiTierName(tier) {
    switch (tier) {
        case 3: return 'Opus';
        case 2: return 'Scroll';
        case 1: return 'Tablet';
        default: return '无有效订阅';
    }
}

function formatDuration(value) {
    let seconds = Math.ceil(value);
    if (seconds === 0) return '当前不恢复';

    const hours = Math.floor(seconds / 3600);
    seconds %= 3600;
    const minutes = Math.floor(seconds / 60);
    seconds %= 60;

    const parts = [];
    if (hours > 0) parts.push(`${hours} 小时`);
    if (minutes > 0) parts.push(`${minutes} 分钟`);
    if (seconds > 0 || parts.length === 0) parts.push(`${seconds} 秒`);
    return parts.join(' ');
}

export async function generateNovelAiImage(options) {
    return withPaidRequestDeadline(signal => generateNovelAiImageWithinDeadline({ ...options, signal }), {
        signal: options?.signal, timeoutMs: options?.timeoutMs,
    });
}

async function generateNovelAiImageWithinDeadline({ apiKey, model, input, parameters, signal, safeRetryCount = 1 }) {
    if (!apiKey || !String(apiKey).trim()) {
        throw new Error('请先填写 NovelAI API Key');
    }
    const requestBody = {
        input,
        model,
        action: 'generate',
        parameters,
        use_new_shared_trial: true,
    };
    const requestId = createRequestId();

    const response = await fetchNovelAiWithSafeRetry(NOVELAI_OFFICIAL_GENERATE_URL, {
        method: 'POST',
        headers: {
            ...getDirectHeaders('', `Bearer ${apiKey.trim()}`),
            'x-correlation-id': requestId,
            'x-initiated-at': new Date().toISOString(),
        },
        body: createImageGenerationFormData(requestBody),
        signal,
    }, {
        safeRetryCount,
        requestBody,
    });

    const buffer = await response.arrayBuffer();
    const imageBlob = await unzipFirstImageAsBlob(buffer);
    if (!imageBlob) throw new Error('NovelAI 响应中没有可用图片');
    return imageBlob;
}

export async function encodeVibeImage(options) {
    return withPaidRequestDeadline(signal => encodeVibeImageWithinDeadline({ ...options, signal }), {
        signal: options?.signal, timeoutMs: options?.timeoutMs,
    });
}

async function encodeVibeImageWithinDeadline({
    apiKey,
    model,
    imageBase64,
    informationExtracted = 1,
    signal,
    safeRetryCount = 1,
}) {
    if (!apiKey || !String(apiKey).trim()) {
        throw new Error('请先填写 NovelAI API Key');
    }
    if (!imageBase64) {
        throw new Error('缺少 Vibe 参考图');
    }

    const requestBody = {
        image: stripDataUrlPrefix(imageBase64),
        information_extracted: Number(informationExtracted),
        model,
    };
    const response = await fetchNovelAiWithSafeRetry(NOVELAI_OFFICIAL_ENCODE_VIBE_URL, {
        method: 'POST',
        headers: getDirectHeaders('application/json', `Bearer ${apiKey.trim()}`),
        body: JSON.stringify(requestBody),
        signal,
    }, {
        safeRetryCount,
        requestBody,
    });

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 100) {
        throw new Error(`Vibe 编码数据异常（${bytes.length} bytes）`);
    }
    return uint8ArrayToBase64(bytes);
}

export async function unzipFirstImageAsBlob(arrayBuffer) {
    const JSZip = await loadJSZip();
    const zip = await JSZip.loadAsync(arrayBuffer);
    const file = Object.values(zip.files).find(file => !file.dir && /\.(?:png|webp)$/i.test(file.name));
    if (!file) throw new Error('NovelAI 响应压缩包中没有 PNG 或 WebP 图片');
    const bytes = await file.async('uint8array');
    return new Blob([bytes], { type: getNovelAiImageMimeType(file.name) });
}

export function stripDataUrlPrefix(dataUrlOrBase64) {
    if (typeof dataUrlOrBase64 !== 'string') return '';
    const commaIndex = dataUrlOrBase64.indexOf(',');
    return commaIndex >= 0 ? dataUrlOrBase64.slice(commaIndex + 1) : dataUrlOrBase64;
}

function uint8ArrayToBase64(bytes) {
    let binary = '';
    const chunkSize = 8192;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function getDirectHeaders(contentType, authorization) {
    const headers = {
        Accept: '*/*',
    };
    if (contentType) headers['Content-Type'] = contentType;
    if (authorization) headers.Authorization = authorization;
    return headers;
}

function createImageGenerationFormData(requestBody) {
    const formData = new FormData();
    formData.append('request', new Blob([JSON.stringify(requestBody)], { type: 'application/json' }));
    return formData;
}

function createRequestId() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    return Array.from(bytes, value => alphabet[value % alphabet.length]).join('');
}

/**
 * NovelAI 收费 POST 的安全重试判定。
 *
 * 只有服务端明确返回 rate_limit/429，才能确认请求被拒绝且没有开始生成。
 * 网络错误、超时、Abort、5xx 和其它模糊 HTTP 失败都不得自动重发。
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isNovelAiSafeRetryableFailure(error) {
    return error instanceof NovelAiRequestError
        && error.kind === 'rate_limit'
        && error.status === 429;
}

export function normalizeNovelAiSafeRetryCount(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return 1;
    return Math.min(5, Math.trunc(parsed));
}

/**
 * 执行 NovelAI 请求，并仅对 classifier 明确认定安全的拒绝做有限重试。
 * fetch/sleep/onRetry 可注入，以便在无浏览器、无真实网络环境中验证策略。
 */
export async function fetchNovelAiWithSafeRetry(url, options, {
    safeRetryCount = 1,
    requestBody = null,
    fetchFn = globalThis.fetch,
    sleepFn = sleepWithAbort,
    onRetry = showSafeRetryWarning,
} = {}) {
    if (typeof fetchFn !== 'function') {
        throw new TypeError('NovelAI client requires fetch');
    }
    if (typeof sleepFn !== 'function') {
        throw new TypeError('NovelAI client requires sleepFn to be a function');
    }

    const maxRetries = normalizeNovelAiSafeRetryCount(safeRetryCount);
    let retryCount = 0;

    while (true) {
        throwIfAborted(options?.signal);

        let response;
        try {
            response = await awaitWithSignal(fetchFn(url, options), options?.signal);
        } catch (error) {
            if (options?.signal?.aborted || isAbortFailure(error)) throw error;
            throw new NovelAiRequestError(`NovelAI 网络连接失败：${error?.message || error}`, {
                kind: 'network',
                cause: error,
            });
        }

        if (response.ok) return response;

        const retryAfterMs = getRetryAfterMs(response);
        const responseError = await createNovelAiResponseError(response, { url, requestBody });
        if (retryCount >= maxRetries || !isNovelAiSafeRetryableFailure(responseError)) {
            throw responseError;
        }

        retryCount += 1;
        try {
            onRetry?.({
                error: responseError,
                retryCount,
                maxRetries,
                delayMs: retryAfterMs,
            });
        } catch (notificationError) {
            console.warn('[MemoryTable][NovelAI] 安全重试提示显示失败:', notificationError);
        }

        await sleepFn(retryAfterMs, options?.signal);
        throwIfAborted(options?.signal);
    }
}

function getRetryAfterMs(response) {
    const header = response.headers?.get?.('retry-after');
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(15000, seconds * 1000);
    }
    return 3000;
}

async function createNovelAiResponseError(response, { url = '', requestBody = null } = {}) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
        const json = JSON.parse(text);
        message = json.message || json.error || text;
    } catch {
        // keep text
    }

    const detail = message || response.statusText;
    const common = { status: response.status, statusText: response.statusText, body: text };
    logNovelAiHttpFailure({ url, response, body: text, requestBody });

    switch (response.status) {
        case 400:
            return new NovelAiRequestError(`NovelAI 参数验证失败：${detail}`, { ...common, kind: 'validation' });
        case 401:
            return new NovelAiRequestError('NovelAI API Key 错误或无效', { ...common, kind: 'auth' });
        case 402:
            return new NovelAiRequestError('NovelAI 账号需要有效订阅才能访问生图端点', { ...common, kind: 'billing' });
        case 429:
            return new NovelAiRequestError(`NovelAI 请求过于频繁：${detail}`, { ...common, kind: 'rate_limit' });
        default: {
            const kind = response.status >= 500 ? 'server' : 'http';
            const label = response.status >= 500 ? 'NovelAI 网络/API 服务错误' : 'NovelAI HTTP 请求错误';
            return new NovelAiRequestError(`${label}：HTTP ${response.status} ${detail}`, { ...common, kind });
        }
    }
}

function logNovelAiHttpFailure({ url, response, body, requestBody }) {
    console.error('[MemoryTable][NovelAI] HTTP 请求失败:', {
        url,
        status: response.status,
        statusText: response.statusText,
        responseBody: truncateForLog(body),
        requestBody: sanitizeRequestBodyForLog(requestBody),
    });
}

function sanitizeRequestBodyForLog(value) {
    if (Array.isArray(value)) {
        return value.map(item => sanitizeRequestBodyForLog(item));
    }
    if (!value || typeof value !== 'object') {
        return truncateForLog(value);
    }

    const output = {};
    for (const [key, child] of Object.entries(value)) {
        if (key === 'image' || key === 'data' || key.toLowerCase().includes('image')) {
            output[key] = summarizeLargeString(child);
            continue;
        }
        output[key] = sanitizeRequestBodyForLog(child);
    }
    return output;
}

function summarizeLargeString(value) {
    if (typeof value !== 'string') return sanitizeRequestBodyForLog(value);
    if (value.length <= 200) return value;
    return `[string ${value.length} chars, prefix=${JSON.stringify(value.slice(0, 32))}]`;
}

function truncateForLog(value) {
    if (typeof value !== 'string') return value;
    return value.length > 4000 ? `${value.slice(0, 4000)}… [truncated ${value.length} chars]` : value;
}

function loadJSZip() {
    jsZipLoadPromise ??= loadBundledJSZip().catch(error => {
        jsZipLoadPromise = null;
        throw error;
    });
    return jsZipLoadPromise;
}

async function loadBundledJSZip() {
    const { signal, cleanup } = createRequestDeadline({ totalMs: 30000 });
    try {
        const response = await awaitWithSignal(fetch(getExtensionAssetUrl('image/novelai/vendor/jszip.min.js'), { signal }), signal);
        if (!response.ok) throw new Error(`加载 JSZip 失败：HTTP ${response.status}`);
        const source = await awaitWithSignal(response.text(), signal);
        const module = { exports: {} };
        new Function('module', 'exports', source)(module, module.exports);
        return module.exports;
    } finally {
        cleanup();
    }
}

function getNovelAiImageMimeType(fileName) {
    return String(fileName || '').toLowerCase().endsWith('.webp')
        ? 'image/webp'
        : 'image/png';
}

function isAbortFailure(error) {
    return error?.name === 'AbortError' || error?.name === 'TimeoutError';
}

function throwIfAborted(signal) {
    if (!signal?.aborted) return;
    if (signal.reason !== undefined) throw signal.reason;

    const error = new Error('NovelAI 请求已取消');
    error.name = 'AbortError';
    throw error;
}

function sleepWithAbort(ms, signal) {
    if (!signal) return new Promise(resolve => setTimeout(resolve, ms));
    throwIfAborted(signal);

    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener?.('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener?.('abort', onAbort);
            try {
                throwIfAborted(signal);
            } catch (error) {
                reject(error);
            }
        };
        signal.addEventListener?.('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
    });
}

function showSafeRetryWarning({ retryCount, maxRetries, error } = {}) {
    const status = error?.status ? `HTTP ${error.status}` : '明确拒绝';
    const message = `NovelAI 已明确拒绝本次请求（${status}，未开始生成），正在安全重试 ${retryCount}/${maxRetries}…`;
    notify('warning', message, 'MemoryTable NovelAI');
}
