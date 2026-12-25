/**
 * 已提交异步绘图 ProjectionGroup 的回复级存储。
 *
 * 这里只保存结构化 group；不会再把 DrawingBlock 派生成 image### 文本，
 * 也不会修改主模型正文。DOM 投影和持久化都消费同一份结构化事实。
 *
 * @module asyncData/asyncDrawingGroupStore
 */

import { cloneDrawingBlocks } from '../image/model/drawingBlock.js';

export class AsyncDrawingGroupStore {
    constructor(groups = []) {
        this.groups = [];
        this.replace(groups);
    }

    get count() {
        return this.groups.length;
    }

    replace(groups = []) {
        if (!Array.isArray(groups)) throw new TypeError('ProjectionGroups 必须是数组');
        this.groups = groups.map(normalizeProjectionGroup);
    }

    appendAll(groups = []) {
        if (!Array.isArray(groups)) throw new TypeError('ProjectionGroups 必须是数组');
        const normalized = groups.map(normalizeProjectionGroup);
        this.groups.push(...normalized);
    }

    clear() {
        this.groups = [];
    }

    snapshot() {
        return this.snapshotFrom(0);
    }

    snapshotFrom(startIndex = 0) {
        requireNonNegativeInteger(startIndex, 'ProjectionGroups snapshot startIndex');
        return this.groups.slice(startIndex).map(group => ({
            ...group,
            drawingBlocks: cloneDrawingBlocks(group.drawingBlocks),
        }));
    }
}

function normalizeProjectionGroup(group) {
    const anchorStart = requireNonNegativeInteger(group.anchorStart, 'ProjectionGroup.anchorStart');
    const anchorEnd = requireNonNegativeInteger(group.anchorEnd, 'ProjectionGroup.anchorEnd');
    if (anchorEnd < anchorStart) {
        throw new Error(`ProjectionGroup anchor 范围无效：${anchorStart}-${anchorEnd}`);
    }

    const { anchorSegmentId, jobId } = group;
    if (typeof anchorSegmentId !== 'string' || !anchorSegmentId || anchorSegmentId !== anchorSegmentId.trim()) throw new TypeError('ProjectionGroup.anchorSegmentId 无效');
    if (typeof jobId !== 'string' || !jobId || jobId !== jobId.trim()) throw new TypeError('ProjectionGroup.jobId 无效');
    const order = requirePositiveInteger(group.order, 'ProjectionGroup.order');

    const drawingBlocks = cloneDrawingBlocks(group.drawingBlocks);
    if (drawingBlocks.length === 0) throw new Error('ProjectionGroup.drawingBlocks 不能为空');
    return {
        jobId,
        order,
        anchorSegmentId,
        anchorStart,
        anchorEnd,
        drawingBlocks,
    };
}

function requireNonNegativeInteger(value, path) {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`${path} 必须是非负整数`);
    }
    return value;
}

function requirePositiveInteger(value, path) {
    const parsed = requireNonNegativeInteger(value, path);
    if (parsed <= 0) throw new Error(`${path} 必须是正整数`);
    return parsed;
}
