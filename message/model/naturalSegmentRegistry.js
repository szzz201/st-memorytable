/**
 * Pure natural-paragraph registry shared by async batching and projection state.
 *
 * Segmentation intentionally follows NaturalParagraphBatcher exactly: a
 * natural segment ends at LF (excluding a preceding CR), consecutive line
 * breaks are consumed as one boundary, blank segments are skipped, and a
 * non-empty unfinished tail is included for final projection.
 *
 * @module core/naturalSegmentRegistry
 */

import { stableId } from '../../utils/stableId.js';
import {
    createSemanticLineLayoutFingerprint,
    createSemanticTextFingerprint,
    getSemanticLineLayoutFingerprintKey,
    getSemanticTextFingerprintKey,
} from './semanticText.js';
import {
    stripAllBlockquotePrefixes,
    stripRequiredBlockquotePrefixes,
} from './markdownPresentation.js';

const DEFAULT_CONTEXT_LENGTH = 48;
const EMPTY_SEGMENT_MATCHES = Object.freeze([]);

const registryCache = new Map();
const REGISTRY_CACHE_MAX_ENTRIES = 4;
const REGISTRY_CACHE_MAX_CHARACTERS = 500000;
const REGISTRY_CACHE_MAX_SEGMENTS = 4000;
let cachedCharacters = 0;
let cachedSegments = 0;
let registryBuilds = 0;
let registryHits = 0;

export function clearNaturalSegmentRegistryCache() {
    registryCache.clear();
    cachedCharacters = 0;
    cachedSegments = 0;
}
export function getNaturalSegmentRegistryCacheStats() {
    return Object.freeze({ entries: registryCache.size, characters: cachedCharacters, segments: cachedSegments, builds: registryBuilds, hits: registryHits });
}

export function createNaturalSegmentRegistry(text) {
    const source = String(text ?? '');
    const existing = registryCache.get(source);
    if (existing) {
        registryCache.delete(source);
        registryCache.set(source, existing);
        registryHits++;
        return existing;
    }
    registryBuilds++;
    const registry = buildNaturalSegmentRegistry(source);
    if (source.length > REGISTRY_CACHE_MAX_CHARACTERS || registry.segments.length > REGISTRY_CACHE_MAX_SEGMENTS) return registry;
    registryCache.set(source, registry);
    cachedCharacters += source.length;
    cachedSegments += registry.segments.length;
    while (registryCache.size > REGISTRY_CACHE_MAX_ENTRIES || cachedCharacters > REGISTRY_CACHE_MAX_CHARACTERS || cachedSegments > REGISTRY_CACHE_MAX_SEGMENTS) {
        const oldest = registryCache.keys().next().value;
        const removed = registryCache.get(oldest);
        registryCache.delete(oldest);
        cachedCharacters -= oldest.length;
        cachedSegments -= removed.segments.length;
    }
    return registry;
}

