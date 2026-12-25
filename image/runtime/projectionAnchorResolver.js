import { RenderedMessageIndex, createRenderedMessageIndex, findStableBoundaryNode, normalizeComparableText } from '../../projection/renderedMessageIndex.js';
import { stableId } from '../../utils/stableId.js';

export function resolveProjectionAnchor(rootOrIndex, anchor, tokenPatches = []) {
    const renderedIndex = rootOrIndex instanceof RenderedMessageIndex
        ? rootOrIndex
        : createRenderedMessageIndex(rootOrIndex);
    if (anchor?.type === 'message-start') {
        return renderedIndex.messageStartBoundary
            ? { segment: null, boundary: renderedIndex.messageStartBoundary, matchKind: 'message-start' }
            : null;
    }
    if (anchor?.preformattedSurface) {
        const tokenPatchPosition = resolveTokenPatchProjectionPosition(renderedIndex, anchor);
        if (tokenPatchPosition) return tokenPatchPosition;
        const position = renderedIndex.resolvePreformattedPosition(anchor.preformattedSurface);
        if (position?.surface && position?.boundary) {
            return {
                segment: null,
                surface: position.surface,
                boundary: position.boundary,
                matchKind: position.boundary.kind?.startsWith('inside-preformatted')
                    ? 'preformatted-line'
                    : 'preformatted-surface',
            };
        }
        return null;
    }
    if (renderedIndex.segments.length === 0) return null;

    const rawSourceText = String(anchor?.sourceText ?? '');
    if (!rawSourceText) return null;
    if (anchor?.sourceHash && stableId(rawSourceText) !== String(anchor.sourceHash)) return null;
    const patchedSourceText = applyTokenPatchesToAnchorSource(rawSourceText, anchor, tokenPatches);
    const sources = patchedSourceText === rawSourceText ? [rawSourceText] : [patchedSourceText, rawSourceText];
    const candidates = uniqueNonEmptyStrings([...sources, ...sources.map(createConservativeRenderedCandidate)]);

    const matches = collectSegmentCandidateMatches(renderedIndex, candidates);
    if (matches.length === 0) return null;

    const sourceMatchCount = Number(anchor?.sourceMatchCount);
    const occurrence = Number(anchor?.occurrence);
    const ordinalSegment = getOrdinalAnchorSegment(renderedIndex, anchor);
    const ordinalMatchIndex = ordinalSegment
        ? matches.findIndex(match => match.segment === ordinalSegment)
        : -1;
    const uniqueStable = matches.length === 1
        && (!Number.isInteger(sourceMatchCount) || sourceMatchCount <= 1);
    const occurrenceStable = ordinalMatchIndex === occurrence
        && (!Number.isInteger(sourceMatchCount) || matches.length >= sourceMatchCount);
    if (ordinalMatchIndex >= 0 && (uniqueStable || occurrenceStable)) {
        return segmentPosition(matches[ordinalMatchIndex], 'segment-id');
    }

    // Only ambiguous or shifted ordinals need the surrounding paragraph text.
    const contextual = matches.filter(match => anchorContextMatches(renderedIndex, match.segment, anchor));
    if (contextual.length === 1) {
        return segmentPosition(contextual[0], contextual[0].segment === ordinalSegment ? 'segment-id' : 'context');
    }
    if (uniqueStable) return segmentPosition(matches[0], 'unique-segment');

    if (!Number.isInteger(occurrence) || occurrence < 0 || occurrence >= matches.length) return null;
    // An append-only stream may add matching segments after the anchored one.
    // Fewer rendered matches than the recorded source is unsafe; extra matches
    // after a stable occurrence are not.
    if (Number.isInteger(sourceMatchCount) && matches.length < sourceMatchCount) return null;

    return segmentPosition(matches[occurrence], 'stable-occurrence');
}

function segmentPosition({ segment, candidate }, matchKind) {
    return { segment, boundary: segment.boundary, candidate, matchKind };
}

