/** 经酒馆自带的转发访问外部服务。`/proxy/` 在原生酒馆和 TauriTavern 里写法相同。
 * 原生酒馆会重新序列化请求体，因此只能发送 JSON。
 */
const RELAY_DISABLED = 'CORS proxy is disabled';

export async function fetchThroughHost(url, { headers, ...options } = {}, { fetchFn = globalThis.fetch } = {}) {
    const { getRequestHeaders } = await import('/script.js');
    return fetchFn(`/proxy/${encodeURIComponent(url)}`, {
        ...options, headers: { ...getRequestHeaders({ omitContentType: true }), ...headers },
    });
}

/** 转发没有打开时返回处理办法，其他响应返回空字符串。 */
export function explainRelayFailure(responseText) {
    return responseText.startsWith(RELAY_DISABLED)
        ? '酒馆自带的转发没有打开。请在 config.yaml 里把 enableCorsProxy 改成 true，然后重启酒馆' : '';
}
