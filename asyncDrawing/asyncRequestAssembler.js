/** 异步预设只定义请求体。模型和连接由通用基础模型设置决定。 */
const SLOT = /(?<!\{)\{\{(MT_SYSTEM_PROMPT|MT_NOVEL_CONTENT|MT_INPUT)\}\}(?!\})/g;
const INVALID_MARKER = /\{\{|\{\s*MT_|\bMT_\w*\s*\}/i;
const CONNECTION_FIELDS = new Set([
    'url', 'baseurl', 'apiurl', 'apibase', 'endpoint', 'apiendpoint', 'proxy',
    'headers', 'extraheaders', 'customheaders', 'authorization', 'auth', 'credentials',
    'apikey', 'xapikey', 'token', 'accesstoken', 'authtoken', 'bearertoken', 'password', 'secret',
]);

export class AsyncRequestAssemblyError extends Error {
    constructor(message, cause = null) {
        super(message, cause ? { cause } : undefined);
        this.name = 'AsyncRequestAssemblyError';
        this.retryable = false;
    }
}

/** 只在导入或读取设置时校验，返回原始 JSON，保留服务商的额外请求参数。 */
export function validateAsyncRequestTemplate(template) {
    if (!isJsonObject(template)) throw new AsyncRequestAssemblyError('异步请求预设必须是 JSON 对象');
    if (!Array.isArray(template.messages) || !template.messages.length) {
        throw new AsyncRequestAssemblyError('异步请求预设的 messages 必须是非空数组');
    }
    for (const [key, value] of Object.entries(template)) {
        if (key === 'messages') continue;
        validateParameter(key, value, key);
    }
    if (Object.hasOwn(template, 'model') && typeof template.model !== 'string') {
        throw new AsyncRequestAssemblyError('预设中的 model 必须是字符串，发送时使用通用基础模型');
    }
    if (Object.hasOwn(template, 'stream') && typeof template.stream !== 'boolean') {
        throw new AsyncRequestAssemblyError('异步请求预设的 stream 必须是 true 或 false');
    }
    for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']) {
        if (Object.hasOwn(template, key) && !Number.isFinite(template[key])) {
            throw new AsyncRequestAssemblyError('异步请求预设的 ' + key + ' 必须是数字');
        }
    }
    for (const key of ['max_tokens', 'max_completion_tokens', 'n']) {
        if (Object.hasOwn(template, key) && (!Number.isSafeInteger(template[key]) || template[key] < 1)) {
            throw new AsyncRequestAssemblyError('异步请求预设的 ' + key + ' 必须是正整数');
        }
    }

    const counts = { MT_SYSTEM_PROMPT: 0, MT_NOVEL_CONTENT: 0, MT_INPUT: 0 };
    for (const [index, message] of template.messages.entries()) {
        const path = 'messages[' + index + ']';
        if (!isJsonObject(message)) throw new AsyncRequestAssemblyError(path + ' 必须是消息对象');
        if (typeof message.role !== 'string' || !message.role.trim()) {
            throw new AsyncRequestAssemblyError(path + '.role 必须是非空字符串');
        }
        if (typeof message.content !== 'string') {
            throw new AsyncRequestAssemblyError(path + '.content 必须是字符串');
        }
        for (const [key, value] of Object.entries(message)) {
            if (key !== 'content') validateParameter(key, value, path + '.' + key);
        }
        const remainder = message.content.replace(SLOT, (_, name) => {
            counts[name]++;
            return '';
        });
        if (INVALID_MARKER.test(remainder)) {
            throw new AsyncRequestAssemblyError(path + '.content 中有未知或不完整的占位符。只支持 {{MT_SYSTEM_PROMPT}}、{{MT_NOVEL_CONTENT}} 和 {{MT_INPUT}}');
        }
    }
    if (!counts.MT_NOVEL_CONTENT) throw new AsyncRequestAssemblyError('异步请求预设缺少 {{MT_NOVEL_CONTENT}}');
    for (const name of ['MT_SYSTEM_PROMPT', 'MT_INPUT']) {
        if (counts[name] !== 1) throw new AsyncRequestAssemblyError(`异步请求预设中 {{${name}}} 必须出现恰好一次，当前为 ${counts[name]} 次`);
    }
    return template;
}

function isJsonObject(value) {
    return value !== null && typeof value === 'object'
        && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function validateParameter(key, value, path) {
    if (CONNECTION_FIELDS.has(key.toLowerCase().replace(/[-_ ]/g, ''))) {
        throw new AsyncRequestAssemblyError('异步请求预设不可配置 ' + path + '，请在通用基础模型中设置连接和鉴权');
    }
    if (INVALID_MARKER.test(key) || (typeof value === 'string' && INVALID_MARKER.test(value))) {
        throw new AsyncRequestAssemblyError('占位符只能写在 messages[].content 中，请检查 ' + path);
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
    if (!Array.isArray(value) && !isJsonObject(value)) {
        throw new AsyncRequestAssemblyError('异步请求预设的 ' + path + ' 必须是有效的 JSON 值');
    }
    for (const [field, item] of Object.entries(value)) {
        validateParameter(field, item, path + '.' + field);
    }
}

/** 仅扫描原始消息一次。章节、系统提示词和本批 JSON 中的文字不再作为模板处理。 */
export function assembleAsyncRequestBody(template, { model, novelContent = '', systemPrompt = '', input } = {}) {
    const normalizedModel = String(model ?? '').trim();
    if (!normalizedModel) throw new AsyncRequestAssemblyError('请选择通用基础模型');
    const values = {
        MT_SYSTEM_PROMPT: String(systemPrompt ?? ''),
        MT_NOVEL_CONTENT: String(novelContent ?? ''),
        MT_INPUT: serializeAsyncDrawingInput(input),
    };
    return {
        ...template,
        model: normalizedModel,
        messages: template.messages.map(message => ({
            ...message,
            content: message.content.replace(SLOT, (_, name) => values[name]),
        })),
    };
}

function serializeAsyncDrawingInput(input) {
    try {
        const serialized = JSON.stringify(input);
        if (typeof serialized !== 'string') throw new TypeError('input cannot be serialized');
        return serialized;
    } catch (error) {
        throw new AsyncRequestAssemblyError('异步绘图输入无法序列化：' + error.message, error);
    }
}
