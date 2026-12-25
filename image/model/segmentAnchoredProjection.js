/**
 * Builds and rebinds stable source-segment anchors for async drawing groups.
 *
 * The async worker owns transport-generated coordinates. Final committed text
 * may be rewritten by the host, so final persistence can rebind an already
 * completed anchor without re-running the async model or any image request.
 *
 * @module core/segmentAnchoredProjection
 */

import {
    createNaturalSegmentProjectionAnchor,
    createNaturalSegmentRegistry,
} from '../../message/model/naturalSegmentRegistry.js';
import {
    getSemanticLineLayoutFingerprintKey,
    semanticLineLayoutFingerprintMatches,
    semanticTextFingerprintMatches,
} from '../../message/model/semanticText.js';
import { stableId } from '../../utils/stableId.js';

export function createSegmentAnchoredProjectionBlocks(blocks, {
    generatedText = '',
    existingPrefix = '',
} = {}) {
    if (!Array.isArray(blocks)) throw new TypeError('段落投影需要图片组数组');
    const generated = String(generatedText ?? '');
    const prefix = String(existingPrefix ?? '');
    const fullSource = prefix + generated;
    const generatedRegistry = createNaturalSegmentRegistry(generated);
    const fullRegistry = createNaturalSegmentRegistry(fullSource);

    return blocks.map(block => {
        const segmentId = block.anchorSegmentId;
        const segment = generatedRegistry.getById(segmentId);
        const anchorStart = block.anchorStart;
        const anchorEnd = block.anchorEnd;
        if (
            !segment
            || !Number.isSafeInteger(anchorStart)
            || !Number.isSafeInteger(anchorEnd)
            || anchorStart !== segment.start
            || anchorEnd !== segment.end
            || generated.slice(anchorStart, anchorEnd) !== segment.text
        ) {
            throw new TypeError(`段落 ${segmentId} 的坐标与当前生成正文不一致`);
        }

        const localSourceStart = prefix.length + segment.start;
        const localSourceEnd = prefix.length + segment.end;
        const globalSegment = fullRegistry.findContainingRange(localSourceStart, localSourceEnd);
        const projectionAnchor = createNaturalSegmentProjectionAnchor(
            fullRegistry,
            globalSegment,
            { segmentId },
        );
        if (!projectionAnchor) throw new Error(`段落 ${segmentId} 无法映射到完整正文`);
        return {
            ...block,
            projectionAnchor,
        };
    });
}

export function rebindSegmentProjectionAnchor(anchor, {
    previousSourceText = '',
    nextSourceText = '',
    segmentId = anchor?.segmentId,
} = {}) {
    if (!anchor || typeof anchor !== 'object') return null;
    const previousSource = String(previousSourceText ?? '');
    const nextSource = String(nextSourceText ?? '');
    const id = String(segmentId ?? '').trim();
    if (!nextSource || !id) return null;
    if (anchor.type === 'message-start') {
        return Object.freeze({
            ...anchor,
            segmentId: id,
            sourceStart: 0,
            sourceEnd: 0,
            sourceText: '',
            sourceHash: '',
            beforeContext: '',
            afterContext: '',
        });
    }
    if (anchor.type !== 'natural-segment') return null;

    const nextRegistry = createNaturalSegmentRegistry(nextSource);
    const anchorSourceText = String(anchor.sourceText ?? '');
    if (
        !anchorSourceText
        || (anchor.sourceHash && stableId(anchorSourceText) !== String(anchor.sourceHash))
    ) {
        return null;
    }

    const exactSegment = nextRegistry.findByExactRange(anchor.sourceStart, anchor.sourceEnd);
    const appendOnlyExtension = Boolean(previousSource && nextSource.startsWith(previousSource));
    if (exactSegment?.text === anchorSourceText && (!anchor.preformattedSurface || appendOnlyExtension)) {
        return createNaturalSegmentProjectionAnchor(nextRegistry, exactSegment, { segmentId: id });
    }

    // A code anchor retains its code surface identity through source rewrites.
    if (anchor.preformattedSurface) {
        return rebindClosedPreformattedAnchor(anchor, { previousSource, nextRegistry, segmentId: id });
    }

    const directSegment = resolveDirectTargetSegment(nextRegistry, anchor, {
        appendOnlyExtension,
    });
    return directSegment
        ? createNaturalSegmentProjectionAnchor(nextRegistry, directSegment, { segmentId: id })
        : null;
}

function resolveDirectTargetSegment(registry, anchor, { appendOnlyExtension = false } = {}) {
    const sourceText = String(anchor?.sourceText ?? '');
    if (!sourceText || (anchor?.sourceHash && stableId(sourceText) !== String(anchor.sourceHash))) {
        return null;
    }

    const exactSegment = registry.findByExactRange(anchor?.sourceStart, anchor?.sourceEnd);
    if (exactSegment?.text === sourceText) return exactSegment;

    const matches = registry.findTextMatches(sourceText);
    if (matches.length === 0) return null;
    const contextual = matches.filter(segment => sourceSegmentContextMatches(registry.source, segment, anchor));
    const sourceMatchCount = Number(anchor?.sourceMatchCount);
    const occurrence = Number(anchor?.occurrence);
    const ordinal = Number(anchor?.segmentOrdinal);
    const ordinalSegment = registry.getByOrdinal(ordinal);
    if (ordinalSegment?.text === sourceText) {
        const ordinalOccurrence = matches.indexOf(ordinalSegment);
        const cardinalityStable = Number.isInteger(sourceMatchCount)
            && sourceMatchCount >= 0
            && (
                matches.length === sourceMatchCount
                || (appendOnlyExtension && matches.length >= sourceMatchCount)
            );
        if (matches.length === 1 && (!Number.isInteger(sourceMatchCount) || sourceMatchCount <= 1)) {
            return ordinalSegment;
        }
        if (contextual.length === 1 && contextual[0] === ordinalSegment) return ordinalSegment;
        if (
            cardinalityStable
            && Number.isInteger(occurrence)
            && occurrence >= 0
            && ordinalOccurrence === occurrence
        ) {
            return ordinalSegment;
        }
    }
    if (contextual.length === 1) return contextual[0];
    if (matches.length === 1 && (!Number.isInteger(sourceMatchCount) || sourceMatchCount <= 1)) {
        return matches[0];
    }
    if (!Number.isInteger(occurrence) || occurrence < 0 || occurrence >= matches.length) return null;
    if (
        Number.isInteger(sourceMatchCount)
        && (matches.length < sourceMatchCount || (!appendOnlyExtension && matches.length !== sourceMatchCount))
    ) {
        return null;
    }
    return matches[occurrence];
}

