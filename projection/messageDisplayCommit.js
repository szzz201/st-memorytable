import { requestChatSave } from '../host/chatPersistence.js';
/**
 * MemoryTable 派生展示文本的唯一提交边界。
 *
 * 处理流程：
 * 原始 mes 经统一编译产生完整宏补丁与图片投影，随后提交 active swipe
 * 的展示文本。历史读取已提交结果；显式编辑使用整段历史重放的编译结果。
 *
 * 流式和异步运行时发布编译结果；display_text 只在这里提交。
 *
 * @module macros/postProcessor
 */

import { updateMessageBlock } from '/script.js';
import { compileMessageSource, hasTableDependentTokens } from '../message/compile/messageCompiler.js';
import { compileStoredMessage } from '../table/tableManager.js';
import { clearMemoryTableDisplayText, getMessageSourceText, setMemoryTableDisplayText } from '../message/model/messageDisplayText.js';
import { createCompiledMessageProjection, applyMessageProjectionToSource } from '../message/compile/compiledMessageProjection.js';
import { readImageProjectionGroupState, writeImageProjectionGroups } from '../image/model/imageProjectionGroupState.js';

const LOG_PREFIX = '[MemoryTable][DisplayCommit]';

/**
 * 从当前消息权威状态同步派生并提交最终展示文本。
 *
 * @param {number} chatId - 消息在 chat 数组中的索引
 * @param {Object} chatMsg - 消息对象
 * @param {Object} [options]
 * @param {Array} [options.baseTable] - 消息生成前的表格快照
 * @param {Object|null} [options.generationFrame] - 本轮生成文本帧
 * @param {string} [options.kind] - 展示文本所有权类别
 * @param {string|null} [options.expectedSourceText] - 最终提交必须匹配的原始消息
 * @returns {boolean} 是否有变更
 */
export function commitDerivedMessageDisplay(chatId, chatMsg, {
    baseTable,
    generationFrame = null,
    kind = 'macro',
    expectedSourceText = null,
    compilation = null,
    settings,
    persist = true,
    recompile = false,
} = {}) {
    if (!chatMsg || chatMsg.is_user) return false;
    const sourceText = getMessageSourceText(chatMsg);
    if (expectedSourceText !== null && sourceText !== expectedSourceText) {
        throw new Error('消息 #' + chatId + ' 在最终展示提交前发生变化');
    }
    let projection = readImageProjectionGroupState(chatMsg, { sourceText });
    let projectionChanged = false;
    // Live frames publish their complete prefix/suffix projection before this
    // commit. History reads it; explicit edits replace its source compilation.
    if (!generationFrame && (recompile || !projection?.sourceRevisionMatches)) {
        const compiled = compilation || (hasTableDependentTokens(sourceText)
            ? compileStoredMessage(chatId, chatMsg, { baseTable, settings })
            : compileMessageSource({ sourceText, settings }));
        if (compiled.sourceText !== sourceText) throw new Error('消息投影与编译结果的源码不一致');
        const next = createCompiledMessageProjection(compiled, projection?.groups || []);
        if (projection || next.groups.length || next.tokenPatches.length) {
            projectionChanged = writeImageProjectionGroups(chatMsg, next.groups, { sourceText, tokenPatches: next.tokenPatches });
        }
        projection = next;
    }
    const text = projection ? applyMessageProjectionToSource(sourceText, projection) : sourceText;
    const displayChanged = text !== sourceText
        ? setMemoryTableDisplayText(chatMsg, text, { kind })
        : clearMemoryTableDisplayText(chatMsg, { kind });
    if (displayChanged) updateMessageBlock(chatId, chatMsg, { rerenderMessage: true });
    const changed = projectionChanged || displayChanged;
    if (changed && persist) requestChatSave({ transactionKey: 'memorytable:derived-display:' + chatId });
    if (changed) console.log(LOG_PREFIX + ' 消息 #' + chatId + ' 已提交 ' + kind + ' 编译投影');
    return changed;
}
