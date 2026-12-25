/**
 * Build source-owned drawing groups from a validated async response.
 * A group owns source placement; its images own only their IDs and prompt fields.
 */

import { createResolverSession } from '../message/compile/macroResolver.js';
import { resolveImagePromptFields } from '../message/compile/imagePromptCompiler.js';
import { assertResolvedImagePromptText } from '../image/model/imagePromptValidation.js';
import { createDrawingBlock, drawingBlockToPromptInput } from '../image/model/drawingBlock.js';
import { getAsyncDrawingAfterSegmentId, getAsyncDrawingCharacters, getAsyncDrawingSceneComposition } from './asyncDrawingProtocol.js';

export function createDrawingGroupsFromDrawings(drawings, { jobId, order, segments }) {
    if (!Array.isArray(drawings)) throw new TypeError('drawings 必须是数组');
    if (drawings.length === 0) return [];
    if (typeof jobId !== 'string' || !jobId || jobId !== jobId.trim()) throw new TypeError('绘图批次必须有有效 jobId');
    if (!Number.isSafeInteger(order) || order <= 0) throw new TypeError('绘图批次 order 必须是正整数');
    const segmentIndex = createAnchorSegmentIndex(segments);
    const groupsBySegment = new Map();
    drawings.forEach((drawing, index) => {
        const segmentId = getAsyncDrawingAfterSegmentId(drawing);
        const segment = segmentIndex.get(segmentId);
        if (!segment) throw new Error(`drawings[${index}].after_segment_id 不属于当前 batch：${segmentId}`);
        let group = groupsBySegment.get(segmentId);
        if (!group) {
            group = {
                jobId, order, anchorSegmentId: segmentId, anchorStart: segment.start, anchorEnd: segment.end, drawingBlocks: [],
            };
            groupsBySegment.set(segmentId, group);
        }
        group.drawingBlocks.push(createDrawingBlock({
            id: `${jobId}:${index + 1}`,
            sceneComposition: getAsyncDrawingSceneComposition(drawing),
            characters: getAsyncDrawingCharacters(drawing),
        }));
    });
    return [...segmentIndex.keys()].filter(id => groupsBySegment.has(id)).map(id => groupsBySegment.get(id));
}

export function resolveDrawingGroupsMacros(groups, { workingTable, settings, path = 'drawings' }) {
    const resolverSession = createResolverSession(workingTable, settings);
    return groups.map(group => ({
        ...group,
        drawingBlocks: group.drawingBlocks.map(block => {
            const { promptInput } = resolveImagePromptFields(drawingBlockToPromptInput(block), resolverSession);
            assertResolvedImagePromptText(promptInput, { context: `${path} ${block.id}` });
            return { id: block.id, sceneComposition: promptInput.sceneComposition, characters: promptInput.characters };
        }),
    }));
}

function createAnchorSegmentIndex(segments) {
    if (!Array.isArray(segments) || segments.length === 0) throw new TypeError('segments 必须是非空数组');
    const index = new Map();
    let previousEnd = 0;
    for (const [position, segment] of segments.entries()) {
        const { id, start, end, text } = segment;
        if (typeof id !== 'string' || !id || id !== id.trim()) throw new TypeError(`segments[${position}].id 无效`);
        if (index.has(id)) throw new Error(`segment id 重复：${id}`);
        if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end < start) throw new TypeError(`segments[${position}] 范围无效`);
        if (typeof text !== 'string' || end - start !== text.length) throw new TypeError(`segments[${position}] 文本长度与范围不一致`);
        if (start < previousEnd) throw new Error(`segments[${position}] 与前一 segment 重叠`);
        index.set(id, { id, start, end, text });
        previousEnd = end;
    }
    return index;
}
