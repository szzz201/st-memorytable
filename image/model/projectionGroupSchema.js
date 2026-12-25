import { cloneDrawingBlocks } from './drawingBlock.js';
import { stableId } from '../../utils/stableId.js';

/** Create a group once, assigning identity and resolving suffix-relative placement. */
export function createProjectionGroup(block, index) {
    const anchor = block?.projectionAnchor;
    if (!anchor) throw new TypeError('Image projection group requires projectionAnchor');
    return cloneProjectionGroup({
        groupId: block.groupId === undefined ? createProjectionGroupId({
            jobId: block.jobId, order: block.order, anchorSegmentId: anchor.segmentId,
            anchorStart: anchor.sourceStart, anchorEnd: anchor.sourceEnd,
        }) : block.groupId,
        jobId: block.jobId,
        order: block.order,
        drawingBlocks: block.drawingBlocks === undefined ? [] : block.drawingBlocks,
        text: block.text === undefined ? '' : block.text,
        promptError: block.promptError === undefined ? '' : block.promptError,
        artifactSlotKeys: block.artifactSlotKeys === undefined ? [] : block.artifactSlotKeys,
        projectionAnchor: anchor,
    }, index);
}

/** Read the current stored contract without creating missing identities or repairing fields. */
export function cloneProjectionGroup(value, index = 0) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`Image projection group #${index + 1} must be an object`);
    }

    const jobId = requireNonEmptyString(value.jobId, 'jobId');
    const order = requireNonNegativeInteger(value.order, 'order');
    const groupId = requireNonEmptyString(value.groupId, 'groupId');
    const projectionAnchor = cloneProjectionAnchor(value.projectionAnchor);

    const drawingBlocks = cloneDrawingBlocks(value.drawingBlocks);
    const text = requireString(value.text, 'text');
    const promptError = requireString(value.promptError, 'promptError');
    const artifactSlotKeys = cloneArtifactSlotKeys(value.artifactSlotKeys);
    if (drawingBlocks.length > 0 && (text || promptError || artifactSlotKeys.length)) {
        throw new TypeError('Image projection group cannot mix structured drawings and raw image text');
    }
    if (drawingBlocks.length === 0 && !text.trim()) {
        throw new TypeError('Image projection group requires drawingBlocks or raw image text');
    }
    if (drawingBlocks.length === 0 && artifactSlotKeys.length === 0) {
        throw new TypeError('Raw image projection group requires artifactSlotKeys');
    }

    return {
        groupId,
        jobId,
        order,
        drawingBlocks,
        text,
        promptError,
        artifactSlotKeys,
        projectionAnchor,
    };
}

function cloneProjectionAnchor(anchor) {
    if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
        throw new TypeError('Image projection group requires projectionAnchor');
    }
    const type = anchor.type;
    if (type !== 'natural-segment' && type !== 'message-start') {
        throw new TypeError(`Unsupported image projection anchor type: ${type || '(empty)'}`);
    }

    const sourceStart = requireNonNegativeInteger(
        anchor.sourceStart,
        'projectionAnchor.sourceStart',
    );
    const sourceEnd = requireNonNegativeInteger(
        anchor.sourceEnd,
        'projectionAnchor.sourceEnd',
    );
    if (sourceEnd < sourceStart) {
        throw new TypeError('projectionAnchor.sourceEnd must be >= sourceStart');
    }

    const normalized = {
        type,
        id: requireNonEmptyString(anchor.id, 'projectionAnchor.id'),
        segmentId: requireNonEmptyString(
            anchor.segmentId,
            'projectionAnchor.segmentId',
        ),
        segmentOrdinal: type === 'message-start' && anchor.segmentOrdinal === null ? null
            : requirePositiveInteger(anchor.segmentOrdinal, 'projectionAnchor.segmentOrdinal'),
        sourceStart,
        sourceEnd,
        sourceText: requireString(anchor.sourceText, 'projectionAnchor.sourceText'),
        sourceHash: requireString(anchor.sourceHash, 'projectionAnchor.sourceHash'),
        occurrence: requireNonNegativeInteger(anchor.occurrence, 'projectionAnchor.occurrence'),
        sourceMatchCount: requirePositiveInteger(
            anchor.sourceMatchCount,
            'projectionAnchor.sourceMatchCount',
        ),
        beforeContext: requireString(anchor.beforeContext, 'projectionAnchor.beforeContext'),
        afterContext: requireString(anchor.afterContext, 'projectionAnchor.afterContext'),
    };
    if (normalized.occurrence >= normalized.sourceMatchCount) throw new TypeError('projectionAnchor occurrence exceeds sourceMatchCount');
    if (type === 'message-start') {
        if (sourceStart !== 0 || sourceEnd !== 0 || normalized.segmentOrdinal !== null || normalized.sourceText !== ''
            || normalized.sourceHash !== '' || normalized.beforeContext !== '' || normalized.afterContext !== ''
            || normalized.occurrence !== 0 || normalized.sourceMatchCount !== 1) {
            throw new TypeError('message-start projectionAnchor must identify the start of the message');
        }
    } else if (!normalized.sourceText || normalized.sourceHash !== stableId(normalized.sourceText)) {
        throw new TypeError('projectionAnchor source identity does not match sourceText');
    }
    const preformattedSurface = clonePreformattedSurface(anchor.preformattedSurface);
    if (preformattedSurface) normalized.preformattedSurface = preformattedSurface;
    return attachTokenPatchPlacement(normalized, anchor);
}

