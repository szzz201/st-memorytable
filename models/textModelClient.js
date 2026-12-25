/** 通用文本模型连接与 OpenAI-compatible 请求；不包含具体任务语义。 */
import { createRequestDeadline, awaitWithSignal } from '../utils/requestDeadline.js';

export function normalizeBaseUrl(baseUrl) {
    return String(baseUrl ?? '').trim().replace(/\/+$/, '');
}

export function buildTextModelUrl(baseUrl, path) {
    const root = normalizeBaseUrl(baseUrl);
    if (!root) throw new Error('通用基础模型 URL 为空');
    return `${root}${path}`;
}

export function getGeneralModelConnection(settings, model = settings.generalModel) {
    return {
        baseUrl: normalizeBaseUrl(settings.generalBaseUrl),
        apiKey: settings.generalApiKey.trim(),
        model: model.trim(),
    };
}

export async function fetchTextModels({ baseUrl, apiKey, timeoutMs = 30000, signal: externalSignal, fetchFn = globalThis.fetch }) {
    const url = buildTextModelUrl(baseUrl, '/models');
    const { signal, cleanup } = createRequestDeadline({ signal: externalSignal, totalMs: timeoutMs });
    try {
        signal.throwIfAborted();
        const response = await awaitWithSignal(fetchFn(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${apiKey.trim()}` },
            signal,
        }), signal);
        if (!response.ok) throw new Error(`拉取模型失败：HTTP ${response.status}`);
        const json = await awaitWithSignal(response.json(), signal);
        if (!Array.isArray(json?.data) || json.data.some(item => typeof item?.id !== 'string' || !item.id.trim())) {
            throw new Error('模型列表响应必须包含 data 数组，每个模型必须有非空 id');
        }
        return [...new Set(json.data.map(item => item.id))].sort((a, b) => a.localeCompare(b));
    } finally {
        cleanup();
    }
}

export async function requestTextCompletion(connection, messages, {
    fetchFn = globalThis.fetch, signal: externalSignal, timeoutMs = 30000,
} = {}) {
    if (!connection.apiKey) throw new Error('请先填写通用基础模型 API Key');
    if (!connection.model) throw new Error('请选择文本模型');
    const { signal, cleanup } = createRequestDeadline({ signal: externalSignal, totalMs: timeoutMs });
    try {
        signal.throwIfAborted();
        const response = await awaitWithSignal(postChatCompletion(connection, { model: connection.model, messages, stream: false }, { signal, fetchFn }), signal);
        if (!response.ok) throw new Error(`文本模型请求失败：HTTP ${response.status}`);
        const body = await awaitWithSignal(response.json(), signal);
        if (body.error) throw new Error(`文本模型请求失败：${body.error.message}`);
        const content = body.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) throw new Error('文本模型没有返回有效正文');
        return content.trim();
    } finally {
        cleanup();
    }
}

export function postChatCompletion(connection, body, { signal, headers = {}, fetchFn = globalThis.fetch } = {}) {
    return fetchFn(buildTextModelUrl(connection.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${connection.apiKey}`, ...headers },
        body: JSON.stringify(body),
        signal,
    });
}