function resolveTokenPatchProjectionPosition(renderedIndex, anchor) {
    const tokenPatchId = String(anchor?.tokenPatchId ?? '').trim();
    const root = renderedIndex?.root;
    if (!tokenPatchId || !root) return null;

    const patches = root.querySelectorAll?.('[data-memorytable-token-patch]') || [];
    let patchElement = null;
    for (const candidate of patches) {
        const candidateId = String(
            candidate?.getAttribute?.('data-memorytable-token-patch')
            ?? candidate?.dataset?.memorytableTokenPatch
            ?? candidate?.attribs?.['data-memorytable-token-patch']
            ?? '',
        );
        if (candidateId === tokenPatchId) {
            patchElement = candidate;
            break;
        }
    }
    if (!patchElement) return null;

    const parent = patchElement.parentNode || patchElement.parent || null;
    if (!parent) return null;
    const siblings = Array.from(parent.childNodes || parent.children || []);
    const patchIndex = siblings.indexOf(patchElement);
    if (patchIndex < 0) return null;

    const sourceOrder = Number(anchor?.tokenPatchSourceStart);
    const boundary = Object.freeze({
        container: parent,
        offset: patchIndex + 1,
        previousNode: patchElement,
        // A previously inserted image cannot serve as its own following neighbor.
        nextNode: findStableBoundaryNode(siblings, patchIndex + 1, 1),
        order: Number.isInteger(sourceOrder) && sourceOrder >= 0 ? sourceOrder : 0,
        kind: 'after-token-patch',
        key: `token-patch:${tokenPatchId}`,
    });
    return {
        segment: null,
        patchElement,
        boundary,
        matchKind: 'token-patch',
    };
}

function getOrdinalAnchorSegment(renderedIndex, anchor) {
    return renderedIndex.getSegmentByOrdinal(anchor?.segmentOrdinal)
        || renderedIndex.getSegmentById(anchor?.segmentId);
}

function collectSegmentCandidateMatches(renderedIndex, candidates) {
    const matchesBySegment = new Map();
    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
        const candidate = candidates[candidateIndex];
        for (const { segment, quality } of renderedIndex.findCandidateSegments(candidate)) {
            const previous = matchesBySegment.get(segment);
            if (
                !previous
                || quality > previous.quality
                || (quality === previous.quality && candidateIndex < previous.candidateIndex)
            ) {
                matchesBySegment.set(segment, { segment, candidate, quality, candidateIndex });
            }
        }
    }
    return [...matchesBySegment.values()].sort((left, right) => left.segment.order - right.segment.order);
}

function anchorContextMatches(renderedIndex, segment, anchor) {
    const rawBefore = String(anchor?.beforeContext ?? '');
    const rawAfter = String(anchor?.afterContext ?? '');
    if (!rawBefore && !rawAfter) return false;

    const actual = renderedIndex.getSemanticContext(segment, Math.max(rawBefore.length, rawAfter.length, 48));
    const beforeMatches = !rawBefore || contextSideMatches(actual.before, rawBefore, 'before');
    const afterMatches = !rawAfter || contextSideMatches(actual.after, rawAfter, 'after');
    return beforeMatches && afterMatches;
}

function contextSideMatches(actualValue, expectedValue, side) {
    const actual = normalizeComparableText(actualValue);
    const candidates = uniqueNonEmptyStrings([
        normalizeComparableText(expectedValue),
        normalizeComparableText(createConservativeRenderedCandidate(expectedValue)),
    ]);
    if (candidates.length === 0) return true;
    return candidates.some(candidate => side === 'before'
        ? actual.endsWith(candidate)
        : actual.startsWith(candidate));
}

function applyTokenPatchesToAnchorSource(sourceText, anchor, tokenPatches) {
    const start = Number(anchor?.sourceStart);
    const end = Number(anchor?.sourceEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Array.isArray(tokenPatches) || !tokenPatches.length) {
        return sourceText;
    }

    let output = sourceText;
    const patches = tokenPatches
        .filter(patch => Number(patch?.sourceStart) >= start && Number(patch?.sourceEnd) <= end)
        .sort((left, right) => Number(right.sourceStart) - Number(left.sourceStart));
    for (const patch of patches) {
        const localStart = Number(patch.sourceStart) - start;
        const localEnd = Number(patch.sourceEnd) - start;
        if (output.slice(localStart, localEnd) !== String(patch.sourceText ?? '')) continue;
        output = output.slice(0, localStart) + String(patch.replacementText ?? '') + output.slice(localEnd);
    }
    return output;
}

function createConservativeRenderedCandidate(sourceText) {
    const source = String(sourceText ?? '').trim();
    if (!source) return '';
    const candidate = source
        .replace(/<tableEdit\b[^>]*>[\s\S]*?<\/tableEdit>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+)/, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__|~~|`)([\s\S]*?)\1/g, '$2')
        .replace(/(^|[^\w])([*_])([^\n]+?)\2(?=$|[^\w])/g, '$1$3')
        .trim();
    return candidate.length >= 4 ? candidate : '';
}

export function requireProjectionAnchor(anchor) {
    if (!anchor || typeof anchor.id !== 'string' || !anchor.id
        || (anchor.type !== 'message-start' && anchor.type !== 'natural-segment')
        || (anchor.type === 'natural-segment' && (typeof anchor.sourceText !== 'string' || !anchor.sourceText))) {
        throw new TypeError('图片投影需要有效的源码锚点');
    }
    return anchor;
}

function uniqueNonEmptyStrings(values) {
    return [...new Set(values.map(value => String(value ?? '')).filter(Boolean))];
}
