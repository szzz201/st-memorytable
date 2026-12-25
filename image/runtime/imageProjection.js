/**
 * Stable image view projection for raw source intents and async DrawingBlocks.
 *
 * This module owns no paid-generation capability. It may create a render job,
 * hydrate an already-persisted artifact, and move/reuse wrappers at a verified
 * natural-segment boundary. Raw source offsets are never treated as rendered
 * DOM offsets; unresolved anchors fail closed.
 *
 * @module imageGen/imageProjection
 */

import { tracePipeline } from '../../utils/pipelineTrace.js';
import { beginChatReadingPosition } from '../../projection/chatReadingPosition.js';
import { RenderedMessageIndex, createRenderedMessageIndex, invalidateRenderedMessageIndex } from '../../projection/renderedMessageIndex.js';
import { getStableProjectionBoundaryKey, findProjectionBoundaryContainer, createProjectionBoundaryContainer, hasSameChildOrder, replaceProjectionBoundaryChildren, isProjectionBoundaryAtPosition, moveProjectionBoundaryToPosition, rememberProjectionBlockPlacement } from './projectionBoundaryDom.js';
import { resolveProjectionAnchor, requireProjectionAnchor } from './projectionAnchorResolver.js';
import { drawingBlockToPromptInput, createDrawingBlockArtifactSlotKey } from '../model/drawingBlock.js';
import { serializeImagePromptFields } from '../model/imagePromptSyntax.js';
import { collectImageMatches } from '../model/imageBlockSyntax.js';
import { stableId } from '../../utils/stableId.js';
import { getChatImageHistoryPresentationRevision, stampChatImageHistoryWrapper } from '../model/chatImageHistoryPresentation.js';

const SEGMENT_ANCHOR_ATTR = 'data-memorytable-segment-anchor';

const PROJECTION_BLOCK_CONTAINER_ATTR = 'data-memorytable-async-projection-block-container';

const pendingProjectionArtifactRestores = new WeakMap();

const projectionHistoryPresentationState = new WeakMap();

const projectionTraceStates = new WeakMap();

function traceProjection(root, block, status) {
    let states = projectionTraceStates.get(root);
    if (!states) {
        states = new Map();
        projectionTraceStates.set(root, states);
    }
    if (states.get(block.key) === status) return;
    states.set(block.key, status);
    if (states.size > 100) states.delete(states.keys().next().value);
    const rawMessageId = root.closest?.('.mes')?.getAttribute?.('mesid');
    const messageId = rawMessageId == null ? null : Number(rawMessageId);
    tracePipeline(`projection.${status}`, {
        messageId: Number.isInteger(messageId) ? messageId : undefined,
        slotKey: block.units?.[0]?.slotKey || '',
        reason: status === 'deferred' ? 'dom-anchor-not-proven' : 'verified-dom-boundary',
    });
}

export function projectImageBlocksIntoElement(root, blocks = [], adapters = {}, context = {}) {
    if (!root) return false;
    if (!Array.isArray(blocks)) throw new TypeError('图片投影需要图片组数组');

    const projectionBlocks = normalizeProjectionBlocks(blocks);

    // A stable frame needs no layout read. Capture once, immediately before
    // changing the live tree, and keep the same snapshot through all moves.
    let releaseReading;
    function beforeLayoutChange() {
        if (root.isConnected) releaseReading ??= beginChatReadingPosition(root);
    }
    try {
        return projectNormalizedImageBlocksIntoElement(root, projectionBlocks, adapters, context, beforeLayoutChange);
    } finally {
        releaseReading?.();
    }
}

