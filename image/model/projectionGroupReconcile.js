import { createNaturalSegmentRegistry, createNaturalSegmentProjectionAnchor } from '../../message/model/naturalSegmentRegistry.js';
import { cloneProjectionGroup, preserveTokenPatchPlacement, clonePlainObject } from './projectionGroupSchema.js';

export function reconcileProjectionGroupsForSource(groups, sourceText, { appendOnlyExtension = false } = {}) {
    const registry = createNaturalSegmentRegistry(sourceText);
    const reconciled = [];
    for (const group of groups) {
        const anchor = group.projectionAnchor;
        if (anchor?.type === 'message-start') {
            reconciled.push(cloneProjectionGroup({
                ...group,
                groupId: group.groupId,
                projectionAnchor: anchor,
            }, reconciled.length));
            continue;
        }
        const segment = resolveAnchoredSourceSegment(registry, anchor, { appendOnlyExtension });
        if (!segment) continue;
        const projectionAnchor = createNaturalSegmentProjectionAnchor(registry, segment, {
            segmentId: group.projectionAnchor.segmentId,
        });
        reconciled.push(cloneProjectionGroup({
            ...group,
            groupId: group.groupId,
            projectionAnchor: preserveTokenPatchPlacement(projectionAnchor, anchor),
        }, reconciled.length));
    }
    return reconciled;
}

export function reconcileTokenPatchesForSource(patches, sourceText, { appendOnlyExtension = false } = {}) {
    const reconciled = [];
    for (const patch of patches) {
        const source = String(patch?.sourceText ?? '');
        if (!source) continue;
        const matches = findAllTextOccurrences(sourceText, source);
        const start = resolveAnchoredOccurrence(matches, sourceText, source, patch.anchor, {
            appendOnlyExtension,
        });
        if (!Number.isInteger(start)) continue;
        reconciled.push({
            ...patch,
            sourceStart: start,
            sourceEnd: start + source.length,
            anchor: {
                ...(patch.anchor === undefined ? {} : clonePlainObject(patch.anchor)),
                occurrence: matches.indexOf(start),
                sourceMatchCount: matches.length,
                beforeContext: sourceText.slice(Math.max(0, start - 48), start),
                afterContext: sourceText.slice(start + source.length, start + source.length + 48),
            },
        });
    }
    return reconciled;
}

function resolveAnchoredSourceSegment(registry, anchor, { appendOnlyExtension }) {
    const segment = resolveCandidateSourceSegment(registry, anchor, { appendOnlyExtension });
    if (!segment || !anchor.preformattedSurface) return segment;
    const block = registry.preformattedBlocks[anchor.preformattedSurface.ordinal - 1];
    return block && segment.start >= block.sourceStart && segment.end <= block.sourceEnd
        ? segment
        : null;
}

function resolveCandidateSourceSegment(registry, anchor, { appendOnlyExtension }) {
    const { sourceText, sourceMatchCount, occurrence, segmentOrdinal } = anchor;

    // Under a proven append-only extension, every completed earlier segment
    // keeps its exact source coordinates. Resolve that authoritative fast path
    // before any duplicate/context search; terminal same-paragraph continue
    // groups still fall through to the dedicated rebase path.
    if (appendOnlyExtension) {
        const exactSegment = registry.findByExactRange(anchor.sourceStart, anchor.sourceEnd);
        if (exactSegment?.text === sourceText) return exactSegment;
    }

    const matches = registry.findTextMatches(sourceText);
    if (matches.length === 0) return null;
    const contextual = matches.filter(segment => sourceSegmentContextMatches(registry.source, segment, anchor));
    const ordinalSegment = registry.getByOrdinal(segmentOrdinal);
    if (ordinalSegment?.text === sourceText) {
        const ordinalOccurrence = matches.indexOf(ordinalSegment);
        const cardinalityStable = (
                matches.length === sourceMatchCount
                || (appendOnlyExtension && matches.length >= sourceMatchCount)
            );
        if (
            matches.length === 1
            && sourceMatchCount === 1
        ) {
            return ordinalSegment;
        }
        if (contextual.length === 1 && contextual[0] === ordinalSegment) {
            return ordinalSegment;
        }
        if (
            cardinalityStable
            && ordinalOccurrence === occurrence
        ) {
            return ordinalSegment;
        }
    }

    if (contextual.length === 1) return contextual[0];

    if (matches.length === 1 && sourceMatchCount === 1) {
        return matches[0];
    }

    if (occurrence >= matches.length) return null;
    if (matches.length < sourceMatchCount || (!appendOnlyExtension && matches.length !== sourceMatchCount)) {
        return null;
    }
    return matches[occurrence];
}

function sourceSegmentContextMatches(source, segment, anchor) {
    const before = anchor.beforeContext;
    const after = anchor.afterContext;
    if (!before && !after) return false;
    return (!before || source.slice(Math.max(0, segment.start - before.length), segment.start) === before)
        && (!after || source.slice(segment.end, segment.end + after.length) === after);
}

function resolveAnchoredOccurrence(matches, fullText, sourceText, anchor = {}, {
    appendOnlyExtension = false,
} = {}) {
    if (matches.length === 0) return null;
    const sourceMatchCount = Number(anchor?.sourceMatchCount);
    if (matches.length === 1 && (!Number.isInteger(sourceMatchCount) || sourceMatchCount <= 1)) {
        return matches[0];
    }

    const before = String(anchor?.beforeContext ?? '');
    const after = String(anchor?.afterContext ?? '');
    const contextual = matches.filter(start => (
        (!before || fullText.slice(Math.max(0, start - before.length), start) === before)
        && (!after || fullText.slice(start + sourceText.length, start + sourceText.length + after.length) === after)
    ));
    if ((before || after) && contextual.length === 1) return contextual[0];

    const occurrence = Number(anchor?.occurrence);
    if (!Number.isInteger(occurrence) || occurrence < 0 || occurrence >= matches.length) return null;
    if (
        Number.isInteger(sourceMatchCount)
        && (matches.length < sourceMatchCount || (!appendOnlyExtension && matches.length !== sourceMatchCount))
    ) {
        return null;
    }
    return matches[occurrence];
}

function findAllTextOccurrences(text, needle) {
    const matches = [];
    if (!needle) return matches;
    let cursor = 0;
    while (cursor <= text.length - needle.length) {
        const index = text.indexOf(needle, cursor);
        if (index < 0) break;
        matches.push(index);
        cursor = index + Math.max(1, needle.length);
    }
    return matches;
}

export function isSameOrExtendedTerminalSegment(previousSegment, nextSegment) {
    if (!nextSegment || nextSegment.start !== previousSegment.start) return false;
    if (nextSegment.text.startsWith(previousSegment.text) && nextSegment.end >= previousSegment.end) {
        return true;
    }
    // A prefix ending in CR can be completed by an initial LF from the suffix.
    return previousSegment.text.endsWith('\r')
        && nextSegment.text === previousSegment.text.slice(0, -1)
        && nextSegment.end === previousSegment.end - 1;
}

export function projectionAnchorMatchesSegment(anchor, segment) {
    return anchor.segmentOrdinal === segment.ordinal
        && anchor.sourceStart === segment.start
        && anchor.sourceEnd === segment.end
        && anchor.sourceText === segment.text;
}
