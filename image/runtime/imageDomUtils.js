/**
 * 图片 DOM 处理通用工具。
 *
 * 这些函数是 imageTagProcessor 的内部 seam：DOM 文本坐标、消息 ID、
 * 稳定 key、toast 和基础转义逻辑集中在这里，避免投影 / 生成逻辑混在
 * 浏览器细节里。
 *
 * @module imageGen/imageDomUtils
 */

import { getMessageId } from '../../host/messageDom.js';
import { notify } from '../../utils/notifications.js';

export function formatImageJobError(error) {
    const message = error?.message || String(error);
    if (error?.kind === 'network' || error?.kind === 'server' || error?.kind === 'http' || error?.kind === 'rate_limit') {
        return message;
    }
    if (error?.kind === 'validation') {
        return message;
    }
    return `图片生成失败：${message}`;
}

export function showToast(type, message) {
    notify(type, message, 'MemoryTable');
}

export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

const rootProjectionKeys = new WeakMap();
let nextRootProjectionKey = 1;

export function getInlineJobKey(root, job, index) {
    return getRootProjectionKey(root) + ':' + job.id + ':' + index;
}

function getRootProjectionKey(root) {
    const messageId = getMessageId(root);
    if (messageId !== null) return `mes:${messageId}`;

    let key = rootProjectionKeys.get(root);
    if (!key) {
        key = `root:${nextRootProjectionKey++}`;
        rootProjectionKeys.set(root, key);
    }
    return key;
}
