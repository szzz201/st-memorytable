/**
 * Stable token-patch projection.
 *
 * A patch is anchored by its exact source token plus occurrence/context, never
 * by a raw character offset into rendered Markdown. If the token cannot be
 * identified unambiguously in the current DOM, projection fails closed.
 *
 * @module core/tokenPatchProjection
 */

import { createRenderedMessageIndex } from './renderedMessageIndex.js';
import { findAllOccurrences } from '../message/model/tokenPatchBinding.js';

const PATCH_ATTR = 'data-memorytable-token-patch';

const PATCH_CLASS = 'memorytable-token-patch';
const patchRanges = new WeakMap();

export function projectTokenPatchesIntoElement(root, patches = [], {
    renderedMessageIndex = null,
    createRenderedMessageIndexFn = createRenderedMessageIndex,
} = {}) {
    if (!root || !Array.isArray(patches) || patches.length === 0) return false;

    const renderedPatchIds = collectRenderedPatchIds(root);
    const claimedPatchIds = new Set(renderedPatchIds);
    const sortedPatches = [...patches].sort((left, right) => (
        Number(right?.sourceStart || 0) - Number(left?.sourceStart || 0)
        || String(right?.id || '').localeCompare(String(left?.id || ''))
    ));
    const pendingPatches = [];

    for (const patch of sortedPatches) {
        if (!isValidPatch(patch) || claimedPatchIds.has(patch.id)) continue;
        claimedPatchIds.add(patch.id);
        pendingPatches.push(patch);
    }
    if (pendingPatches.length === 0) return false;

    const semanticIndex = renderedMessageIndex || createRenderedMessageIndexFn(root);
    const projectionIndex = createTokenProjectionIndex(semanticIndex, renderedPatchIds.size > 0);
    const plannedPatches = pendingPatches
        .map(patch => resolveTokenPatchPlan(patch, projectionIndex))
        .filter(Boolean)
        .sort(comparePlansBackToFront);

    if (plannedPatches.length === 0) return false;
    // Later tokens are replaced first, so every earlier offset stays valid.
    // Only one live Range needs to follow the browser's DOM mutations.
    const doc = root.ownerDocument || document;
    let range = patchRanges.get(doc);
    if (!range) {
        range = doc.createRange();
        patchRanges.set(doc, range);
    }
    try {
        for (const { patch, start, end } of plannedPatches) {
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            const replacement = doc.createElement('span');
            replacement.className = PATCH_CLASS;
            replacement.setAttribute(PATCH_ATTR, patch.id);
            replacement.textContent = patch.replacementText;
            range.deleteContents();
            range.insertNode(replacement);
        }
    } finally {
        // Never keep a detached stream frame alive between commits.
        range.setStart(doc, 0);
        range.setEnd(doc, 0);
    }

    return true;
}

function resolveTokenPatchPlan(patch, projectionIndex) {
    const renderedSourceText = String(patch?.renderedSourceText ?? patch?.sourceText ?? '');
    if (!renderedSourceText) return null;

    const match = projectionIndex.resolve(renderedSourceText, patch?.anchor);
    if (!match) return null;

    const start = findTextStartPosition(match.scope.textNodes, match.start);
    const end = findTextEndPosition(match.scope.textNodes, match.start + renderedSourceText.length);
    if (!start || !end) return null;

    return {
        patch,
        start,
        end,
        scopeOrder: match.scope.order,
        matchStart: match.start,
        matchEnd: match.start + renderedSourceText.length,
    };
}

function createTokenProjectionIndex(renderedMessageIndex, hasRenderedPatches) {
    const pendingScopes = [];
    let sequence = 0;

    for (const segment of renderedMessageIndex?.segments || []) {
        const nodeGroups = segment?.kind === 'table-row'
            ? splitTableRowTextNodes(segment.textNodes)
            : [segment?.textNodes || []];

        for (const nodes of nodeGroups) {
            const textNodes = createTextNodeOffsets(nodes, hasRenderedPatches);
            const text = textNodes.map(item => item.text).join('');
            if (!text) continue;
            pendingScopes.push({
                documentOrder: normalizeDocumentOrder(segment?.documentOrder, sequence),
                sequence: sequence++,
                segment,
                text,
                textNodes,
            });
        }
    }

    // A fenced presentation block is intentionally not an ordinary narrative
    // segment, but raw image and macro tokens inside it still belong to the same
    // source projection protocol. Index its complete visible text surface as one
    // isolated scope so multiline tokens can be replaced without ever matching
    // across a <pre> boundary.
    for (const surface of renderedMessageIndex?.preformattedSurfaces || []) {
        const { text, textNodes } = createPreformattedTokenScope(
            renderedMessageIndex.getPreformattedDomModel(surface).textRuns, hasRenderedPatches,
        );
        if (!text || textNodes.length === 0) continue;
        pendingScopes.push({
            documentOrder: normalizeDocumentOrder(surface?.documentOrder, sequence),
            sequence: sequence++,
            preformattedSurface: surface,
            text,
            textNodes,
        });
    }

    const scopes = pendingScopes
        .sort((left, right) => (
            left.documentOrder - right.documentOrder
            || left.sequence - right.sequence
        ))
        .map((scope, order) => ({ ...scope, order }));

    const matchCache = new Map();
    const contextCache = new WeakMap();
    return {
        resolve(sourceText, anchor) {
            let matches = matchCache.get(sourceText);
            if (!matches) {
                matches = [];
                for (const scope of scopes) {
                    for (const start of findAllOccurrences(scope.text, sourceText)) {
                        matches.push({ scope, start });
                    }
                }
                matchCache.set(sourceText, matches);
            }
            return resolveStructuredAnchoredMatch(matches, sourceText, anchor, contextCache);
        },
    };
}

