/**
 * 异步绘图请求应用服务。
 *
 * 使用本次生成开始时的预设组装并发送请求，不拥有批次、重试、
 * staged table 或响应协议。AsyncDrawingSession 仍是这些领域状态的唯一所有者。
 *
 * @module asyncData/asyncDrawingRequestService
 */

import { assertAsyncConfigReady, requestAsyncDrawing } from './asyncModelClient.js';
import { assembleAsyncRequestBody } from './asyncRequestAssembler.js';
import { freezeAsyncPromptContext } from './asyncDrawingSessionUtils.js';

export async function sendAsyncDrawingRequest(
    settings,
    requestPayload,
    externalSignal,
    { promptContext = null, traceContext = {} } = {},
) {
    externalSignal?.throwIfAborted();
    assertAsyncConfigReady(settings);
    const frozenPromptContext = promptContext || freezeAsyncPromptContext(settings);
    const requestBody = assembleAsyncRequestBody(settings.asyncRequestTemplate, {
        model: settings.asyncProcessingModel,
        novelContent: frozenPromptContext.novelContent,
        systemPrompt: frozenPromptContext.systemPrompt,
        input: requestPayload,
    });
    if (JSON.stringify(requestBody).length > 4 * 1024 * 1024) {
        const error = new Error('异步请求超过大小上限，请缩短章节正文或批次');
        error.retryable = false;
        throw error;
    }
    return requestAsyncDrawing(settings, requestBody, externalSignal, { traceContext });
}
