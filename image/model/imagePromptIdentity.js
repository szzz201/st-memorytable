/**
 * 图片提示词的纯身份边界。
 *
 * logicalJobId 来自文本或结构化字段本身；序列化展示不作为第二份数据源。
 * 此模块不依赖 DOM、任务队列、缓存或绘图模型实现。
 *
 * @module core/imagePromptIdentity
 */

import { stableId } from '../../utils/stableId.js';
import { createDrawingPromptInput, DRAWING_PROMPT_INPUT_TYPE, ImagePromptValidationError, serializeImagePromptFields } from './imagePromptSyntax.js';

export { DRAWING_PROMPT_INPUT_TYPE };

export function normalizeImagePromptInput(promptInput) {
    if (
        promptInput
        && typeof promptInput === 'object'
        && promptInput.type === DRAWING_PROMPT_INPUT_TYPE
    ) {
        const promptSource = createDrawingPromptInput(promptInput);
        const prompt = serializeImagePromptFields(promptSource);
        return {
            prompt,
            logicalJobId: `image_${stableId(JSON.stringify(['drawing', promptSource.sceneComposition, promptSource.characters]))}`,
            promptSource,
        };
    }

    if (promptInput !== null && promptInput !== undefined && typeof promptInput !== 'string') {
        throw new ImagePromptValidationError('图片提示词必须是文本或结构化绘图输入');
    }
    const prompt = (promptInput ?? '').trim();
    return {
        prompt,
        logicalJobId: prompt ? `image_${stableId(JSON.stringify(['text', prompt]))}` : '',
        promptSource: prompt,
    };
}

export function createLogicalImageJobId(promptInput) {
    return normalizeImagePromptInput(promptInput).logicalJobId;
}
