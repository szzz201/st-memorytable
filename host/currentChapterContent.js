/**
 * current_chapter 聊天变量的无副作用读取规则。
 *
 * 生产适配器和生成生命周期都从这里派生同一份值规范；本模块不获取全局上下文，
 * 因此可以安全留在 core 静态闭包中。
 *
 * @module core/currentChapterContent
 */

export const CURRENT_CHAPTER_VARIABLE_NAME = 'current_chapter';

export function readCurrentChapterContentFromContext(context) {
    const value = context?.chatMetadata?.variables?.[CURRENT_CHAPTER_VARIABLE_NAME];
    return value == null ? '' : String(value);
}