function attachTokenPatchPlacement(normalizedAnchor, sourceAnchor) {
    if (sourceAnchor.tokenPatchId === undefined) {
        if (sourceAnchor.tokenPatchSourceStart !== undefined || sourceAnchor.tokenPatchSourceEnd !== undefined) {
            throw new TypeError('projectionAnchor token placement requires tokenPatchId');
        }
        return normalizedAnchor;
    }
    const tokenPatchId = requireNonEmptyString(sourceAnchor.tokenPatchId, 'projectionAnchor.tokenPatchId');
    const tokenPatchSourceStart = requireNonNegativeInteger(
        sourceAnchor?.tokenPatchSourceStart,
        'projectionAnchor.tokenPatchSourceStart',
    );
    const tokenPatchSourceEnd = requireNonNegativeInteger(
        sourceAnchor?.tokenPatchSourceEnd,
        'projectionAnchor.tokenPatchSourceEnd',
    );
    if (tokenPatchSourceEnd < tokenPatchSourceStart) {
        throw new TypeError('projectionAnchor.tokenPatchSourceEnd must be >= tokenPatchSourceStart');
    }
    return {
        ...normalizedAnchor,
        tokenPatchId,
        tokenPatchSourceStart,
        tokenPatchSourceEnd,
    };
}

export function preserveTokenPatchPlacement(nextAnchor, previousAnchor) {
    if (!nextAnchor || !previousAnchor?.tokenPatchId) return nextAnchor;
    return {
        ...nextAnchor,
        tokenPatchId: previousAnchor.tokenPatchId,
        tokenPatchSourceStart: previousAnchor.tokenPatchSourceStart,
        tokenPatchSourceEnd: previousAnchor.tokenPatchSourceEnd,
    };
}

