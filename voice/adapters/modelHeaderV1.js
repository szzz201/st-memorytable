/** 模型请求头、reference_id 和 OpenAPI 引擎目录属于本适配器的协议。 */
import { awaitWithSignal } from '../../utils/requestDeadline.js';
const SYNTHESIS_PATH = '/v1/tts';

function endpoint(baseUrl, path) {
    return `${baseUrl.trim().replace(/\/+$/, '')}${path}`;
}

export function createModelCatalogRequest({ baseUrl }) {
    return {
        url: endpoint(baseUrl, '/openapi.json'),
        method: 'GET',
        headers: { Accept: 'application/json' },
    };
}

export function readModelCatalog(schema) {
    const parameters = schema.paths?.[SYNTHESIS_PATH]?.post?.parameters;
    const model = parameters?.find(parameter => parameter.in === 'header' && parameter.name === 'model');
    const ids = model?.schema?.enum;
    if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string' || !id.trim())) {
        throw new TypeError('接口描述缺少语音合成引擎目录');
    }
    return [...new Set(ids)];
}

export function createSynthesisRequest({ baseUrl, apiKey, model }, { text, voiceId, format }) {
    return {
        url: endpoint(baseUrl, SYNTHESIS_PATH),
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey.trim()}`,
            'Content-Type': 'application/json',
            model,
        },
        body: JSON.stringify({ text, reference_id: voiceId, format }),
    };
}

export async function readSynthesisResponse(response, { format }, { signal }) {
    const type = response.headers.get('content-type')?.split(';')[0];
    if (type && !type.startsWith('audio/') && type !== 'application/octet-stream') {
        throw new TypeError(`语音接口返回了非音频内容：${type}`);
    }
    const blob = await awaitWithSignal(response.blob(), signal);
    if (blob.size === 0) throw new Error('语音接口返回了空音频');
    // 原生酒馆的转发不带回内容类型，这时由内容本身区分音频和文字形式的错误说明。
    if (!type && /^\s*[{<]/.test(await blob.slice(0, 64).text())) throw new TypeError('语音接口返回了非音频内容');
    const mimeType = format === 'mp3' ? 'audio/mpeg' : `audio/${format}`;
    return blob.type.startsWith('audio/') ? blob : new Blob([blob], { type: mimeType });
}