function projectNormalizedImageBlocksIntoElement(root, projectionBlocks, adapters, context, beforeLayoutChange) {
    let changed = false;
    const existingBlockContainers = collectProjectionBlockContainers(root);
    const activeKeys = new Set(projectionBlocks.map(block => block.key));
    for (const [key, container] of existingBlockContainers) {
        if (activeKeys.has(key)) continue;
        const boundary = container.parentNode;
        beforeLayoutChange();
        boundary.removeChild(container);
        if (boundary.children.length === 0) boundary.parentNode?.removeChild(boundary);
        existingBlockContainers.delete(key);
        changed = true;
    }
    if (projectionBlocks.length === 0) return changed;
    const renderedIndex = context.renderedMessageIndex instanceof RenderedMessageIndex
        ? context.renderedMessageIndex
        : createRenderedMessageIndex(root);
    const groups = new Map();
    const stableBlocksByBoundary = new Map();
    const pendingBlockKeys = new Set();

    for (const block of projectionBlocks) {
        if (pendingBlockKeys.has(block.key)) continue;
        pendingBlockKeys.add(block.key);

        const existing = existingBlockContainers.get(block.key);
        if (existing) {
            reconcileExistingProjectionHistoryPresentation(root, existing, block, adapters, context);
        }
        const stableBoundaryKey = getStableProjectionBoundaryKey(existing, block, renderedIndex);
        if (stableBoundaryKey) {
            const stableBlocks = stableBlocksByBoundary.get(stableBoundaryKey) || [];
            stableBlocks.push(block);
            stableBlocksByBoundary.set(stableBoundaryKey, stableBlocks);
            continue;
        }

        const position = resolveProjectionAnchor(renderedIndex, block.anchor, context.tokenPatches);
        if (!position) {
            traceProjection(root, block, 'deferred');
            continue;
        }

        let group = groups.get(position.boundary.key);
        if (!group) {
            group = { position, blocks: [] };
            groups.set(position.boundary.key, group);
        }
        group.blocks.push(block);
    }

    for (const [boundaryKey, stableBlocks] of stableBlocksByBoundary) {
        const group = groups.get(boundaryKey);
        if (group) group.blocks.push(...stableBlocks);
    }

    const sortedGroups = [...groups.values()].sort((left, right) => (
        getProjectionPositionOrder(right.position) - getProjectionPositionOrder(left.position)
        || String(right.position.boundary.key).localeCompare(String(left.position.boundary.key))
    ));

    for (const group of sortedGroups) {
        const doc = root.ownerDocument || document;
        const sortedBlocks = [...group.blocks].sort((left, right) => (
            left.order - right.order
            || left.sequence - right.sequence
            || String(left.key).localeCompare(String(right.key))
        ));
        const desiredEntries = [];

        for (const block of sortedBlocks) {
            const existing = existingBlockContainers.get(block.key);
            const blockContainer = existing
                || createProjectionBlockContainer(root, block, adapters, context);
            if (!blockContainer) continue;
            desiredEntries.push({ block, container: blockContainer });
        }
        if (desiredEntries.length === 0) continue;

        const desiredBlockContainers = desiredEntries.map(entry => entry.container);
        const boundaryContainer = findProjectionBoundaryContainer(
            desiredBlockContainers,
            group.position.boundary.key,
        ) || createProjectionBoundaryContainer(doc, group.position.boundary.key);
        const orderChanged = !hasSameChildOrder(boundaryContainer, desiredBlockContainers);
        if (orderChanged) {
            beforeLayoutChange();
            replaceProjectionBoundaryChildren(boundaryContainer, desiredBlockContainers);
            changed = true;
        }
        if (!isProjectionBoundaryAtPosition(boundaryContainer, group.position.boundary)) {
            beforeLayoutChange();
            moveProjectionBoundaryToPosition(doc, boundaryContainer, group.position.boundary);
            // Splitting inline ancestors changes the neighbors of other stored
            // paragraph boundaries; the next commit must index that new tree.
            if (group.position.boundary.inlineBoundaryNode) invalidateRenderedMessageIndex(root);
            if (group.position.surface) renderedIndex.invalidatePreformattedDomPositions(group.position.surface);
            changed = true;
        }
        for (const entry of desiredEntries) {
            traceProjection(root, entry.block, 'committed');
            rememberProjectionBlockPlacement(
                entry.container,
                entry.block,
                renderedIndex,
                group.position.boundary.key,
            );
        }
    }

    return changed;
}

function normalizeProjectionBlocks(blocks) {
    const normalized = [];

    for (const block of blocks) {
        const anchor = requireProjectionAnchor(block.projectionAnchor);
        const order = requireProjectionOrder(block.order);

        if (Array.isArray(block?.drawingBlocks) && block.drawingBlocks.length > 0) {
            const drawingBlocks = block.drawingBlocks;
            const units = drawingBlocks.map((drawingBlock, localIndex) => ({
                promptInput: drawingBlockToPromptInput(drawingBlock),
                localIndex,
                slotKey: createDrawingBlockArtifactSlotKey(drawingBlock),
            }));
            normalized.push(createNormalizedProjectionBlock({
                key: createStructuredProjectionBlockKey(block),
                order,
                sequence: normalized.length,
                anchor,
                units,
            }));
            continue;
        }

        const text = block.text;
        const matches = collectImageMatches(text);
        if (matches.length === 0) throw new Error('源码图片组没有完整的图片指令');
        if (!Array.isArray(block.artifactSlotKeys) || block.artifactSlotKeys.length !== matches.length
            || block.artifactSlotKeys.some(key => typeof key !== 'string' || !key)) {
            throw new TypeError('源码图片组的每张图片必须有对应的稳定槽位');
        }

        normalized.push(createNormalizedProjectionBlock({
            key: createProjectionBlockKey(block, text, anchor),
            order,
            sequence: normalized.length,
            anchor,
            units: matches.map((match, localIndex) => ({
                body: match.body,
                promptError: String(block.promptError || ''),
                localIndex,
                slotKey: block.artifactSlotKeys[localIndex],
            })),
        }));
    }

    return normalized;
}