function clonePreformattedSurface(value) {
    if (value === undefined) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError('projectionAnchor.preformattedSurface must be an object');
    }
    const type = requireNonEmptyString(
        value.type,
        'projectionAnchor.preformattedSurface.type',
    );
    if (type !== 'fenced-code-block') {
        throw new TypeError(`Unsupported preformatted projection surface type: ${type}`);
    }
    const ordinal = requirePositiveInteger(value.ordinal, 'projectionAnchor.preformattedSurface.ordinal');
    const fingerprint = value.fingerprint;
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) {
        throw new TypeError('projectionAnchor.preformattedSurface.fingerprint must be an object');
    }
    const sourceMatchCount = requireNonNegativeInteger(
        value.sourceMatchCount,
        'projectionAnchor.preformattedSurface.sourceMatchCount',
    );
    if (sourceMatchCount === 0) {
        throw new TypeError('projectionAnchor.preformattedSurface.sourceMatchCount must be positive');
    }
    const extendedStructuralFields = [
        'sourceClosedBlockCount',
        'sourceHasTrailingUnclosedBlock',
        'layoutOccurrence',
        'sourceLayoutMatchCount',
        'sourceClosedLayoutSequenceHash',
    ];
    const extendedStructuralFieldCount = extendedStructuralFields
        .filter(field => Object.hasOwn(value, field)).length;
    if (extendedStructuralFieldCount !== extendedStructuralFields.length) {
        throw new TypeError('projectionAnchor.preformattedSurface extended structural identity is incomplete');
    }
    const sourceBlockCount = requirePositiveInteger(value.sourceBlockCount, 'projectionAnchor.preformattedSurface.sourceBlockCount');
    const layoutFingerprint = clonePreformattedLayoutFingerprint(value.layoutFingerprint);
    const normalized = {
        type,
        ordinal,
        closed: requireBoolean(value.closed, 'projectionAnchor.preformattedSurface.closed'),
        fingerprint: {
            hash: requireNonEmptyString(
                fingerprint.hash,
                'projectionAnchor.preformattedSurface.fingerprint.hash',
            ),
            length: requireNonNegativeInteger(
                fingerprint.length,
                'projectionAnchor.preformattedSurface.fingerprint.length',
            ),
            prefix: requireString(fingerprint.prefix, 'projectionAnchor.preformattedSurface.fingerprint.prefix'),
            suffix: requireString(fingerprint.suffix, 'projectionAnchor.preformattedSurface.fingerprint.suffix'),
        },
        occurrence: requireNonNegativeInteger(
            value.occurrence,
            'projectionAnchor.preformattedSurface.occurrence',
        ),
        sourceMatchCount,
        sourceBlockCount,
        layoutFingerprint,
    };
    const sourceClosedBlockCount = requireNonNegativeInteger(
        value.sourceClosedBlockCount,
        'projectionAnchor.preformattedSurface.sourceClosedBlockCount',
    );
    const sourceHasTrailingUnclosedBlock = requireBoolean(value.sourceHasTrailingUnclosedBlock, 'projectionAnchor.preformattedSurface.sourceHasTrailingUnclosedBlock');
    const layoutOccurrence = requireNonNegativeInteger(
        value.layoutOccurrence,
        'projectionAnchor.preformattedSurface.layoutOccurrence',
    );
    const sourceLayoutMatchCount = requirePositiveInteger(value.sourceLayoutMatchCount, 'projectionAnchor.preformattedSurface.sourceLayoutMatchCount');
    if (layoutOccurrence >= sourceLayoutMatchCount) {
        throw new TypeError('projectionAnchor.preformattedSurface layout identity is invalid');
    }
    if (
        sourceClosedBlockCount > sourceBlockCount
        || sourceBlockCount !== sourceClosedBlockCount + (sourceHasTrailingUnclosedBlock ? 1 : 0)
    ) {
        throw new TypeError('projectionAnchor.preformattedSurface fenced block counts are inconsistent');
    }
    normalized.sourceClosedBlockCount = sourceClosedBlockCount;
    normalized.sourceHasTrailingUnclosedBlock = sourceHasTrailingUnclosedBlock;
    normalized.layoutOccurrence = layoutOccurrence;
    normalized.sourceLayoutMatchCount = sourceLayoutMatchCount;
    normalized.sourceClosedLayoutSequenceHash = requireNonEmptyString(
        value.sourceClosedLayoutSequenceHash,
        'projectionAnchor.preformattedSurface.sourceClosedLayoutSequenceHash',
    );
    const contentBoundary = clonePreformattedContentBoundary(value.contentBoundary);
    normalized.contentBoundary = contentBoundary;
    return normalized;
}

function clonePreformattedLayoutFingerprint(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError('projectionAnchor.preformattedSurface.layoutFingerprint must be an object');
    }
    const lineCount = requirePositiveInteger(value.lineCount, 'projectionAnchor.preformattedSurface.layoutFingerprint.lineCount');
    return {
        lineCount,
        blankLinePatternHash: requireNonEmptyString(
            value.blankLinePatternHash,
            'projectionAnchor.preformattedSurface.layoutFingerprint.blankLinePatternHash',
        ),
    };
}