function createTextNodeOffsets(nodes, hasRenderedPatches) {
    const result = [];
    let offset = 0;
    for (const node of nodes || []) {
        if (hasRenderedPatches && isInsideTokenPatch(node)) continue;
        const text = getTextNodeValue(node);
        if (!text) continue;
        result.push({ node, text, start: offset, end: offset + text.length });
        offset += text.length;
    }
    return result;
}

function createPreformattedTokenScope(textRuns, hasRenderedPatches) {
    const parts = [], textNodes = [];
    let offset = 0;
    for (const run of textRuns) {
        if (hasRenderedPatches && isInsideTokenPatch(run.node)) continue;
        const text = run.kind === 'break' ? '\n' : getTextNodeValue(run.node);
        if (run.kind === 'text' && text) textNodes.push({ node: run.node, text, start: offset, end: offset + text.length });
        parts.push(text);
        offset += text.length;
    }
    return { text: parts.join(''), textNodes };
}

function isInsideTokenPatch(node) {
    for (let parent = node.parentNode || node.parent; parent; parent = parent.parentNode || parent.parent) {
        const id = parent.getAttribute?.(PATCH_ATTR) ?? parent.attribs?.[PATCH_ATTR];
        if (id !== undefined && id !== null) return true;
    }
    return false;
}

function normalizeDocumentOrder(value, fallback) {
    const normalized = Number(value);
    return Number.isFinite(normalized) && normalized >= 0
        ? normalized
        : Number(fallback) || 0;
}

function splitTableRowTextNodes(nodes) {
    const groups = [];
    let currentCell = null;
    let currentGroup = [];

    for (const node of nodes || []) {
        const cell = findClosestTableCell(node);
        if (currentGroup.length > 0 && cell !== currentCell) {
            groups.push(currentGroup);
            currentGroup = [];
        }
        currentCell = cell;
        currentGroup.push(node);
    }
    if (currentGroup.length > 0) groups.push(currentGroup);
    return groups;
}

function findClosestTableCell(node) {
    let current = node?.parentNode || node?.parent || null;
    while (current) {
        const tagName = String(current.localName || current.tagName || current.name || '').toLowerCase();
        if (tagName === 'td' || tagName === 'th') return current;
        if (tagName === 'tr' || tagName === 'table') return null;
        current = current.parentNode || current.parent || null;
    }
    return null;
}

function resolveStructuredAnchoredMatch(matches, sourceText, anchor = {}, contextCache) {
    if (matches.length === 0) return null;
    const sourceMatchCount = Number(anchor?.sourceMatchCount);
    if (matches.length === 1 && sourceMatchCount === 1) return matches[0];

    const beforeContext = String(anchor?.beforeContext ?? '');
    const afterContext = String(anchor?.afterContext ?? '');
    if (beforeContext || afterContext) {
        const match = resolveUniqueContextMatch(matches, sourceText.length, beforeContext, afterContext, contextCache);
        if (match) return match;
    }

    const occurrence = Number(anchor?.occurrence);
    if (
        Number.isInteger(sourceMatchCount)
        && sourceMatchCount === matches.length
        && Number.isInteger(occurrence)
        && occurrence >= 0
        && occurrence < matches.length
    ) {
        return matches[occurrence];
    }
    return null;
}

function resolveUniqueContextMatch(matches, tokenLength, before, after, cache) {
    let indexes = cache.get(matches);
    if (!indexes) { indexes = new Map(); cache.set(matches, indexes); }
    const lengths = `${before.length}:${after.length}`;
    let index = indexes.get(lengths);
    if (!index) {
        index = new Map();
        for (const match of matches) {
            const { text } = match.scope;
            const end = match.start + tokenLength;
            const key = JSON.stringify([
                text.slice(Math.max(0, match.start - before.length), match.start),
                text.slice(end, end + after.length),
            ]);
            // null records ambiguity; later matches must never make it unique again.
            index.set(key, index.has(key) ? null : match);
        }
        indexes.set(lengths, index);
    }
    return index.get(JSON.stringify([before, after])) || null;
}

function findTextStartPosition(textNodes, index) {
    for (const item of textNodes) {
        if (index < item.start || index >= item.end) continue;
        return {
            node: item.node,
            offset: Math.min(item.text.length, Math.max(0, index - item.start)),
        };
    }
    const last = textNodes[textNodes.length - 1];
    if (last && index === last.end) return { node: last.node, offset: last.text.length };
    return null;
}

function findTextEndPosition(textNodes, index) {
    const first = textNodes[0];
    if (first && index === 0) return { node: first.node, offset: 0 };
    for (const item of textNodes) {
        if (index <= item.start || index > item.end) continue;
        return {
            node: item.node,
            offset: Math.min(item.text.length, Math.max(0, index - item.start)),
        };
    }
    return null;
}

function comparePlansBackToFront(left, right) {
    return right.scopeOrder - left.scopeOrder
        || right.matchStart - left.matchStart
        || String(right.patch?.id || '').localeCompare(String(left.patch?.id || ''));
}

function collectRenderedPatchIds(root) {
    const ids = new Set();
    for (const element of root.querySelectorAll?.(`[${PATCH_ATTR}]`) || []) {
        const id = element.getAttribute?.(PATCH_ATTR);
        if (id) ids.add(id);
    }
    return ids;
}

function isValidPatch(patch) {
    return patch
        && typeof patch.id === 'string'
        && patch.id.length > 0
        && typeof patch.sourceText === 'string'
        && patch.sourceText.length > 0
        && (patch.renderedSourceText === undefined || typeof patch.renderedSourceText === 'string')
        && typeof patch.replacementText === 'string';
}

function getTextNodeValue(node) {
    return String(node?.nodeValue ?? node?.data ?? node?.textContent ?? '');
}