function createNormalizedProjectionBlock(block) {
    return {
        ...block,
        // This comparison is local to the existing DOM node, never persisted.
        placementSignature: JSON.stringify([
            block.key,
            block.order,
            block.sequence,
            block.anchor,
        ]),
    };
}

function createStructuredProjectionBlockKey(block) {
    if (typeof block.groupId !== 'string' || !block.groupId) throw new TypeError('结构化图片组缺少 groupId');
    return `async-group:${block.groupId}`;
}

function createProjectionBlockKey(block, text, anchor) {
    return `async:${anchor.id}:${block.order}:${block.jobId}:${stableId(`${text}\u0000${block.promptError || ''}`)}`;
}

function collectProjectionBlockContainers(root) {
    const containers = new Map();
    for (const container of root.querySelectorAll?.(`[${PROJECTION_BLOCK_CONTAINER_ATTR}]`) || []) {
        const key = container.getAttribute?.(PROJECTION_BLOCK_CONTAINER_ATTR)
            || container.dataset?.memorytableAsyncProjectionBlockContainer;
        if (key && !containers.has(key)) containers.set(key, container);
    }
    return containers;
}

function reconcileExistingProjectionHistoryPresentation(root, container, block, adapters, context) {
    const messageObj = context.messageObj || null;
    const revision = getChatImageHistoryPresentationRevision();
    const previousState = projectionHistoryPresentationState.get(container);
    if (previousState?.revision === revision && previousState.messageObj === messageObj) return;

    const wrappers = collectProjectionJobWrappers(container);
    const unitsBySlot = new Map(block.units.map(unit => [unit.slotKey, unit]));
    let fullyReconciled = true;
    for (const wrapper of wrappers) {
        const slotKey = String(wrapper?.dataset?.memorytableArtifactSlot || '').trim();
        const unit = unitsBySlot.get(slotKey);
        if (!unit) throw new Error(`图片容器缺少对应的稳定槽位：${slotKey}`);
        if (wrapper.dataset.memorytableProjectionError === 'true') continue;

        let job;
        try {
            job = adapters.getOrCreateImageJob?.(unit.promptInput || unit.body, {
                slotKey: unit.slotKey,
                messageObj,
            });
        } catch (error) {
            fullyReconciled = false;
            console.error('[MemoryTable][NovelAI] 历史图片展示策略恢复 job 失败:', error);
            continue;
        }
        if (!job) {
            fullyReconciled = false;
            continue;
        }

        const currentLocalIndex = unit.localIndex;
        const inlineKey = adapters.getInlineJobKey?.(root, job, currentLocalIndex);
        if (inlineKey) wrapper.dataset.memorytableInlineKey = inlineKey;
        wrapper.dataset.memorytableAsyncProjectionIndex = String(currentLocalIndex);
        wrapper.dataset.memorytableArtifactSlot = unit.slotKey;

        const artifactBinding = messageObj
            ? { messageObj, slotKey: unit.slotKey }
            : undefined;
        const historyPresentation = stampChatImageHistoryWrapper(wrapper, messageObj, unit.slotKey);
        adapters.renderJobIntoWrapper?.(wrapper, job);
        if (historyPresentation.allowAutomaticRestore) {
            scheduleProjectionArtifactRestore(adapters, job, artifactBinding);
        }
    }

    if (fullyReconciled) {
        projectionHistoryPresentationState.set(container, { revision, messageObj });
    } else {
        projectionHistoryPresentationState.delete(container);
    }
}

function collectProjectionJobWrappers(container) {
    return [...container.querySelectorAll('.memorytable-nai-wrapper')];
}

