/**
 * Persisted, swipe-scoped image projection groups.
 *
 * This module is deliberately limited to plain-data validation/cloning and
 * message metadata ownership. It must stay independent from the image runtime,
 * NovelAI, DOM APIs, and async session implementation so core projection code
 * can read persisted groups without expanding the startup dependency graph.
 *
 * @module core/imageProjectionGroupState
 */

import { createProjectionGroup, cloneProjectionGroup, preserveTokenPatchPlacement, clonePlainObject, clonePlainArray, cloneTokenPatches, projectionGroupStatesEqual, cloneProjectionGroupState } from './projectionGroupSchema.js';
import { createNaturalSegmentRegistry, createNaturalSegmentProjectionAnchor } from '../../message/model/naturalSegmentRegistry.js';
import { isSameOrExtendedTerminalSegment, projectionAnchorMatchesSegment, reconcileProjectionGroupsForSource, reconcileTokenPatchesForSource } from './projectionGroupReconcile.js';
import { rebindSegmentProjectionAnchor } from './segmentAnchoredProjection.js';
import { ensureActiveMessageBranchId, getActiveSwipeInfo, ensureExtra, getMessageSourceHash } from '../../message/model/messageSwipeState.js';

export const IMAGE_PROJECTION_GROUPS_KEY = 'memorytable_image_projection_groups';

const IMAGE_PROJECTION_GROUPS_VERSION = 3;

export function createImageProjectionGroups(blocks = []) {
    if (!Array.isArray(blocks)) {
        throw new TypeError('Image projection groups require a block array');
    }
    return blocks.map(createProjectionGroup);
}

export function mergeImageProjectionGroups(...groupLists) {
    const result = [];
    const indexesById = new Map();
    for (const groups of groupLists) {
        for (const normalized of createImageProjectionGroups(groups)) {
            const existingIndex = indexesById.get(normalized.groupId);
            if (existingIndex === undefined) {
                indexesById.set(normalized.groupId, result.length);
                result.push(normalized);
            } else {
                result[existingIndex] = normalized;
            }
        }
    }
    return result;
}

/**
 * Rebinds groups from an existing continue prefix to the corresponding natural
 * segment in the extended full source. This matters when continue appends text
 * directly to the prefix's last paragraph: SillyTavern renders one expanded
 * paragraph, so the old shorter anchor no longer exists in the DOM.
 *
 * Group and image identities remain unchanged. Only the group's source anchor
 * is rebased; an image carries no second copy of that placement.
 */
export function rebaseImageProjectionGroupsForSourceExtension(groups, {
    previousSourceText = '',
    nextSourceText = '',
} = {}) {
    const previousSource = String(previousSourceText ?? '');
    const nextSource = String(nextSourceText ?? '');
    const normalizedGroups = createImageProjectionGroups(groups);
    if (!normalizedGroups.length || !previousSource || nextSource === previousSource || !nextSource.startsWith(previousSource)) {
        return normalizedGroups;
    }

    const previousRegistry = createNaturalSegmentRegistry(previousSource);
    const nextRegistry = createNaturalSegmentRegistry(nextSource);
    const terminalSegment = previousRegistry.segments.at(-1) || null;
    if (!terminalSegment || terminalSegment.end !== previousSource.length) {
        return normalizedGroups;
    }

    const extendedSegment = nextRegistry.getByOrdinal(terminalSegment.ordinal);
    if (!isSameOrExtendedTerminalSegment(terminalSegment, extendedSegment)) {
        return normalizedGroups;
    }

    return normalizedGroups.map(group => {
        if (!projectionAnchorMatchesSegment(group.projectionAnchor, terminalSegment)) return group;
        if (
            extendedSegment.start === terminalSegment.start
            && extendedSegment.end === terminalSegment.end
            && extendedSegment.text === terminalSegment.text
        ) {
            return group;
        }

        const projectionAnchor = createNaturalSegmentProjectionAnchor(
            nextRegistry,
            extendedSegment,
            { segmentId: group.projectionAnchor.segmentId },
        );
        return cloneProjectionGroup({
            ...group,
            groupId: group.groupId,
            projectionAnchor: preserveTokenPatchPlacement(
                projectionAnchor,
                group.projectionAnchor,
            ),
        }, 0);
    });
}

export function reconcileImageProjectionGroupsForSourceTransition(groups, {
    previousSourceText = '',
    nextSourceText = '',
} = {}) {
    const previousSource = String(previousSourceText ?? '');
    const nextSource = String(nextSourceText ?? '');
    const normalizedGroups = createImageProjectionGroups(groups);
    if (!nextSource || previousSource === nextSource) return normalizedGroups;

    const reconciled = [];
    for (const group of normalizedGroups) {
        const reboundAnchor = rebindSegmentProjectionAnchor(group.projectionAnchor, {
            previousSourceText: previousSource,
            nextSourceText: nextSource,
            segmentId: group.projectionAnchor.segmentId,
        });
        if (!reboundAnchor) continue;
        const projectionAnchor = group.projectionAnchor?.tokenPatchId
            && reboundAnchor.sourceText === group.projectionAnchor.sourceText
            ? preserveTokenPatchPlacement(reboundAnchor, group.projectionAnchor)
            : reboundAnchor;
        reconciled.push(cloneProjectionGroup({
            ...group,
            groupId: group.groupId,
            projectionAnchor,
        }, reconciled.length));
    }
    return reconciled;
}

