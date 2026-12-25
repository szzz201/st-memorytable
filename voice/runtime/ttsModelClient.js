/** 通用 TTS 服务边界：适配器决定请求和响应，这里只负责经酒馆自带的转发送出。 */
import { createRequestDeadline, awaitWithSignal } from '../../utils/requestDeadline.js';
import { loadTtsAdapter } from '../model/adapterRegistry.js';
import { createTtsSynthesisRequest } from '../model/ttsRequest.js';

const RELAY_DISABLED = 'CORS proxy is disabled';

/** 浏览器不能直接访问多数语音网站。`/proxy/` 在原生酒馆和 TauriTavern 里写法相同。 */
async function sendThroughHost({ url, headers, ...options }, { fetchFn, signal }) {
    const { getRequestHeaders } = await import('/script.js');
    const request = fetchFn(`/proxy/${encodeURIComponent(url)}`, {
        ...options, headers: { ...getRequestHeaders({ omitContentType: true }), ...headers }, signal,
    });
    return awaitWithSignal(request, signal);
}

async function describeFailure(response, signal) {
    const detail = await awaitWithSignal(response.text(), signal);
    return detail.startsWith(RELAY_DISABLED)
        ? '酒馆自带的转发没有打开。请在 config.yaml 里把 enableCorsProxy 改成 true，然后重启酒馆'
        : `HTTP ${response.status} ${detail}`;
}

export async function fetchTtsModels(connection, {
    fetchFn = globalThis.fetch,
    signal: externalSignal,
    timeoutMs = 30000,
} = {}) {
    const adapter = await loadTtsAdapter(connection.adapter);
    const { signal, cleanup } = createRequestDeadline({ signal: externalSignal, totalMs: timeoutMs });
    try {
        const response = await sendThroughHost(adapter.createModelCatalogRequest(connection), { fetchFn, signal });
        if (!response.ok) throw new Error(`拉取 TTS 模型失败：${await describeFailure(response, signal)}`);
        const body = await awaitWithSignal(response.json(), signal);
        return adapter.readModelCatalog(body);
    } finally {
        cleanup();
    }
}

export async function requestTtsAudio(connection, utterance, {
    fetchFn = globalThis.fetch, signal: externalSignal, timeoutMs = 120000,
} = {}) {
    const adapter = await loadTtsAdapter(connection.adapter);
    const request = await createTtsSynthesisRequest(connection, utterance);
    const { signal, cleanup } = createRequestDeadline({ signal: externalSignal, totalMs: timeoutMs });
    try {
        signal.throwIfAborted();
        const response = await sendThroughHost(request, { fetchFn, signal });
        if (!response.ok) throw new Error(`语音合成失败：${await describeFailure(response, signal)}`);
        return await adapter.readSynthesisResponse(response, utterance, { signal });
    } finally {
        cleanup();
    }
}
