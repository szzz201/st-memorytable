import { IMAGE_BLOCK_START } from './imageBlockSyntax.js';
/**
 * Source-level raw image intent model.
 *
 * A completed `image###...###` token becomes an immutable intent before the
 * SillyTavern DOM is updated. The intent owns its stable slot, resolved prompt
 * text and source anchor; DOM projection is only a view of that state.
 *
 * @module core/rawImageIntent
 */

import {
    createNaturalSegmentProjectionAnchor,
    createNaturalSegmentRegistry,
} from '../../message/model/naturalSegmentRegistry.js';
import { stableId } from '../../utils/stableId.js';
import { extractTableEditBlocks } from '../../table/model/tableEditInstructionParser.js';

const LEAF_CONTROL_BLOCK_PATTERNS = Object.freeze([
    /<!--[\s\S]*?-->/g,
    /image###[\s\S]*?###/g,
]);
const CONTROL_TAG_NAMES = Object.freeze(new Set([
    'analysis',
    'drawing',
    'drawing_static',
    'reasoning',
    'think',
]));

const RAW_IMAGE_INTENT_KIND = 'raw-image-intent';
const RAW_IMAGE_TOKEN_PATCH_KIND = 'raw-image-token';

export function bindRawImageIntentsToSource(intents, sourceText, {
    sourceOffset = 0,
    slotOffset = 0,
    previousIntents = [],
    stableSourceLength = 0,
} = {}) {
    const source = requireString(sourceText, 'sourceText');
    const offset = requireIndex(sourceOffset, 'sourceOffset');
    const normalizedSlotOffset = requireIndex(slotOffset, 'slotOffset');
    requireIndex(stableSourceLength, 'stableSourceLength');
    const result = [];
    const previousBySlot = new Map(previousIntents.map(intent => [intent.slotKey, intent]));

    for (const value of intents) {
        const localStart = requireIndex(value.sourceStart, 'sourceStart');
        const localEnd = requireIndex(value.sourceEnd, 'sourceEnd');
        const sourceStart = localStart + offset;
        const sourceEnd = localEnd + offset;
        const tokenText = requireString(value.sourceText, 'sourceText');
        if (
            localEnd <= localStart
            || sourceEnd > source.length
            || source.slice(sourceStart, sourceEnd) !== tokenText
        ) {
            throw new TypeError(`Raw image source range does not match its token: ${value.slotKey}`);
        }

        const localSlotIndex = requireIndex(value.index, 'slot index');
        if (typeof value.id !== 'string' || !value.id) throw new TypeError('Raw image id must be a non-empty string');
        if (value.slotKey !== `raw:${localSlotIndex}`) throw new TypeError('Raw image slotKey does not match its compiler index');
        const absoluteSlotIndex = requireIndex(normalizedSlotOffset + localSlotIndex, 'absolute slot index');
        const slotKey = `raw:${absoluteSlotIndex}`;
        const previous = previousBySlot.get(slotKey);
        const canReuseAnchor = previous && sourceEnd <= stableSourceLength
            && previous.sourceStart === sourceStart && previous.sourceEnd === sourceEnd
            && previous.sourceText === tokenText;
        const projectionAnchor = canReuseAnchor
            ? previous.projectionAnchor
            : createRawImagePlacementAnchor(source, sourceStart, { slotKey });
        result.push(Object.freeze({
            ...value,
            kind: RAW_IMAGE_INTENT_KIND,
            id: value.id,
            slotKey,
            sourceStart,
            sourceEnd,
            sourceText: tokenText,
            projectionText: requireString(value.projectionText, 'projectionText'),
            projectionAnchor,
            groupId: `raw-image:${slotKey}`,
            jobId: `raw-image:${slotKey}`,
            order: absoluteSlotIndex + 1,
        }));
    }
    return result;
}

export function createRawImageProjectionGroups(intents, { includeUnresolved = false } = {}) {
    const groups = [];
    for (const intent of intents) {
        if (!includeUnresolved && !intent.ready) continue;
        const anchor = intent.projectionAnchor;
        const tokenPatchId = createRawImageTokenPatchId(intent);
        const projectionAnchor = Object.freeze({
            ...anchor,
            tokenPatchId,
            tokenPatchSourceStart: intent.sourceStart,
            tokenPatchSourceEnd: intent.sourceEnd,
        });
        groups.push(Object.freeze({
            groupId: intent.groupId,
            jobId: intent.jobId,
            order: intent.order,
            drawingBlocks: Object.freeze([]),
            text: intent.projectionText,
            promptError: intent.error?.message || '',
            artifactSlotKeys: Object.freeze([intent.slotKey]),
            projectionAnchor,
        }));
    }
    return groups;
}

export function createRawImageTokenPatches(intents, { readyOnly = false } = {}) {
    const patches = [];
    for (const intent of intents) {
        if (readyOnly && !intent.ready) continue;
        const { sourceStart, sourceEnd, sourceText, renderedSourceText } = intent;
        patches.push({
            id: createRawImageTokenPatchId(intent),
            kind: RAW_IMAGE_TOKEN_PATCH_KIND,
            sourceStart,
            sourceEnd,
            sourceText,
            renderedSourceText,
            replacementText: '',
        });
    }
    return patches;
}