export function projectionGroupsToBlocks(groups = []) {
    return groups.map(normalized => {
        const block = {
            groupId: normalized.groupId,
            jobId: normalized.jobId,
            order: normalized.order,
            anchorSegmentId: normalized.projectionAnchor.segmentId,
            anchorStart: normalized.projectionAnchor.sourceStart,
            anchorEnd: normalized.projectionAnchor.sourceEnd,
            projectionAnchor: clonePlainObject(normalized.projectionAnchor),
        };
        if (normalized.drawingBlocks.length > 0) {
            block.drawingBlocks = clonePlainArray(normalized.drawingBlocks);
        } else {
            block.text = normalized.text;
            block.promptError = normalized.promptError;
            block.artifactSlotKeys = [...normalized.artifactSlotKeys];
        }
        return block;
    });
}

export function writeImageProjectionGroups(messageObj, groups, {
    sourceText = '',
    tokenPatches = [],
} = {}) {
    if (!messageObj || typeof messageObj !== 'object') {
        throw new TypeError('Image projection groups require a message object');
    }

    const normalizedGroups = createImageProjectionGroups(groups);
    const state = {
        version: IMAGE_PROJECTION_GROUPS_VERSION,
        sourceRevision: createSourceRevision(messageObj, sourceText),
        groups: normalizedGroups,
        tokenPatches: cloneTokenPatches(tokenPatches),
    };
    ensureActiveMessageBranchId(messageObj);
    const extras = getProjectionGroupExtras(messageObj, true);
    const changed = extras.some(extra => {
        const current = readProjectionGroupState(extra?.[IMAGE_PROJECTION_GROUPS_KEY]);
        return !current || !projectionGroupStatesEqual(current, state);
    });
    if (!changed) return false;
    for (const extra of extras) {
        extra[IMAGE_PROJECTION_GROUPS_KEY] = cloneProjectionGroupState(state);
    }
    return true;
}

export function readImageProjectionGroups(messageObj, { sourceText = '' } = {}) {
    return readImageProjectionGroupState(messageObj, { sourceText })?.groups || [];
}

export function readImageProjectionGroupState(messageObj, { sourceText = '' } = {}) {
    const state = readProjectionGroupState(
        getProjectionGroupAuthorityExtra(messageObj, false)?.[IMAGE_PROJECTION_GROUPS_KEY],
    );
    if (!state) return null;
    const source = String(sourceText ?? '');
    // For a growing reply only the old prefix can match the saved revision.
    const savedLength = Number(state.sourceRevision.split(':')[1]);
    const matches = source.length >= savedLength
        && createSourceRevision(messageObj, source.slice(0, savedLength)) === state.sourceRevision;
    const sourceRevisionMatches = matches && source.length === savedLength;
    const appendOnlyExtension = matches && source.length > savedLength;
    const groups = sourceRevisionMatches
        ? state.groups
        : reconcileProjectionGroupsForSource(state.groups, source, { appendOnlyExtension });
    const tokenPatches = sourceRevisionMatches
        ? state.tokenPatches
        : reconcileTokenPatchesForSource(state.tokenPatches, source, { appendOnlyExtension });
    return {
        version: state.version,
        sourceRevision: state.sourceRevision,
        sourceRevisionMatches,
        groups,
        tokenPatches,
    };
}

export function clearImageProjectionGroups(messageObj) {
    if (!messageObj || typeof messageObj !== 'object') return false;
    let changed = false;
    for (const extra of getProjectionGroupExtras(messageObj, false)) {
        if (!extra || !Object.hasOwn(extra, IMAGE_PROJECTION_GROUPS_KEY)) continue;
        delete extra[IMAGE_PROJECTION_GROUPS_KEY];
        changed = true;
    }
    return changed;
}

function readProjectionGroupState(value) {
    if (value === undefined) return null;
    if (
        !value
        || typeof value !== 'object'
        || Array.isArray(value)
        || value.version !== IMAGE_PROJECTION_GROUPS_VERSION
        || typeof value.sourceRevision !== 'string'
        || !/^projection-source:(0|[1-9]\d*):[a-f\d]{64}$/.test(value.sourceRevision)
        || !Array.isArray(value.groups)
        || !Array.isArray(value.tokenPatches)
    ) {
        throw new TypeError('图片投影状态不符合当前契约');
    }

    return {
        version: IMAGE_PROJECTION_GROUPS_VERSION,
        sourceRevision: value.sourceRevision,
        groups: value.groups.map((group, index) => cloneProjectionGroup(group, index)),
        tokenPatches: cloneTokenPatches(value.tokenPatches),
    };
}

function createSourceRevision(messageObj, sourceText) {
    const source = String(sourceText ?? '');
    const hash = getMessageSourceHash(messageObj, source);
    return `projection-source:${source.length}:${hash}`;
}

function getProjectionGroupAuthorityExtra(messageObj, create) {
    if (!messageObj || typeof messageObj !== 'object') return null;
    const activeSwipeInfo = getActiveSwipeInfo(messageObj);
    if (activeSwipeInfo) {
        return create ? ensureExtra(activeSwipeInfo) : activeSwipeInfo.extra;
    }
    return create ? ensureExtra(messageObj) : messageObj.extra;
}

function getProjectionGroupExtras(messageObj, create) {
    if (!messageObj || typeof messageObj !== 'object') return [];
    const authorityExtra = getProjectionGroupAuthorityExtra(messageObj, create);
    const liveExtra = create ? ensureExtra(messageObj) : messageObj.extra;
    return [...new Set([authorityExtra, liveExtra].filter(Boolean))];
}
