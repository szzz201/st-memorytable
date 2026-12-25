/**
 * AsyncDrawingSession 基础值处理工具。
 *
 * 这些工具是 session 的内部纯函数 seam：设置快照、生成 ID 和数字参数
 * 归一化都不依赖网络或 DOM。
 *
 * @module asyncData/asyncDrawingSessionUtils
 */

import { DRAWING_TABLE } from '../settings/drawingTable.js';
import { generateUUID } from '../utils/helpers.js';
import { normalizeSettingUpdateValue } from '../settings/settingsSchema.js';
import { renderVoiceCategoryInstructions } from '../voice/model/characterVoices.js';

export function freezeAsyncSettings(settings = {}) {
    normalizeSettingUpdateValue('asyncProcessingHanThreshold', settings.asyncProcessingHanThreshold);
    normalizeSettingUpdateValue('asyncProcessingRetryCount', settings.asyncProcessingRetryCount);
    return structuredClone(settings);
}

export function freezeAsyncPromptContext(settings = {}, { novelContent = '' } = {}) {
    return Object.freeze({
        novelContent: String(novelContent ?? ''),
        systemPrompt: String(settings.asyncProcessingSystemPrompt ?? '')
            + renderVoiceCategoryInstructions(DRAWING_TABLE.columns, settings.voiceCategories),
    });
}

export function createGenerationId() {
    return `async_${generateUUID()}`;
}

export function normalizeMessageId(messageId) {
    if (!Number.isSafeInteger(messageId) || messageId < 0) throw new TypeError('AsyncDrawingSession requires a non-negative integer messageId');
    return messageId;
}