function buildNaturalSegmentRegistry(text) {
    const source = String(text ?? '');
    const segments = [];
    const preformattedBlocks = collectFencedCodeBlocks(source);
    let segmentStart = 0;
    let scanIndex = 0;

    while (scanIndex < source.length) {
        const boundary = findNextNaturalSegmentBoundary(source, scanIndex);
        if (!boundary) break;
        appendSegment(segments, source, segmentStart, boundary.contentEnd);
        segmentStart = boundary.nextStart;
        scanIndex = boundary.nextStart;
    }

    appendSegment(segments, source, segmentStart, source.length);

    const frozenSegments = Object.freeze(segments);
    const segmentsById = new Map();
    const segmentsByEnd = new Map();
    const segmentsByText = new Map();
    const occurrenceByOrdinal = [];

    for (const segment of frozenSegments) {
        segmentsById.set(segment.id, segment);
        segmentsByEnd.set(segment.end, segment);
        let matches = segmentsByText.get(segment.text);
        if (!matches) {
            matches = [];
            segmentsByText.set(segment.text, matches);
        }
        occurrenceByOrdinal[segment.ordinal] = matches.length;
        matches.push(segment);
    }
    for (const matches of segmentsByText.values()) Object.freeze(matches);

    return Object.freeze({
        source,
        segments: frozenSegments,
        preformattedBlocks,
        getById(segmentId) {
            return segmentsById.get(String(segmentId ?? '')) || null;
        },
        getByOrdinal(ordinal) {
            const numeric = Number(ordinal);
            return Number.isInteger(numeric) && numeric > 0
                ? frozenSegments[numeric - 1] || null
                : null;
        },
        findByExactRange(start, end) {
            const segment = segmentsByEnd.get(Number(end));
            return segment?.start === Number(start) ? segment : null;
        },
        findContainingRange(start, end) {
            const segment = segmentsByEnd.get(Number(end));
            return segment && segment.start <= Number(start) ? segment : null;
        },
        getTextOccurrence(segmentOrOrdinal) {
            const ordinal = typeof segmentOrOrdinal === 'object'
                ? Number(segmentOrOrdinal?.ordinal)
                : Number(segmentOrOrdinal);
            return occurrenceByOrdinal[ordinal] ?? 0;
        },
        countTextMatches(segmentText) {
            return segmentsByText.get(String(segmentText ?? ''))?.length ?? 0;
        },
        findTextMatches(segmentText) {
            return segmentsByText.get(String(segmentText ?? '')) || EMPTY_SEGMENT_MATCHES;
        },
        findPreformattedBlockContainingRange(start, end) {
            const rangeStart = Number(start);
            const rangeEnd = Number(end);
            if (!Number.isInteger(rangeStart) || !Number.isInteger(rangeEnd)) return null;
            return preformattedBlocks.find(block => (
                block.sourceStart <= rangeStart
                && rangeEnd <= block.sourceEnd
            )) || null;
        },
    });
}

export function findNextNaturalSegmentBoundary(text, start = 0) {
    const source = String(text ?? '');
    const index = source.indexOf('\n', start);
    if (index < 0) return null;
    return Object.freeze({
        contentEnd: index > 0 && source[index - 1] === '\r' ? index - 1 : index,
        nextStart: consumeNaturalLineBreaks(source, index),
    });
}

function consumeNaturalLineBreaks(text, start = 0) {
    const source = String(text ?? '');
    let index = Math.max(0, Number(start) || 0);
    while (index < source.length) {
        if (source[index] === '\n') {
            index++;
            continue;
        }
        if (source[index] === '\r' && source[index + 1] === '\n') {
            index += 2;
            continue;
        }
        break;
    }
    return index;
}

export function createNaturalSegmentProjectionAnchor(registry, segment, {
    segmentId = segment?.id,
    contextLength = DEFAULT_CONTEXT_LENGTH,
} = {}) {
    if (!registry || typeof registry !== 'object' || !segment || typeof segment !== 'object') {
        return null;
    }

    const id = String(segmentId ?? '').trim();
    const sourceText = String(segment.text ?? '');
    const sourceStart = Number(segment.start);
    const sourceEnd = Number(segment.end);
    const segmentOrdinal = Number(segment.ordinal);
    if (
        !id
        || !sourceText
        || !Number.isInteger(sourceStart)
        || sourceStart < 0
        || !Number.isInteger(sourceEnd)
        || sourceEnd < sourceStart
        || !Number.isInteger(segmentOrdinal)
        || segmentOrdinal <= 0
        || registry.source.slice(sourceStart, sourceEnd) !== sourceText
    ) {
        return null;
    }

    const safeContextLength = Math.max(0, Number(contextLength) || 0);
    const sourceHash = stableId(sourceText);
    const preformattedBlock = registry.findPreformattedBlockContainingRange?.(sourceStart, sourceEnd);
    const anchor = {
        type: 'natural-segment',
        id: `segment:${id}:${sourceHash}`,
        segmentId: id,
        segmentOrdinal,
        sourceStart,
        sourceEnd,
        sourceText,
        sourceHash,
        occurrence: registry.getTextOccurrence(segment),
        sourceMatchCount: registry.countTextMatches(sourceText),
        beforeContext: registry.source.slice(
            Math.max(0, sourceStart - safeContextLength),
            sourceStart,
        ),
        afterContext: registry.source.slice(sourceEnd, sourceEnd + safeContextLength),
    };
    if (preformattedBlock) {
        anchor.preformattedSurface = createPreformattedProjectionSurface(preformattedBlock,
            createPreformattedContentBoundary(registry.source, preformattedBlock, segment));
    }
    return Object.freeze(anchor);
}

