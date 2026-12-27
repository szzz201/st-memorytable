/**
 * 异步模型 OpenAI-compatible 客户端。
 *
 * 只负责异步任务校验、流式请求与任务错误语义，连接来自通用基础模型，模型由异步处理页选择。
 * 不理解绘图协议，不处理表格状态。
 *
 * @module asyncData/asyncModelClient
 */

import { createRequestDeadline, awaitWithSignal } from '../utils/requestDeadline.js';
import { readChatCompletionEnvelope } from './asyncResponseReader.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { normalizeBaseUrl, getGeneralModelConnection, postChatCompletion } from '../models/textModelClient.js';

export function getAsyncConfigError(settings = {}) {
    if (!settings.asyncProcessingEnabled) return '未启用异步处理';
    if (!settings.asyncRequestTemplate) return '请先在异步设置中导入请求预设';
    if (!normalizeBaseUrl(settings.generalBaseUrl) || !String(settings.generalApiKey ?? '').trim()) {
        return '请先在设置总览填写通用基础模型的 URL 和 API Key';
    }
    if (!String(settings.asyncProcessingModel ?? '').trim()) return '请先在异步处理页选择模型';
    if (!String(settings.asyncProcessingSystemPrompt ?? '').trim()) return '请先填写异步任务系统提示词';
    return '';
}

export function assertAsyncConfigReady(settings) {
    const error = getAsyncConfigError(settings);
    if (error) throw Object.assign(new Error(error), { retryable: false });
}

export async function requestAsyncDrawing(settings, requestBody, externalSignal, { traceContext = {} } = {}) {
    if (!requestBody || typeof requestBody !== 'object' || Array.isArray(requestBody)) {
        throw new TypeError('异步模型请求体必须是 JSON 对象');
    }

    const {
        signal,
        markActivity,
        cleanup,
    } = createRequestDeadline({
        signal: externalSignal,
        idleMs: Math.max(1000, Math.min(600000, Number(settings.asyncProcessingTimeoutMs) || 60000)),
        totalMs: Math.max(1000, Math.min(600000, (Number(settings.asyncProcessingTimeoutMs) || 60000) * 3)),
    });
    try {
        tracePipeline('request.started', traceContext);
        const response = await awaitWithSignal(postChatCompletion(getGeneralModelConnection(settings, settings.asyncProcessingModel), requestBody, {
            signal, headers: { Accept: 'text/event-stream, application/json', 'X-CPA-Anti-Truncation': '1' },
        }), signal);

        markActivity();
        const { responseText, json } = await readChatCompletionEnvelope(response, { signal, markActivity });
        tracePipeline('response.received', { ...traceContext, status: response.status });

        if (!response.ok) {
            throw createAsyncRequestError(
                `异步请求失败：HTTP ${response.status}${responseText ? ` ${responseText.slice(0, 200)}` : ''}`,
                response,
                responseText,
            );
        }

        if (json?.error) {
            throw createAsyncRequestError(
                `异步请求失败：${formatProviderError(json.error)}`,
                response,
                responseText,
            );
        }

        const content = json?.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
            const finishReason = json?.choices?.[0]?.finish_reason || '';
            const nativeFinishReason = json?.choices?.[0]?.native_finish_reason || '';
            const reasonText = [finishReason, nativeFinishReason]
                .filter(Boolean)
                .filter((value, index, list) => list.indexOf(value) === index)
                .join(' / ');
            throw createAsyncRequestError(
                `异步模型返回空内容${reasonText ? `：${reasonText}` : '，缺少 choices[0].message.content'}`,
                response,
                responseText,
            );
        }

        return content;
    } finally {
        cleanup();
    }
}

function formatProviderError(error) {
    if (!error || typeof error !== 'object') return String(error || '未知错误');
    const parts = [
        error.message,
        error.type && `type=${error.type}`,
        error.code && `code=${error.code}`,
    ].filter(Boolean);
    return parts.join('，') || '未知错误';
}

function createAsyncRequestError(message, response, responseText) {
    const error = new Error(message);
    error.name = 'AsyncModelRequestError';
    error.code = 'ASYNC_HTTP_ERROR';
    error.retryable = response?.status === 429 || response?.status >= 500;
    const retryAfter = response?.headers?.get?.('retry-after');
    const seconds = Number(retryAfter);
    const date = Date.parse(retryAfter || '');
    error.retryAfterMs = Number.isFinite(seconds) && seconds >= 0
        ? seconds * 1000 : (Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0);
    error.asyncRequestMeta = {
        status: response?.status ?? null,
        statusText: response?.statusText ?? '',
        responseText: String(responseText ?? ''),
    };
    return error;
}
