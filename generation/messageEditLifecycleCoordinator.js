/**
 * 消息编辑的两阶段生命周期协调器。
 *
 * MESSAGE_EDITED 只修改领域状态；等 SillyTavern 完成消息 DOM 更新并发出
 * MESSAGE_UPDATED 后，才执行消息投影。图片资产不属于编辑失效动作。
 *
 * @module core/messageEditLifecycleCoordinator
 */

import { SupersededTaskError } from '../utils/cooperativeTask.js';

function requireFunction(value, name) {
    if (typeof value !== 'function') {
        throw new TypeError(`MessageEditLifecycleCoordinator requires ${name} to be a function`);
    }
    return value;
}

function assertValidMessageId(messageId) {
    const isNumericId = Number.isSafeInteger(messageId) && messageId >= 0;
    const isStableStringId = typeof messageId === 'string' && messageId.trim().length > 0;
    if (!isNumericId && !isStableStringId) {
        throw new TypeError('MessageEditLifecycleCoordinator requires a valid message id');
    }
}

function isPromiseLike(value) {
    return value != null && typeof value.then === 'function';
}

export class MessageEditLifecycleCoordinator {
    constructor({ rollbackTable, invalidateDerivedText, projectMessage } = {}) {
        this.rollbackTable = requireFunction(rollbackTable, 'rollbackTable');
        this.invalidateDerivedText = requireFunction(invalidateDerivedText, 'invalidateDerivedText');
        this.projectMessage = requireFunction(projectMessage, 'projectMessage');
    }

    /**
     * MESSAGE_EDITED 阶段：回滚表格并使旧派生正文失效。
     * 不做 DOM 投影，也不操作任何图片任务或图片资产。
     *
     * @param {number|string} messageId
     * @returns {unknown|Promise<unknown>}
     */
    onMessageEdited(messageId, { isCurrent = () => true } = {}) {
        assertValidMessageId(messageId);

        const rollbackResult = this.rollbackTable(messageId);
        if (isPromiseLike(rollbackResult)) {
            return Promise.resolve(rollbackResult)
                .then(() => {
                    if (!isCurrent()) throw new SupersededTaskError();
                    return this.invalidateDerivedText(messageId);
                });
        }

        return this.invalidateDerivedText(messageId);
    }

    /**
     * MESSAGE_UPDATED 阶段：在 SillyTavern 完成 DOM 重绘后投影消息。
     *
     * @param {number|string} messageId
     * @returns {unknown}
     */
    onMessageUpdated(messageId) {
        assertValidMessageId(messageId);
        return this.projectMessage(messageId);
    }
}
