/**
 * 当前聊天小说正文变量适配器。
 *
 * 这里只有 SillyTavern chatMetadata 的读取边界。提示词组装器只接收普通字符串，
 * 不依赖 SillyTavern 运行时，也不理解 current_chapter 的存储方式。
 *
 * @module asyncData/asyncNovelContentProvider
 */

import {
    readCurrentChapterContentFromContext,
} from '../host/currentChapterContent.js';

export function readCurrentChapterContent({
    generationFrame = null,
    getContextFn = getSillyTavernContext,
} = {}) {
    if (generationFrame && Object.hasOwn(generationFrame, 'novelContent')) {
        return String(generationFrame.novelContent ?? '');
    }
    return readCurrentChapterContentFromContext(getContextFn());
}

function getSillyTavernContext() {
    return globalThis.SillyTavern.getContext();
}
