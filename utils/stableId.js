/**
 * 使用酒馆提供的 SHA-256 为文本生成稳定标识。
 *
 * 该函数不依赖 DOM 或图片运行时，可在核心投影和图片任务中共用。
 *
 * @module utils/stableId
 */

import { sha256 } from '/lib.js';

export function stableId(text) {
    // JSON preserves lone UTF-16 surrogates from an unfinished streaming token.
    return sha256(JSON.stringify(String(text ?? '')));
}
