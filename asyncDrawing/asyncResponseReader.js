/** Incremental bounded Chat Completions reader. Explicit SSE completion does not wait for EOF. */
import { awaitWithSignal } from '../utils/requestDeadline.js';

const MAX_ASYNC_RESPONSE_BYTES = 4 * 1024 * 1024;

export class ChatCompletionSseParser {
    constructor() {
        this.pending = '';
        this.data = [];
        this.parts = [];
        this.finishReason = null;
        this.done = false;
    }
    consume(text, final = false) {
        this.pending += String(text ?? '');
        let offset = 0;
        while (!this.done) {
            let end = offset;
            while (end < this.pending.length && this.pending[end] !== '\r' && this.pending[end] !== '\n') end++;
            if (end === this.pending.length) break;
            if (!final && this.pending[end] === '\r' && end + 1 === this.pending.length) break;
            const line = this.pending.slice(offset, end);
            offset = end + (this.pending[end] === '\r' && this.pending[end + 1] === '\n' ? 2 : 1);
            this.line(line);
        }
        this.pending = this.pending.slice(offset);
        if (final && !this.done) {
            if (this.pending) this.line(this.pending);
            this.pending = '';
            this.dispatch();
        }
        return this.done;
    }
    line(line) {
        if (!line) { this.dispatch(); return; }
        if (line.startsWith(':')) return;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'data') this.data.push(value);
    }
    dispatch() {
        if (!this.data.length || this.done) return;
        const text = this.data.join('\n').trim();
        this.data = [];
        if (!text) return;
        if (text === '[DONE]') { this.done = true; return; }
        let payload;
        try { payload = JSON.parse(text); } catch { throw responseError('ASYNC_SSE_INVALID_JSON', '异步模型 SSE 数据不是合法 JSON'); }
        if (payload?.error) throw responseError('ASYNC_PROVIDER_ERROR', '异步模型返回错误，详情见脱敏响应记录');
        const choices = Array.isArray(payload?.choices) ? payload.choices : [];
        const choice = choices.find(item => item?.index === 0) || choices.find(item => item?.index === undefined);
        if (!choice) return;
        if (typeof choice.delta?.content === 'string') this.parts.push(choice.delta.content);
        // message is a complete snapshot, not another incremental delta.
        if (typeof choice.message?.content === 'string') this.parts = [choice.message.content];
        if (choice.finish_reason) {
            this.finishReason = choice.finish_reason;
            this.done = true;
        }
    }
    result() {
        if (!this.done || (this.finishReason && this.finishReason !== 'stop')) {
            throw responseError('ASYNC_RESPONSE_INCOMPLETE', `异步模型未完整输出：${this.finishReason || '缺少流结束标记'}`);
        }
        return { choices: [{ message: { content: this.parts.join('') }, finish_reason: this.finishReason }] };
    }
}

export async function readChatCompletionEnvelope(response, { signal, markActivity = () => {}, maxBytes = MAX_ASYNC_RESPONSE_BYTES } = {}) {
    const reader = response?.body?.getReader?.();
    const chunks = [];
    const decoder = new TextDecoder();
    let bytes = 0;
    let parser = null;
    let mode = response?.ok && String(response.headers?.get?.('content-type') || '').includes('text/event-stream') ? 'sse' : '';
    if (mode === 'sse') parser = new ChatCompletionSseParser();
    const consume = text => {
        chunks.push(text);
        if (!mode && response?.ok) {
            const prefix = chunks.join('').trimStart();
            if (/^(?:data|event|id|retry):|^:/.test(prefix)) { mode = 'sse'; parser = new ChatCompletionSseParser(); return parser.consume(chunks.join('')); }
            if (prefix.startsWith('{') || prefix.startsWith('[')) mode = 'json';
        }
        return parser?.consume(text) === true;
    };
    try {
        const declared = Number(response.headers?.get?.('content-length'));
        if (declared > maxBytes) throw responseError('ASYNC_RESPONSE_TOO_LARGE', '异步模型响应超过大小上限');
        if (!reader) {
            const text = await awaitWithSignal(response.text(), signal);
            if (text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes) {
                throw responseError('ASYNC_RESPONSE_TOO_LARGE', '异步模型响应超过大小上限');
            }
            consume(text);
        } else {
            while (true) {
                const { done, value } = await awaitWithSignal(reader.read(), signal);
                if (done) break;
                markActivity();
                bytes += value.byteLength;
                if (bytes > maxBytes) throw responseError('ASYNC_RESPONSE_TOO_LARGE', '异步模型响应超过大小上限');
                if (consume(decoder.decode(value, { stream: true }))) break;
            }
            const tail = decoder.decode();
            if (tail && !parser?.done) consume(tail);
        }
        const responseText = chunks.join('');
        if (!response.ok) return { responseText, json: null };
        if (parser) { parser.consume('', true); return { responseText, json: parser.result() }; }
        let json;
        try { json = JSON.parse(responseText); } catch { throw responseError('ASYNC_RESPONSE_INVALID_JSON', '异步模型响应不是合法 JSON'); }
        const finishReason = json?.choices?.[0]?.finish_reason;
        if (finishReason && finishReason !== 'stop') {
            throw responseError('ASYNC_RESPONSE_INCOMPLETE', `异步模型未完整输出：${finishReason}`);
        }
        return { responseText, json };
    } catch (error) {
        error.asyncRequestMeta = { status: response?.status, statusText: response?.statusText, responseText: chunks.join('').slice(0, 20000) };
        throw error;
    } finally {
        if (reader) {
            try { void Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* Closed reader. */ }
            try { reader.releaseLock(); } catch { /* Abort may own an outstanding read. */ }
        }
    }
}
function responseError(code, message) {
    const error = new Error(message);
    error.name = 'AsyncModelRequestError';
    error.code = code;
    error.retryable = false;
    return error;
}