function createRawImageTokenPatchId({ slotKey, sourceStart, sourceEnd }) {
    return `raw-image-token:${slotKey}:${sourceStart}:${sourceEnd}`;
}

function createRawImagePlacementAnchor(sourceText, imageSourceStart, { slotKey }) {
    const source = requireString(sourceText, 'sourceText');
    const boundary = requireIndex(imageSourceStart, 'source boundary');
    if (boundary > source.length) throw new RangeError('Raw image source boundary exceeds source length');
    // Build the registry from the source prefix. If an image tag follows prose
    // on the same line, the prefix's unfinished tail is still a complete
    // placement segment. The prefix ends at the actual image insertion point.
    const sourcePrefix = source.slice(0, boundary);
    const registry = createNaturalSegmentRegistry(sourcePrefix);
    const controlRanges = collectControlRanges(sourcePrefix);

    for (let index = registry.segments.length - 1; index >= 0; index--) {
        const segment = registry.segments[index];
        if (segment.end > boundary) continue;
        if (rangeOverlapsAny(segment.start, segment.end, controlRanges)) continue;
        if (!isNarrativeSegment(segment.text)) continue;
        const anchor = createNaturalSegmentProjectionAnchor(registry, segment, {
            segmentId: segment.id,
        });
        if (!anchor) throw new Error('Raw image narrative segment has no source anchor');
        return Object.freeze({
            ...anchor,
            id: `raw-image-anchor:${slotKey}:${stableId(`${segment.start}:${segment.end}:${segment.text}`)}`,
            afterContext: '',
        });
    }

    return Object.freeze({
        type: 'message-start',
        id: `raw-image-anchor:${slotKey}:message-start`,
        segmentId: 'message-start',
        segmentOrdinal: null,
        sourceStart: 0,
        sourceEnd: 0,
        sourceText: '',
        sourceHash: '',
        occurrence: 0,
        sourceMatchCount: 1,
        beforeContext: '',
        afterContext: '',
    });
}

function collectControlRanges(sourcePrefix) {
    const source = String(sourcePrefix ?? '');
    const ranges = collectStructuredControlTagRanges(source);
    for (const { start, end } of extractTableEditBlocks(source)) {
        ranges.push({ start, end });
    }
    for (const pattern of LEAF_CONTROL_BLOCK_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(source)) !== null) {
            ranges.push({ start: match.index, end: match.index + match[0].length });
            if (match[0].length === 0) pattern.lastIndex++;
        }
    }
    return ranges.sort((left, right) => left.start - right.start || left.end - right.end);
}

function collectStructuredControlTagRanges(sourceText) {
    const source = String(sourceText ?? '');
    const ranges = [];
    const stack = [];
    const tagPattern = /<(\/?)\s*(analysis|drawing_static|drawing|reasoning|think)\b[^>]*>/gi;
    let match;

    while ((match = tagPattern.exec(source)) !== null) {
        const name = String(match[2] || '').toLowerCase();
        if (!CONTROL_TAG_NAMES.has(name)) continue;

        const start = match.index;
        const end = start + match[0].length;
        const isClosing = match[1] === '/';
        const isSelfClosing = !isClosing && /\/\s*>$/.test(match[0]);
        if (isSelfClosing) {
            ranges.push({ start, end });
            continue;
        }
        if (!isClosing) {
            stack.push({ name, start });
            continue;
        }

        let matchingIndex = -1;
        for (let index = stack.length - 1; index >= 0; index--) {
            if (stack[index].name === name) {
                matchingIndex = index;
                break;
            }
        }
        if (matchingIndex < 0) {
            ranges.push({ start, end });
            continue;
        }

        // A mismatched close bounds every malformed nested control block at
        // the containing block's close instead of allowing it to capture later
        // visible prose. Example: <think><drawing>…</think> prose <drawing>…</drawing>.
        for (let index = stack.length - 1; index > matchingIndex; index--) {
            ranges.push({ start: stack[index].start, end: start });
        }
        ranges.push({ start: stack[matchingIndex].start, end });
        stack.length = matchingIndex;
    }

    // An actually unclosed control block owns the rest of this source prefix.
    // This fails closed without letting text inside that block become an anchor.
    for (const entry of stack) {
        ranges.push({ start: entry.start, end: source.length });
    }
    return ranges;
}

function rangeOverlapsAny(start, end, ranges) {
    return ranges.some(range => start < range.end && end > range.start);
}

function isNarrativeSegment(text) {
    const normalized = String(text ?? '').trim();
    if (!normalized || normalized.includes(IMAGE_BLOCK_START)) return false;
    // In quoted presentation blocks an image command line has a source prefix
    // such as `> ` before the token. That marker is container syntax, not a
    // narrative segment; anchoring to it would move the image one code line late.
    if (/^(?:\s{0,3}>\s*)+$/.test(normalized)) return false;
    if (/^<\/?(?:analysis|drawing|drawing_static|reasoning|tableEdit|think)\b[^>]*>$/i.test(normalized)) return false;
    if (/^<!--[\s\S]*-->$/.test(normalized)) return false;
    if (/^(?:<[^>]+>\s*)+$/.test(normalized)) return false;
    return true;
}

function requireIndex(value, field) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`Raw image ${field} must be a non-negative integer`);
    return value;
}

function requireString(value, field) {
    if (typeof value !== 'string') throw new TypeError(`Raw image ${field} must be a string`);
    return value;
}