export function createPreformattedProjectionSurface(block, contentBoundary) {
    return Object.freeze({
        type: 'fenced-code-block', ordinal: block.ordinal, closed: block.closed,
        fingerprint: block.fingerprint, layoutFingerprint: block.layoutFingerprint,
        occurrence: block.occurrence, sourceMatchCount: block.sourceMatchCount,
        sourceBlockCount: block.sourceBlockCount, sourceClosedBlockCount: block.sourceClosedBlockCount,
        sourceHasTrailingUnclosedBlock: block.sourceHasTrailingUnclosedBlock,
        layoutOccurrence: block.layoutOccurrence, sourceLayoutMatchCount: block.sourceLayoutMatchCount,
        sourceClosedLayoutSequenceHash: block.sourceClosedLayoutSequenceHash,
        contentBoundary,
    });
}

function appendSegment(segments, source, start, end) {
    const text = source.slice(start, end);
    if (!text.trim()) return;
    const ordinal = segments.length + 1;
    segments.push(Object.freeze({
        id: `p${ordinal}`,
        ordinal,
        start,
        end,
        text,
    }));
}

function collectFencedCodeBlocks(source) {
    if (!source.includes('```') && !source.includes('~~~')) return Object.freeze([]);
    const blocks = [];
    let opening = null;

    for (const line of iterateSourceLines(source)) {
        if (!opening) {
            const quoteView = stripAllBlockquotePrefixes(line.text);
            const fence = parseOpeningFence(quoteView.content);
            if (!fence) continue;
            opening = {
                ...fence,
                quoteDepth: quoteView.depth,
                sourceStart: line.start,
                contentStart: line.nextStart,
                contentLines: [],
            };
            continue;
        }

        const contentView = stripRequiredBlockquotePrefixes(line.text, opening.quoteDepth);
        const comparableLine = contentView.matched ? contentView.content : line.text;
        if (contentView.matched && isClosingFence(comparableLine, opening)) {
            blocks.push(createFencedCodeBlock(opening, {
                contentEnd: line.start,
                sourceEnd: line.end,
                closed: true,
            }));
            opening = null;
            continue;
        }

        opening.contentLines.push(Object.freeze({
            sourceStart: line.start,
            sourceEnd: line.end,
            text: comparableLine,
            lineBreak: line.lineBreak,
            quotePrefixMatched: contentView.matched,
        }));
    }

    if (opening) {
        blocks.push(createFencedCodeBlock(opening, {
            contentEnd: source.length,
            sourceEnd: source.length,
            closed: false,
        }));
    }

    const seen = new Map();
    const totals = new Map();
    const closedBlocks = blocks.filter(block => block.closed === true);
    const sourceClosedBlockCount = closedBlocks.length;
    const sourceHasTrailingUnclosedBlock = blocks.length === sourceClosedBlockCount + 1
        && blocks.at(-1)?.closed === false;
    const closedLayoutKeys = closedBlocks.map(block => (
        getSemanticLineLayoutFingerprintKey(block.layoutFingerprint)
    ));
    const sourceClosedLayoutSequenceHash = stableId(closedLayoutKeys.join('\u001f'));
    const closedLayoutTotals = new Map();
    const closedLayoutSeen = new Map();
    for (const block of blocks) {
        const key = getSemanticTextFingerprintKey(block.fingerprint);
        totals.set(key, (totals.get(key) || 0) + 1);
        if (block.closed !== true) continue;
        const layoutKey = getSemanticLineLayoutFingerprintKey(block.layoutFingerprint);
        closedLayoutTotals.set(layoutKey, (closedLayoutTotals.get(layoutKey) || 0) + 1);
    }
    return Object.freeze(blocks.map((block, index) => {
        const key = getSemanticTextFingerprintKey(block.fingerprint);
        const occurrence = seen.get(key) || 0;
        seen.set(key, occurrence + 1);
        const layoutKey = getSemanticLineLayoutFingerprintKey(block.layoutFingerprint);
        const layoutOccurrence = block.closed === true
            ? (closedLayoutSeen.get(layoutKey) || 0)
            : 0;
        if (block.closed === true) closedLayoutSeen.set(layoutKey, layoutOccurrence + 1);
        return Object.freeze({
            ...block,
            ordinal: index + 1,
            occurrence,
            sourceMatchCount: totals.get(key) || 1,
            sourceBlockCount: blocks.length,
            sourceClosedBlockCount,
            sourceHasTrailingUnclosedBlock,
            layoutOccurrence,
            sourceLayoutMatchCount: block.closed === true
                ? (closedLayoutTotals.get(layoutKey) || 1)
                : 1,
            sourceClosedLayoutSequenceHash,
        });
    }));
}

