/**
 * Pure MemoryTable image-prompt validation boundary.
 *
 * Source-stream compilation and the optional NovelAI runtime share this module,
 * so an unresolved macro can never cross into an image job while core startup
 * remains independent from the image runtime.
 *
 * @module core/imagePromptValidation
 */

import { createDrawingPromptInput } from './imagePromptSyntax.js';

const MEMORYTABLE_MACRO_REGEX = /{{\s*[^{}]*\s*}}/;
const TABLE_EDIT_REGEX = /<\/?tableEdit\b[^>]*>/i;

const UNRESOLVED_IMAGE_PROMPT_ERROR_CODE = 'memorytable-unresolved-image-prompt-token';

export function findUnresolvedImagePromptToken(text) {
    if (text && typeof text === 'object') {
        const fields = createDrawingPromptInput(text);
        const sceneToken = findUnresolvedFieldToken(fields.sceneComposition);
        if (sceneToken) return sceneToken;
        for (const character of fields.characters) {
            const token = findUnresolvedFieldToken(character.prompt) || findUnresolvedFieldToken(character.uc);
            if (token) return token;
        }
        return '';
    }
    return findUnresolvedFieldToken(String(text ?? ''));
}

function findUnresolvedFieldToken(source) {
    const macroMatch = source.match(MEMORYTABLE_MACRO_REGEX);
    if (macroMatch) return macroMatch[0];
    const tableEditMatch = source.match(TABLE_EDIT_REGEX);
    if (tableEditMatch) return '<tableEdit>';
    return '';
}

export function assertResolvedImagePromptText(text, { context = 'NovelAI 图片提示词' } = {}) {
    const token = findUnresolvedImagePromptToken(text);
    if (!token) return;

    const error = new Error(`${context} 包含未展开 MemoryTable 宏或表操作：${token}`);
    error.kind = 'validation';
    error.code = UNRESOLVED_IMAGE_PROMPT_ERROR_CODE;
    error.token = token;
    throw error;
}