function createProjectionBlockContainer(root, block, adapters, context) {
    const doc = root.ownerDocument || document;
    const wrappers = [];

    for (const unit of block.units) {
        let job;
        try {
            if (unit.promptError) throw new Error(unit.promptError);
            job = adapters.getOrCreateImageJob?.(unit.promptInput || unit.body, {
                slotKey: unit.slotKey,
                messageObj: context.messageObj || null,
            });
        } catch (error) {
            const wrapper = createProjectionErrorWrapper(doc, block, unit, error, adapters);
            if (wrapper) wrappers.push(wrapper);
            continue;
        }
        if (!job) continue;

        const artifactBinding = context.messageObj
            ? { messageObj: context.messageObj, slotKey: unit.slotKey }
            : undefined;

        const inlineKey = adapters.getInlineJobKey?.(root, job, unit.localIndex);
        if (!inlineKey) continue;

        const wrapper = adapters.takeDetachedJobWrapper?.(inlineKey) || adapters.createJobWrapper?.(doc, job);
        if (!wrapper) continue;

        wrapper.dataset.memorytableInlineKey = inlineKey;
        wrapper.dataset.memorytableArtifactSlot = unit.slotKey;
        wrapper.dataset.memorytableAsyncProjectionBlock = block.key;
        wrapper.dataset.memorytableAsyncProjectionIndex = String(unit.localIndex);
        const historyPresentation = stampChatImageHistoryWrapper(
            wrapper,
            context.messageObj || null,
            unit.slotKey,
        );
        adapters.renderJobIntoWrapper?.(wrapper, job);
        if (historyPresentation.allowAutomaticRestore) {
            scheduleProjectionArtifactRestore(adapters, job, artifactBinding);
        }
        wrappers.push(wrapper);
    }

    if (wrappers.length === 0) return null;

    const container = doc.createElement('span');
    container.className = 'memorytable-async-projection-block-container';
    container.setAttribute(PROJECTION_BLOCK_CONTAINER_ATTR, block.key);
    container.appendChild(createSegmentSentinel(doc, block));
    container.appendChild(createProjectionBreak(doc));
    container.appendChild(createProjectionBreak(doc));
    for (const wrapper of wrappers) {
        container.appendChild(wrapper);
        container.appendChild(createProjectionBreak(doc));
    }

    return container;
}

function scheduleProjectionArtifactRestore(adapters, job, artifactBinding) {
    if (
        !job
        || !artifactBinding
        || typeof adapters.restoreImageJobArtifact !== 'function'
        || job.promise
        || job.status !== 'idle'
        || job.artifactMissing === true
        || pendingProjectionArtifactRestores.has(job)
    ) {
        return;
    }

    let restoreResult;
    try {
        // Projection may hydrate an already-persisted artifact, but it never
        // creates or starts a paid generation task. Source intents, async
        // DrawingBlocks and user actions own starts; DOM fallback never does.
        restoreResult = adapters.restoreImageJobArtifact(job, { artifactBinding });
    } catch (error) {
        console.error('[MemoryTable][NovelAI] 图片投影恢复已有产物失败:', error);
        return;
    }
    if (!restoreResult || typeof restoreResult.then !== 'function') return;

    const completion = Promise.resolve(restoreResult)
        .catch(error => {
            console.error('[MemoryTable][NovelAI] 图片投影恢复已有产物失败:', error);
            return false;
        })
        .finally(() => {
            if (pendingProjectionArtifactRestores.get(job) === completion) {
                pendingProjectionArtifactRestores.delete(job);
            }
        });
    pendingProjectionArtifactRestores.set(job, completion);
}

function createProjectionErrorWrapper(doc, block, unit, error, adapters) {
    if (typeof adapters.createImagePromptErrorWrapper !== 'function') return null;
    const prompt = unit.promptInput ? serializeImagePromptFields(unit.promptInput) : unit.body;
    const id = `projection_error_${stableId(`${block.key}:${unit.localIndex}:${prompt}:${error?.message || ''}`)}`;
    const inlineKey = `${block.key}:error:${unit.localIndex}`;
    const wrapper = adapters.takeDetachedJobWrapper?.(inlineKey)
        || adapters.createImagePromptErrorWrapper(doc, {
            id,
            prompt,
            error,
        });
    if (!wrapper) return null;
    wrapper.dataset.memorytableInlineKey = inlineKey;
    wrapper.dataset.memorytableProjectionError = 'true';
    wrapper.dataset.memorytableArtifactSlot = unit.slotKey;
    wrapper.dataset.memorytableAsyncProjectionBlock = block.key;
    wrapper.dataset.memorytableAsyncProjectionIndex = String(unit.localIndex);
    return wrapper;
}

function createSegmentSentinel(doc, block) {
    const sentinel = doc.createElement('span');
    sentinel.className = 'memorytable-segment-anchor';
    sentinel.setAttribute(SEGMENT_ANCHOR_ATTR, `${block.anchor.id}:${block.key}`);
    sentinel.setAttribute('aria-hidden', 'true');
    return sentinel;
}

function createProjectionBreak(doc) {
    const br = doc.createElement('br');
    br.className = 'memorytable-async-projection-separator';
    return br;
}

function getProjectionPositionOrder(position) {
    const segmentDocumentOrder = Number(position?.segment?.documentOrder);
    if (Number.isFinite(segmentDocumentOrder) && segmentDocumentOrder >= 0) {
        return segmentDocumentOrder * 1_000_000;
    }
    return Number(position?.boundary?.order ?? position?.segment?.order ?? 0) || 0;
}

function requireProjectionOrder(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('图片组顺序必须是非负整数');
    return value;
}