function rebindClosedPreformattedAnchor(anchor, {
    previousSource,
    nextRegistry,
    segmentId,
}) {
    if (!previousSource) return null;
    const previousRegistry = createNaturalSegmentRegistry(previousSource);
    const previousSegment = previousRegistry.findByExactRange(anchor.sourceStart, anchor.sourceEnd);
    if (!previousSegment || previousSegment.text !== anchor.sourceText) return null;

    // The paragraph may have been accepted while its fence was still open.
    // Derive the completed surface from the final transport at the same range.
    const descriptor = createNaturalSegmentProjectionAnchor(previousRegistry, previousSegment, {
        segmentId,
    }).preformattedSurface;
    if (
        !descriptor
        || descriptor.closed !== true
        || descriptor.ordinal !== anchor.preformattedSurface.ordinal
    ) {
        return null;
    }

    const targetBlock = nextRegistry.preformattedBlocks[descriptor.ordinal - 1];
    if (!targetBlock || targetBlock.closed !== true) return null;
    if (!sourceTransitionKeepsClosedStructure(nextRegistry, descriptor)) return null;
    if (!semanticLineLayoutFingerprintMatches(targetBlockContentText(targetBlock), descriptor.layoutFingerprint)) {
        return null;
    }

    if (!semanticTextFingerprintMatches(targetBlockContentText(targetBlock), descriptor.fingerprint)) {
        const matchingTargetLayouts = nextRegistry.preformattedBlocks
            .filter(block => block.closed === true)
            .filter(block => semanticLineLayoutFingerprintMatches(
                targetBlockContentText(block),
                descriptor.layoutFingerprint,
            ));
        if (descriptor.sourceLayoutMatchCount !== 1 || matchingTargetLayouts.length !== 1) return null;
    }

    const targetSegment = resolveTargetPreformattedSegment(nextRegistry, targetBlock, descriptor.contentBoundary);
    if (!targetSegment) return null;
    return createNaturalSegmentProjectionAnchor(nextRegistry, targetSegment, { segmentId });
}

function sourceTransitionKeepsClosedStructure(registry, descriptor) {
    const blocks = registry.preformattedBlocks;
    const closedBlocks = blocks.filter(block => block.closed === true);
    const closedCount = descriptor.sourceClosedBlockCount;
    const sourceBlockCount = descriptor.sourceBlockCount;
    const exactStructure = blocks.length === sourceBlockCount
        && closedBlocks.length === closedCount;
    const omittedTrailingUnclosed = descriptor.sourceHasTrailingUnclosedBlock === true
        && sourceBlockCount === closedCount + 1
        && blocks.length === closedCount
        && closedBlocks.length === closedCount;
    if (!exactStructure && !omittedTrailingUnclosed) return false;
    return createClosedLayoutSequenceHash(closedBlocks)
        === descriptor.sourceClosedLayoutSequenceHash;
}

function createClosedLayoutSequenceHash(blocks) {
    const keys = blocks.map(block => (
        getSemanticLineLayoutFingerprintKey(block.layoutFingerprint)
    ));
    if (keys.some(key => !key)) return '';
    return stableId(keys.join('\u001f'));
}

function targetBlockContentText(block) {
    return block.contentLines
        .map(line => `${line.text}${line.lineBreak}`)
        .join('');
}

function resolveTargetPreformattedSegment(registry, block, boundary) {
    if (!boundary) throw new TypeError('代码块投影缺少 contentBoundary');
    if (boundary.kind === 'content-end') {
        return registry.segments.find(segment => (
            segment.start >= block.contentEnd
            && segment.end <= block.sourceEnd
        )) || null;
    }
    if (boundary.kind === 'content-start') {
        return registry.segments.find(segment => (
            segment.start === block.sourceStart
            && segment.end <= block.contentStart
        )) || null;
    }
    if (boundary.kind !== 'after-line') return null;
    const lineOrdinal = Number(boundary.lineOrdinal);
    if (!Number.isInteger(lineOrdinal) || lineOrdinal <= 0) return null;
    const line = block.contentLines?.[lineOrdinal - 1];
    if (!line) return null;
    return registry.findByExactRange(line.sourceStart, line.sourceEnd);
}

function sourceSegmentContextMatches(source, segment, anchor) {
    const before = String(anchor?.beforeContext ?? '');
    const after = String(anchor?.afterContext ?? '');
    if (!before && !after) return false;
    return (!before || source.slice(Math.max(0, segment.start - before.length), segment.start) === before)
        && (!after || source.slice(segment.end, segment.end + after.length) === after);
}