function clonePreformattedContentBoundary(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError('projectionAnchor.preformattedSurface.contentBoundary must be an object');
    }
    const kind = requireNonEmptyString(
        value.kind,
        'projectionAnchor.preformattedSurface.contentBoundary.kind',
    );
    if (kind === 'content-start' || kind === 'content-end') {
        return { kind };
    }
    if (kind !== 'after-line') {
        throw new TypeError(`Unsupported preformatted content boundary kind: ${kind}`);
    }
    const lineOrdinal = requirePositiveInteger(value.lineOrdinal, 'projectionAnchor.preformattedSurface.contentBoundary.lineOrdinal');
    return { kind, lineOrdinal };
}

function createProjectionGroupId({ jobId, order, anchorSegmentId, anchorStart, anchorEnd }) {
    return `projection-group:${stableId([
        jobId,
        order,
        anchorSegmentId,
        anchorStart,
        anchorEnd,
    ].join(':'))}`;
}

export function projectionGroupStatesEqual(left, right) {
    return plainValuesEqual(left, right);
}

function plainValuesEqual(left, right) {
    if (Object.is(left, right)) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
        return left.every((item, index) => plainValuesEqual(item, right[index]));
    }
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;

    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(key => (
        Object.hasOwn(right, key)
        && plainValuesEqual(left[key], right[key])
    ));
}

export function cloneProjectionGroupState(state) {
    return {
        version: state.version,
        sourceRevision: state.sourceRevision,
        groups: clonePlainArray(state.groups),
        tokenPatches: clonePlainArray(state.tokenPatches),
    };
}

export function cloneTokenPatches(patches) {
    if (!Array.isArray(patches)) {
        throw new TypeError('Image projection group tokenPatches must be an array');
    }
    return patches.map((patch, index) => {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            throw new TypeError(`Image projection token patch #${index + 1} must be an object`);
        }
        const sourceStart = requireNonNegativeInteger(patch.sourceStart, 'tokenPatch.sourceStart');
        const sourceEnd = requireNonNegativeInteger(patch.sourceEnd, 'tokenPatch.sourceEnd');
        if (sourceEnd < sourceStart) {
            throw new TypeError('Image projection token patch sourceEnd must be >= sourceStart');
        }
        return {
            ...clonePlainObject(patch),
            id: requireNonEmptyString(patch.id, 'tokenPatch.id'),
            kind: requireNonEmptyString(patch.kind, 'tokenPatch.kind'),
            sourceStart,
            sourceEnd,
            sourceText: requireString(patch.sourceText, 'tokenPatch.sourceText'),
            replacementText: requireString(patch.replacementText, 'tokenPatch.replacementText'),
        };
    });
}

export function clonePlainArray(value) {
    if (!Array.isArray(value)) throw new TypeError('Image projection data requires an array');
    return value.map(item => clonePlainValue(item));
}

export function clonePlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Image projection data requires an object');
    return clonePlainValue(value);
}

function clonePlainValue(value) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return value;
    if (Array.isArray(value)) return value.map(item => clonePlainValue(item));
    if (typeof value !== 'object') {
        throw new TypeError('Image projection group data must contain only plain values');
    }

    const result = {};
    for (const [key, item] of Object.entries(value)) {
        result[key] = clonePlainValue(item);
    }
    return result;
}

function cloneArtifactSlotKeys(value) {
    if (!Array.isArray(value)) throw new TypeError('Image projection group artifactSlotKeys must be an array');
    return value.map(item => requireNonEmptyString(item, 'artifactSlotKeys item'));
}

function requireNonEmptyString(value, field) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Image projection group requires ${field}`);
    return value;
}

function requireString(value, field) {
    if (typeof value !== 'string') throw new TypeError(`Image projection group ${field} must be a string`);
    return value;
}

function requireBoolean(value, field) {
    if (typeof value !== 'boolean') throw new TypeError(`Image projection group ${field} must be a boolean`);
    return value;
}

function requireNonNegativeInteger(value, field) {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new TypeError(`Image projection group ${field} must be a non-negative integer`);
    }
    return value;
}

function requirePositiveInteger(value, field) {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(`Image projection group ${field} must be a positive integer`);
    }
    return value;
}