function* iterateSourceLines(source) {
    let start = 0;
    while (start < source.length) {
        const newline = source.indexOf('\n', start);
        const end = newline < 0
            ? source.length
            : (newline > start && source[newline - 1] === '\r' ? newline - 1 : newline);
        const nextStart = newline < 0 ? source.length : newline + 1;
        yield {
            start,
            end,
            nextStart,
            text: source.slice(start, end),
            // Markdown renderers normalize source line endings on the <code>
            // surface. Fingerprint the visible form while keeping raw source
            // coordinates separately for anchors.
            lineBreak: newline < 0 ? '' : '\n',
        };
        if (newline < 0) break;
        start = nextStart;
    }
}

function parseOpeningFence(line) {
    const match = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(String(line ?? ''));
    if (!match) return null;
    const marker = match[2][0];
    if (marker === '`' && match[3].includes('`')) return null;
    return {
        marker,
        markerLength: match[2].length,
    };
}

function isClosingFence(line, opening) {
    const match = /^ {0,3}([`~]+)[ \t]*$/.exec(String(line ?? ''));
    if (!match) return false;
    const run = match[1];
    return run[0] === opening.marker
        && [...run].every(marker => marker === opening.marker)
        && run.length >= opening.markerLength;
}

function createFencedCodeBlock(opening, { contentEnd, sourceEnd, closed }) {
    // Showdown removes blank lines at both fenced-code edges. Anchor ordinals
    // must describe that rendered content, while retaining exact source ranges.
    const sourceLines = opening.contentLines;
    let first = 0;
    let last = sourceLines.length;
    while (first < last && !sourceLines[first].text.trim()) first++;
    while (last > first && !sourceLines[last - 1].text.trim()) last--;
    const contentLines = Object.freeze(sourceLines.slice(first, last));
    const contentText = contentLines
        .map(line => `${line.text}${line.lineBreak}`)
        .join('');
    return {
        sourceStart: opening.sourceStart,
        sourceEnd,
        contentStart: opening.contentStart,
        contentEnd,
        quoteDepth: opening.quoteDepth,
        contentLines,
        closed: closed === true,
        fingerprint: createSemanticTextFingerprint(contentText),
        layoutFingerprint: createSemanticLineLayoutFingerprint(contentText),
    };
}

function createPreformattedContentBoundary(_source, block, segment) {
    if (segment.end <= block.contentStart) {
        return Object.freeze({ kind: 'content-start' });
    }
    if (segment.start >= block.contentEnd) {
        return Object.freeze({ kind: 'content-end' });
    }

    const lineIndex = (block.contentLines || []).findIndex(line => (
        segment.start >= line.sourceStart
        && segment.end <= line.sourceEnd
    ));
    if (lineIndex < 0) {
        throw new RangeError('代码块内的自然段必须对应一行正文，不能改放到代码块末尾');
    }
    return Object.freeze({
        kind: 'after-line',
        lineOrdinal: lineIndex + 1,
    });
}
