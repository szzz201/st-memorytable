/**
 * 异步模型错误请求记录。
 *
 * 只保存本地浏览用的脱敏快照，不包含 API Key / Base URL。
 *
 * @module utils/errorRequestLogger
 */

import { redactSensitiveText } from './redaction.js';

function inputSecrets(input) {
    return Object.entries(input.settings || {}).filter(([key]) => /api.?key|base.?url|secret|password/i.test(key)).map(([, value]) => value);
}

const STORAGE_KEY = 'st-memorytable:error-requests';
const MAX_ENTRIES = 100;
const MAX_TOTAL_SERIALIZED_LENGTH = 600000;
const MAX_STRING_LENGTH = 20000;
const MAX_SERIALIZED_ENTRY_LENGTH = 120000;

export function recordErrorRequest(input = {}) {
    const now = Date.now();
    const entry = compactEntry({
        id: createEntryId(now),
        filename: createFilename(now),
        timestamp: now,
        source: safeText(input.source || 'async-drawing'),
        stage: safeText(input.stage || 'unknown'),
        job: sanitizeJob(input.job),
        request: sanitizeRequest(input),
        response: sanitizeResponse(input),
        error: sanitizeError(input.error, inputSecrets(input)),
    });

    const entries = getErrorRequestEntries();
    entries.unshift(entry);
    persistEntries(trimErrorRequestEntries(entries));
    return entry;
}

export function getErrorRequestEntries() {
    const stored = globalThis.localStorage.getItem(STORAGE_KEY);
    if (stored === null) return [];
    const entries = JSON.parse(stored);
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id)) {
        throw new TypeError('错误请求日志必须是包含有效记录的数组');
    }
    return entries;
}

export function getErrorRequestEntry(id) {
    return getErrorRequestEntries().find(entry => entry?.id === id) || null;
}

export function clearErrorRequestEntries() {
    globalThis.localStorage.removeItem(STORAGE_KEY);
}

export function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function trimErrorRequestEntries(entries, {
    maxEntries = MAX_ENTRIES,
    maxSerializedLength = MAX_TOTAL_SERIALIZED_LENGTH,
} = {}) {
    const result = [];
    let totalLength = 2; // JSON array brackets

    for (const entry of entries) {
        if (result.length >= maxEntries) break;

        const entryLength = JSON.stringify(entry).length;
        const separatorLength = result.length > 0 ? 1 : 0;
        if (totalLength + separatorLength + entryLength > maxSerializedLength) {
            if (!result.length) throw new RangeError(`最新错误请求记录超过 ${maxSerializedLength} 字符容量`);
            break;
        }

        result.push(entry);
        totalLength += separatorLength + entryLength;
    }

    return result;
}

function persistEntries(entries) {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
}

function compactEntry(entry) {
    let result = entry;
    let serialized = JSON.stringify(result);
    if (serialized.length <= MAX_SERIALIZED_ENTRY_LENGTH) {
        return { ...result, sizeBytes: serialized.length };
    }

    result = {
        ...result,
        response: {
            ...result.response,
            body: truncateMiddle(result.response?.body, 12000),
            rawContent: truncateMiddle(result.response?.rawContent, 12000),
            normalized: truncatePayload(result.response.normalized, 12000),
        },
        request: {
            ...result.request,
            payload: truncatePayload(result.request?.payload, 12000),
        },
    };

    serialized = JSON.stringify(result);
    return { ...result, sizeBytes: serialized.length };
}

function sanitizeJob(job) {
    if (!job || typeof job !== 'object') return null;
    return {
        jobId: safeText(job.jobId),
        order: job.order,
        retryCount: job.retryCount,
        attempt: Number(job.retryCount || 0) + 1,
        segments: Array.isArray(job.batch?.segments)
            ? job.batch.segments.map(segment => ({
                id: safeText(segment?.id),
                start: segment?.start,
                end: segment?.end,
            }))
            : [],
        status: safeText(job.status),
    };
}

function sanitizeRequest(input) {
    const settings = input.settings && typeof input.settings === 'object' ? input.settings : {};
    return {
        method: 'POST',
        endpoint: '/chat/completions',
        model: safeText(settings.asyncProcessingModel),
        timeoutMs: settings.asyncProcessingTimeoutMs,
        retryLimit: settings.asyncProcessingRetryCount,
        payload: sanitizeValue(input.requestPayload, 0, inputSecrets(input)),
    };
}

function sanitizeResponse(input) {
    const meta = input.error?.asyncRequestMeta && typeof input.error.asyncRequestMeta === 'object'
        ? input.error.asyncRequestMeta
        : {};
    return {
        status: meta.status ?? null,
        statusText: safeText(meta.statusText),
        body: safeText(redactSensitiveText(meta.responseText, inputSecrets(input))),
        rawContent: safeText(redactSensitiveText(input.rawResponse, inputSecrets(input))),
        normalized: sanitizeValue(input.normalized, 0, inputSecrets(input)),
    };
}

function sanitizeError(error, secrets = []) {
    if (!error) return null;
    return {
        name: safeText(error.name || 'Error'),
        message: safeText(redactSensitiveText(error.message, secrets)),
        stack: safeText(redactSensitiveText(error.stack, secrets)),
    };
}

function sanitizeValue(value, depth = 0, secrets = []) {
    if (depth > 8) return '[MaxDepth]';
    if (typeof value === 'string') return truncateMiddle(redactSensitiveText(value, secrets), MAX_STRING_LENGTH);
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
    if (Array.isArray(value)) return value.slice(0, 256).map(item => sanitizeValue(item, depth + 1, secrets));
    if (value && typeof value === 'object') {
        const result = {};
        for (const [key, child] of Object.entries(value).slice(0, 256)) {
            if (isSecretKey(key)) {
                result[key] = '[REDACTED]';
            } else if (isBaseUrlKey(key)) {
                result[key] = '[REDACTED_BASE_URL]';
            } else {
                result[key] = sanitizeValue(child, depth + 1, secrets);
            }
        }
        return result;
    }
    return safeText(value);
}

function truncatePayload(payload, maxLength) {
    const serialized = JSON.stringify(payload);
    if (serialized.length <= maxLength) return payload;
    return {
        truncated: true,
        preview: truncateMiddle(serialized, maxLength),
    };
}

function safeText(value) {
    if (value === undefined || value === null) return '';
    return truncateMiddle(redactSensitiveText(value), MAX_STRING_LENGTH);
}

function truncateMiddle(value, maxLength) {
    const text = String(value ?? '');
    if (text.length <= maxLength) return text;
    const half = Math.floor((maxLength - 20) / 2);
    return `${text.slice(0, half)}\n...[TRUNCATED ${text.length - maxLength} chars]...\n${text.slice(-half)}`;
}

function isSecretKey(key) {
    return /api[_-]?key|authorization|token|secret|password/i.test(String(key));
}

function isBaseUrlKey(key) {
    return /base[_-]?url|baseUrl/i.test(String(key));
}

function createEntryId(timestamp) {
    return `err_${timestamp}_${Math.random().toString(36).slice(2, 10)}`;
}

function createFilename(timestamp) {
    const stamp = new Date(timestamp).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '');
    return `error-async-chat-completions-${stamp}-${Math.random().toString(36).slice(2, 9)}.log`;
}
