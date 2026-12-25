/**
 * One-pass semantic index for a rendered SillyTavern message body.
 *
 * SillyTavern owns Markdown rendering and may rebuild every descendant of
 * `.mes_text` while streaming. The index is cached only while semantic message
 * DOM remains unchanged; host/text mutations invalidate it, while projection
 * nodes are ignored and insertion boundaries follow stable neighboring nodes.
 * It turns the current rendered tree into ordered, block-local semantic segments
 * and safe DOM insertion boundaries.
 *
 * Text is never concatenated across semantic blocks. This prevents a suffix of
 * one paragraph and a prefix of the next paragraph from becoming a synthetic
 * anchor match.
 *
 * @module core/renderedMessageIndex
 */

import { stableId } from '../utils/stableId.js';
import {
    createSemanticLineLayoutFingerprint,
    createSemanticTextFingerprint,
    getSemanticLineLayoutFingerprintKey,
    getSemanticTextFingerprintKey,
    normalizeComparableText,
    semanticTextFingerprintIsAppendOnlyPrefix,
} from '../message/model/semanticText.js';

export { normalizeComparableText } from '../message/model/semanticText.js';

const ATOMIC_BLOCK_TAGS = new Set([
    'p',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'dt',
    'dd',
    'figcaption',
    'address',
]);

const CONTAINER_TAGS = new Set([
    'article',
    'aside',
    'blockquote',
    'body',
    'div',
    'dl',
    'figure',
    'footer',
    'header',
    'main',
    'nav',
    'ol',
    'section',
    'ul',
]);

const HARD_SKIP_TAGS = new Set([
    'button',
    'code',
    'kbd',
    'pre',
    'samp',
    'script',
    'style',
    'textarea',
    'var',
]);

const PROJECTION_CLASS_PATTERN = new RegExp('(?:^|\\s)(?:' + [
    'memorytable-async-projection-separator',
    'memorytable-async-projection-block-container',
    'memorytable-async-projection-boundary',
    'memorytable-nai-button',
    'memorytable-nai-live-area',
    'memorytable-nai-output',
    'memorytable-nai-wrapper',
    'memorytable-segment-anchor',
].join('|') + ')(?:\\s|$)');

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const EMPTY_CANDIDATE_MATCHES = Object.freeze([]);
const renderedMessageIndexCache = new WeakMap();

export class RenderedMessageIndex {
    constructor(root) {
        this.root = root || null;
        this.segments = [];
        this.preformattedSurfaces = [];
        this.#nodeIds = new WeakMap();
        this.#nextNodeId = 1;
        this.#nextDocumentOrder = 1;
        this.messageStartBoundary = this.#createBoundary(root, 0, 0, 'message-start');

        if (isElementNode(root)) {
            this.#scanContainer(root, 'message');
        }

        for (let index = 0; index < this.segments.length; index++) {
            const segment = this.segments[index];
            segment.ordinal = index + 1;
            segment.id = `p${index + 1}`;
            segment.order = index + 1;
            Object.freeze(segment.textNodes);
            Object.freeze(segment);
        }
        for (const [fingerprintKey, matches] of this.#preformattedByFingerprint) {
            this.#preformattedByFingerprint.set(fingerprintKey, Object.freeze(matches));
        }
        Object.freeze(this.segments);
        Object.freeze(this.preformattedSurfaces);
        // Child lists are stable only during this synchronous construction.
        // Later preformatted-boundary queries must see newly inserted wrappers.
        this.#childLists = null;
        this.#childIndexes = null;
    }

    #nodeIds;
    #nextNodeId;
    #nextDocumentOrder;
    #candidatesByText;
    #preformattedByFingerprint = new Map();
    #preformattedDomModels = new WeakMap();
    #closedLayoutProfiles = new Map();
    #childLists = new WeakMap();
    #childIndexes = new WeakMap();

    getSegmentById(segmentId) {
        const match = /^p(\d+)$/i.exec(String(segmentId ?? '').trim());
        if (!match) return null;
        const ordinal = Number(match[1]);
        return Number.isInteger(ordinal) && ordinal > 0
            ? this.segments[ordinal - 1] || null
            : null;
    }

    getSegmentByOrdinal(ordinal) {
        const numeric = Number(ordinal);
        return Number.isInteger(numeric) && numeric > 0
            ? this.segments[numeric - 1] || null
            : null;
    }

    findCandidateSegments(candidate) {
        const source = normalizeComparableText(candidate);
        if (!source) return EMPTY_CANDIDATE_MATCHES;
        // Patch-only passes never look up an image anchor. Build this index
        // only on demand, using the actual comparison text as the key.
        if (!this.#candidatesByText) {
            this.#candidatesByText = new Map();
            for (const segment of this.segments) {
                const key = normalizeComparableText(segment.text);
                let matches = this.#candidatesByText.get(key);
                if (!matches) this.#candidatesByText.set(key, matches = []);
                matches.push(Object.freeze({ segment, quality: 4 }));
            }
            for (const matches of this.#candidatesByText.values()) Object.freeze(matches);
        }
        return this.#candidatesByText.get(source) || EMPTY_CANDIDATE_MATCHES;
    }

    findPreformattedSurface(descriptor) {
        const fingerprint = descriptor?.fingerprint;
        const fingerprintKey = getSemanticTextFingerprintKey(fingerprint);
        if (!fingerprintKey) return null;
        const ordinal = Number(descriptor?.ordinal);
        const occurrence = Number(descriptor?.occurrence);
        const sourceMatchCount = Number(descriptor?.sourceMatchCount);
        const ordinalSurface = Number.isInteger(ordinal) && ordinal > 0
            ? this.preformattedSurfaces[ordinal - 1] || null
            : null;
        const structuralSurface = this.#canUseClosedStructuralIdentity(descriptor, ordinalSurface) ? ordinalSurface : null;
        if (
            descriptor?.closed === false
            && ordinalSurface
            && semanticTextFingerprintIsAppendOnlyPrefix(ordinalSurface.text, fingerprint)
        ) {
            return ordinalSurface;
        }

        const matches = descriptor?.closed === false
            ? this.preformattedSurfaces.filter(surface => (
                semanticTextFingerprintIsAppendOnlyPrefix(surface.text, fingerprint)
            ))
            : (this.#preformattedByFingerprint.get(fingerprintKey) || EMPTY_CANDIDATE_MATCHES);
        if (matches.length === 0) return structuralSurface;
        const ordinalMatchIndex = ordinalSurface ? matches.indexOf(ordinalSurface) : -1;
        if (
            ordinalMatchIndex >= 0
            && ordinalSurface.fingerprintKey === fingerprintKey
            && (
                matches.length === 1
                || (Number.isInteger(occurrence) && occurrence >= 0 && ordinalMatchIndex === occurrence)
            )
        ) {
            return ordinalSurface;
        }
        // Complete structural identity identifies the original surface even
        // when a display transform copies its old text into another block.
        if (structuralSurface) {
            return structuralSurface;
        }
        if (matches.length === 1 && (!Number.isInteger(sourceMatchCount) || sourceMatchCount <= 1)) {
            return matches[0];
        }
        if (!Number.isInteger(occurrence) || occurrence < 0 || occurrence >= matches.length) return null;
        if (Number.isInteger(sourceMatchCount) && matches.length < sourceMatchCount) return null;
        return matches[occurrence];
    }

    resolvePreformattedPosition(descriptor) {
        const surface = this.findPreformattedSurface(descriptor);
        if (!surface) return null;

        const contentBoundary = descriptor?.contentBoundary;
        if (!contentBoundary) throw new TypeError('代码块投影缺少 contentBoundary');
        if (contentBoundary.kind === 'content-end') {
            return Object.freeze({ surface, boundary: surface.boundary });
        }
        if (
            descriptor?.closed === true
            && surface.layoutKey !== getSemanticLineLayoutFingerprintKey(descriptor.layoutFingerprint)
        ) {
            return null;
        }

        if (contentBoundary.kind === 'content-start') {
            const boundary = this.#createPreformattedContentBoundary(surface, 0, {
                kind: 'inside-preformatted-start',
                lineOrdinal: 0,
            });
            return boundary ? Object.freeze({ surface, boundary }) : null;
        }

        if (contentBoundary.kind !== 'after-line') return null;
        const lineOrdinal = Number(contentBoundary.lineOrdinal);
        const textOffset = Number.isInteger(lineOrdinal) && lineOrdinal > 0 ? surface.lineBoundaryOffsets[lineOrdinal - 1] : undefined;
        if (textOffset === undefined) return null;
        const boundary = this.#createPreformattedContentBoundary(surface, textOffset, {
            kind: 'inside-preformatted-after-line',
            lineOrdinal,
        });
        return boundary ? Object.freeze({ surface, boundary }) : null;
    }

    invalidatePreformattedDomPositions(surface) {
        this.#preformattedDomModels.delete(surface);
    }

    getPreformattedDomModel(surface) {
        let model = this.#preformattedDomModels.get(surface);
        if (!model) {
            // Image insertion can split text nodes without changing semantic text.
            // Refresh only this surface's node map; retain its semantic index.
            model = collectPreformattedTextModel(surface.element);
            this.#preformattedDomModels.set(surface, model);
        }
        return model;
    }

    #canUseClosedStructuralIdentity(descriptor, ordinalSurface) {
        if (descriptor.closed !== true || !ordinalSurface || !hasCompleteClosedStructuralIdentity(descriptor)) return false;
        const sourceBlockCount = descriptor.sourceBlockCount;
        const sourceClosedBlockCount = descriptor.sourceClosedBlockCount;
        const layoutKey = getSemanticLineLayoutFingerprintKey(descriptor.layoutFingerprint);
        if (layoutKey !== ordinalSurface.layoutKey) return false;
        const exactCardinality = sourceBlockCount === this.preformattedSurfaces.length;
        const omittedTrailingUnclosed = descriptor.sourceHasTrailingUnclosedBlock
            && sourceBlockCount === sourceClosedBlockCount + 1
            && this.preformattedSurfaces.length === sourceClosedBlockCount
            && descriptor.ordinal <= sourceClosedBlockCount;
        if (!exactCardinality && !omittedTrailingUnclosed) return false;

        let profile = this.#closedLayoutProfiles.get(sourceClosedBlockCount);
        if (!profile) {
            const surfaces = this.preformattedSurfaces.slice(0, sourceClosedBlockCount);
            if (surfaces.length !== sourceClosedBlockCount) return false;
            const byLayout = new Map();
            for (const surface of surfaces) {
                const match = byLayout.get(surface.layoutKey);
                if (match) match.count++;
                else byLayout.set(surface.layoutKey, { count: 1, surface });
            }
            profile = { sequenceHash: stableId(surfaces.map(surface => surface.layoutKey).join('\u001f')), byLayout };
            this.#closedLayoutProfiles.set(sourceClosedBlockCount, profile);
        }
        if (profile.sequenceHash !== descriptor.sourceClosedLayoutSequenceHash) return false;
        const match = profile.byLayout.get(layoutKey);
        return descriptor.sourceLayoutMatchCount === 1 && descriptor.layoutOccurrence === 0
            && match?.count === 1 && match.surface === ordinalSurface;
    }

    getSemanticContext(segment, contextLength = 48) {
        const ordinalIndex = Number(segment?.ordinal) - 1;
        const index = this.segments[ordinalIndex] === segment
            ? ordinalIndex
            : this.segments.indexOf(segment);
        if (index < 0) return { before: '', after: '' };

        const safeLength = Math.max(0, Number(contextLength) || 0);
        let before = '';
        for (let cursor = index - 1; cursor >= 0 && before.length < safeLength; cursor--) {
            before = `${this.segments[cursor].text}${before ? `\n${before}` : ''}`;
            if (before.length > safeLength) before = before.slice(-safeLength);
        }

        let after = '';
        for (let cursor = index + 1; cursor < this.segments.length && after.length < safeLength; cursor++) {
            after += `${after ? '\n' : ''}${this.segments[cursor].text}`;
            if (after.length > safeLength) after = after.slice(0, safeLength);
        }
        return { before, after };
    }

    #scanElement(element) {
        if (!isElementNode(element)) return;
        const tagName = getTagName(element);

        if (tagName === 'pre') {
            this.#registerPreformattedSurface(element);
            return;
        }
        if (shouldSkipSubtree(element)) return;
        if (tagName === 'table') {
            this.#scanTable(element);
            return;
        }
        if (tagName === 'li') {
            this.#scanListItem(element);
            return;
        }
        if (ATOMIC_BLOCK_TAGS.has(tagName)) {
            this.#scanAtomicBlock(element, semanticKindForTag(tagName));
            return;
        }
        if (tagName === 'hr') {
            return;
        }

        this.#scanContainer(element, CONTAINER_TAGS.has(tagName) ? tagName : 'container');
    }

    #scanContainer(container, kind) {
        const children = this.#getChildNodes(container);
        let pending = createPendingSegment(kind, container);

        const flushPending = boundary => {
            this.#commitPending(pending, boundary);
            pending = createPendingSegment(kind, container);
        };

        for (let index = 0; index < children.length; index++) {
            const child = children[index];
            if (isTextNode(child)) {
                appendTextNode(pending, child);
                continue;
            }
            if (!isElementNode(child)) continue;

            const childTag = getTagName(child);
            if (isProjectionNode(child)) continue;
            if (childTag === 'pre') {
                flushPending(this.#createBoundary(container, index, this.segments.length + 1, 'before-block'));
                this.#registerPreformattedSurface(child);
                continue;
            }
            if (isHardExcludedSubtree(child)) {
                flushPending(this.#createBoundary(container, index, this.segments.length + 1, 'before-skipped'));
                continue;
            }
            if (childTag === 'br') {
                flushPending(this.#createBoundary(container, index, this.segments.length + 1, 'before-br'));
                continue;
            }
            if (isSemanticBlockElement(child)) {
                flushPending(this.#createBoundary(container, index, this.segments.length + 1, 'before-block'));
                this.#scanElement(child);
                continue;
            }

            this.#collectInlineContent(child, {
                semanticContainer: container,
                onText: textNode => appendTextNode(pending, textNode),
                onBoundary: boundaryNode => {
                    const boundary = this.#createBoundaryBeforeDescendant(
                        container,
                        boundaryNode,
                        this.segments.length + 1,
                    );
                    flushPending(boundary);
                },
                onBlock: block => {
                    flushPending(this.#safeContainerEnd(container, kind));
                    this.#scanElement(block);
                },
            });
        }

        flushPending(this.#safeContainerEnd(container, kind));
    }

    #scanAtomicBlock(element, kind) {
        let pending = createPendingSegment(kind, element);
        const flushPending = boundary => {
            this.#commitPending(pending, boundary);
            pending = createPendingSegment(kind, element);
        };
        const inline = {
            semanticContainer: element,
            onText: textNode => appendTextNode(pending, textNode),
            onBoundary: node => flushPending(this.#createBoundaryBeforeDescendant(element, node, this.segments.length + 1)),
            onBlock: block => {
                flushPending(this.#safeBlockEnd(element, kind));
                this.#scanElement(block);
            },
        };

        const children = this.#getChildNodes(element);
        for (const child of children) {
            if (isTextNode(child)) {
                appendTextNode(pending, child);
                continue;
            }
            if (!isElementNode(child)) continue;
            if (isProjectionNode(child)) continue;
            if (isHardExcludedSubtree(child)) {
                flushPending(this.#safeBlockEnd(element, kind));
                continue;
            }
            if (getTagName(child) === 'br') {
                const childIndex = this.#getChildIndex(element, child);
                flushPending(this.#createBoundary(element, childIndex, this.segments.length + 1, 'before-br'));
                continue;
            }
            if (isSemanticBlockElement(child)) {
                flushPending(this.#safeBlockEnd(element, kind));
                this.#scanElement(child);
                continue;
            }

            this.#collectInlineContent(child, inline);
        }

        flushPending(this.#safeBlockEnd(element, kind));
    }

    #registerPreformattedSurface(element) {
        const model = collectPreformattedTextModel(element);
        const text = model.text;
        const fingerprint = createSemanticTextFingerprint(text);
        const fingerprintKey = getSemanticTextFingerprintKey(fingerprint);
        const layoutFingerprint = createSemanticLineLayoutFingerprint(text);
        const boundary = this.#safeAfterElement(element, 'after-preformatted');
        const surface = Object.freeze({
            id: `preformatted-${this.preformattedSurfaces.length + 1}`,
            ordinal: this.preformattedSurfaces.length + 1,
            documentOrder: this.#nextDocumentOrder++,
            element,
            contentContainer: model.contentContainer,
            text,
            fingerprint,
            fingerprintKey,
            layoutFingerprint,
            layoutKey: getSemanticLineLayoutFingerprintKey(layoutFingerprint),
            lineBoundaryOffsets: collectPreformattedLineBoundaryOffsets(text),
            boundary,
        });
        this.#preformattedDomModels.set(surface, model);
        this.preformattedSurfaces.push(surface);
        const matches = this.#preformattedByFingerprint.get(fingerprintKey) || [];
        matches.push(surface);
        this.#preformattedByFingerprint.set(fingerprintKey, matches);
    }

    #createPreformattedContentBoundary(surface, textOffset, { kind, lineOrdinal }) {
        const model = this.getPreformattedDomModel(surface);
        const point = resolvePreformattedDomPoint(
            model.textRuns,
            model.contentContainer,
            textOffset,
        );
        if (!point) return null;

        const order = (Number(surface?.documentOrder || surface?.ordinal) * 1_000_000)
            + Math.max(0, Number(lineOrdinal) || 0);
        const key = `${this.#getNodeId(surface?.element)}:preformatted-line:${Math.max(0, Number(lineOrdinal) || 0)}`;
        if (point.textNode) {
            const parent = getParentNode(point.textNode);
            if (!parent) return null;
            return Object.freeze({
                container: parent,
                offset: this.#getChildIndex(parent, point.textNode),
                textNode: point.textNode,
                textOffset: point.textOffset,
                order,
                kind,
                key,
            });
        }

        const base = this.#createBoundary(point.container, point.offset, order, kind);
        return base ? Object.freeze({ ...base, key }) : null;
    }

    #scanListItem(element) {
        const hasNestedBlocks = this.#getChildNodes(element).some(child => (
            isElementNode(child)
            && !shouldSkipSubtree(child)
            && isSemanticBlockElement(child)
            && getTagName(child) !== 'br'
        ));

        if (hasNestedBlocks) {
            this.#scanContainer(element, 'list-item');
            return;
        }
        this.#scanAtomicBlock(element, 'list-item');
    }

    #scanTable(table) {
        const rows = [];
        collectTableRows(table, table, rows);
        const boundary = this.#safeAfterElement(table, 'after-table');

        for (const row of rows) {
            const cells = this.#getChildNodes(row).filter(child => (
                isElementNode(child) && ['td', 'th'].includes(getTagName(child))
            ));
            const textNodes = [];
            const cellTexts = [];

            for (const cell of cells) {
                const cellNodes = [];
                collectAcceptedTextNodes(cell, cellNodes);
                textNodes.push(...cellNodes);
                cellTexts.push(cellNodes.map(node => getTextNodeValue(node)).join('').trim());
            }

            const text = cellTexts.filter(Boolean).join(' | ').trim();
            if (!text) continue;
            this.#commitSegment({
                kind: 'table-row',
                container: row,
                textNodes,
                text,
                boundary,
            });
        }
    }

    #collectInlineContent(element, inline) {
        // The scan is synchronous and read-only. Most fade-in spans contain
        // just one text node and need neither a child copy nor an index.
        const children = element.childNodes || element.children;
        for (let index = 0; index < children.length; index++) {
            const child = children[index];
            if (isTextNode(child)) {
                inline.onText(child);
                continue;
            }
            if (!isElementNode(child)) continue;
            if (isProjectionNode(child)) continue;
            if (isHardExcludedSubtree(child) || getTagName(child) === 'br') {
                inline.onBoundary(child);
                continue;
            }
            if (isSemanticBlockElement(child) && child !== inline.semanticContainer) {
                inline.onBlock(child);
                continue;
            }
            this.#collectInlineContent(child, inline);
        }
    }

    #commitPending(pending, boundary) {
        const text = pending.textNodes.map(node => getTextNodeValue(node)).join('').trim();
        if (!text || !boundary) return;
        this.#commitSegment({ ...pending, text, boundary });
    }

    #commitSegment({ kind, container, textNodes, text, boundary }) {
        this.segments.push({
            id: '',
            ordinal: 0,
            order: 0,
            documentOrder: this.#nextDocumentOrder++,
            kind,
            container,
            textNodes,
            text: String(text ?? ''),
            boundary,
        });
    }

    #safeBlockEnd(element, kind) {
        if (kind === 'list-item') {
            const children = this.#getChildNodes(element);
            const nestedListIndex = children.findIndex(child => (
                isElementNode(child) && ['ol', 'ul'].includes(getTagName(child))
            ));
            const offset = nestedListIndex >= 0 ? nestedListIndex : children.length;
            return this.#createBoundary(element, offset, this.segments.length + 1, 'inside-list-item');
        }
        return this.#safeAfterElement(element, `after-${kind}`);
    }

    #safeContainerEnd(container, kind) {
        if (container === this.root || kind === 'message') {
            return this.#createBoundary(container, this.#getChildNodes(container).length, this.segments.length + 1, 'message-end');
        }
        if (kind === 'list-item') {
            return this.#safeBlockEnd(container, kind);
        }
        return this.#createBoundary(container, this.#getChildNodes(container).length, this.segments.length + 1, 'container-end');
    }

    #createBoundaryBeforeDescendant(container, descendant, order) {
        const parent = getParentNode(descendant);
        if (parent === container) {
            return this.#createBoundary(container, this.#getChildIndex(container, descendant), order, 'before-br');
        }
        // Preserve the exact break node. Projection splits its inline ancestors
        // at this point, keeping controls outside links and both text halves styled.
        return Object.freeze({
            container,
            inlineBoundaryNode: descendant,
            order,
            kind: 'before-inline-break',
            key: `${this.#getNodeId(container)}:inline:${this.#getNodeId(descendant)}`,
        });
    }

    #safeAfterElement(element, kind) {
        const parent = getParentNode(element);
        if (!parent) {
            return this.#createBoundary(this.root, this.#getChildNodes(this.root).length, this.segments.length + 1, 'message-end');
        }
        return this.#createBoundary(parent, this.#getChildIndex(parent, element) + 1, this.segments.length + 1, kind);
    }

    #createBoundary(container, offset, order, kind) {
        if (!container) return null;
        const children = this.#getChildNodes(container);
        const safeOffset = Math.min(children.length, Math.max(0, Number(offset) || 0));
        const previousNode = findStableBoundaryNode(children, safeOffset - 1, -1);
        const nextNode = findStableBoundaryNode(children, safeOffset, 1);
        return Object.freeze({
            container,
            offset: safeOffset,
            previousNode,
            nextNode,
            order: Math.max(0, Number(order) || 0),
            kind: String(kind || 'boundary'),
            key: `${this.#getNodeId(container)}:${this.#getNodeId(previousNode)}>${this.#getNodeId(nextNode)}`,
        });
    }

    #getChildNodes(node) {
        if (!this.#childLists || !node || typeof node !== 'object') return getChildNodes(node);
        let children = this.#childLists.get(node);
        if (!children) {
            children = getChildNodes(node);
            this.#childLists.set(node, children);
        }
        return children;
    }

    #getChildIndex(parent, child) {
        if (!this.#childIndexes || !parent || typeof parent !== 'object') return getChildIndex(parent, child);
        let indexes = this.#childIndexes.get(parent);
        if (!indexes) {
            const children = this.#getChildNodes(parent);
            indexes = new Map();
            for (let index = 0; index < children.length; index++) indexes.set(children[index], index);
            this.#childIndexes.set(parent, indexes);
        }
        return indexes.get(child) ?? this.#getChildNodes(parent).length;
    }

    #getNodeId(node) {
        if (!node || (typeof node !== 'object' && typeof node !== 'function')) return 'none';
        let id = this.#nodeIds.get(node);
        if (!id) {
            id = this.#nextNodeId++;
            this.#nodeIds.set(node, id);
        }
        return id;
    }
}

export function createRenderedMessageIndex(root) {
    return new RenderedMessageIndex(root);
}

export function getOrCreateRenderedMessageIndex(root) {
    if (!root || (typeof root !== 'object' && typeof root !== 'function')) {
        return new RenderedMessageIndex(root);
    }
    let index = renderedMessageIndexCache.get(root);
    if (!index) {
        index = new RenderedMessageIndex(root);
        renderedMessageIndexCache.set(root, index);
    }
    return index;
}

export function invalidateRenderedMessageIndex(root) {
    if (!root || (typeof root !== 'object' && typeof root !== 'function')) return false;
    return renderedMessageIndexCache.delete(root);
}

export function resolveRenderedMessageBoundaryOffset(boundary) {
    const container = boundary?.container;
    if (!container) return 0;
    const children = getChildNodes(container);
    const nextIndex = boundary?.nextNode ? children.indexOf(boundary.nextNode) : -1;
    if (nextIndex >= 0) return nextIndex;
    const previousIndex = boundary?.previousNode ? children.indexOf(boundary.previousNode) : -1;
    if (previousIndex >= 0) return previousIndex + 1;
    return Math.min(children.length, Math.max(0, Number(boundary?.offset) || 0));
}

function hasCompleteClosedStructuralIdentity(descriptor) {
    const sourceClosedBlockCount = Number(descriptor?.sourceClosedBlockCount);
    return Number.isInteger(sourceClosedBlockCount)
        && sourceClosedBlockCount > 0
        && typeof descriptor?.sourceHasTrailingUnclosedBlock === 'boolean'
        && Number.isInteger(Number(descriptor?.layoutOccurrence))
        && Number(descriptor.layoutOccurrence) >= 0
        && Number.isInteger(Number(descriptor?.sourceLayoutMatchCount))
        && Number(descriptor.sourceLayoutMatchCount) > 0
        && Boolean(String(descriptor?.sourceClosedLayoutSequenceHash ?? ''));
}

function createPendingSegment(kind, container) {
    return { kind, container, textNodes: [] };
}

function appendTextNode(pending, node) {
    if (!pending || !isTextNode(node)) return;
    pending.textNodes.push(node);
}

function collectAcceptedTextNodes(node, output) {
    if (isTextNode(node)) {
        output.push(node);
        return;
    }
    if (!isElementNode(node) || shouldSkipSubtree(node)) return;
    for (const child of getChildNodes(node)) collectAcceptedTextNodes(child, output);
}

function collectTableRows(node, rootTable, output) {
    if (!isElementNode(node) || shouldSkipSubtree(node)) return;
    for (const child of getChildNodes(node)) {
        if (!isElementNode(child) || shouldSkipSubtree(child)) continue;
        const tagName = getTagName(child);
        if (tagName === 'table' && child !== rootTable) continue;
        if (tagName === 'tr') {
            output.push(child);
            continue;
        }
        collectTableRows(child, rootTable, output);
    }
}

export function findStableBoundaryNode(children, startIndex, step) {
    for (
        let index = startIndex;
        index >= 0 && index < children.length;
        index += step
    ) {
        const node = children[index];
        if (!isProjectionNode(node)) return node;
    }
    return null;
}

function isSemanticBlockElement(node) {
    if (!isElementNode(node)) return false;
    const tagName = getTagName(node);
    return tagName === 'table'
        || tagName === 'pre'
        || tagName === 'li'
        || tagName === 'hr'
        || ATOMIC_BLOCK_TAGS.has(tagName)
        || CONTAINER_TAGS.has(tagName);
}

function semanticKindForTag(tagName) {
    if (HEADING_TAGS.has(tagName)) return 'heading';
    if (tagName === 'p') return 'paragraph';
    return tagName || 'block';
}

function shouldSkipSubtree(node) {
    if (!isElementNode(node)) return false;
    return isHardExcludedSubtree(node) || isProjectionNode(node);
}

function isHardExcludedSubtree(node) {
    return isElementNode(node) && HARD_SKIP_TAGS.has(getTagName(node));
}

function isProjectionNode(node) {
    if (!isElementNode(node)) return false;

    return PROJECTION_CLASS_PATTERN.test(getAttribute(node, 'class') ?? node.className ?? '')
        || hasAttribute(node, 'data-memorytable-async-projection-block')
        || hasAttribute(node, 'data-memorytable-segment-anchor');
}

function hasAttribute(node, name) {
    if (!node) return false;
    if (typeof node.hasAttribute === 'function') return node.hasAttribute(name);
    return Object.prototype.hasOwnProperty.call(node.attribs || {}, name);
}

function getAttribute(node, name) {
    if (!node) return null;
    if (typeof node.getAttribute === 'function') return node.getAttribute(name);
    return node.attribs?.[name] ?? null;
}

function getTagName(node) {
    return String(node?.localName || node?.tagName || node?.name || '').toLowerCase();
}

function getChildNodes(node) {
    return Array.from(node?.childNodes || node?.children || []);
}

function getParentNode(node) {
    return node?.parentNode || node?.parent || null;
}

function getChildIndex(parent, child) {
    const index = getChildNodes(parent).indexOf(child);
    return index >= 0 ? index : getChildNodes(parent).length;
}

function getTextNodeValue(node) {
    return String(node?.nodeValue ?? node?.data ?? node?.textContent ?? '');
}

function collectPreformattedTextModel(root) {
    const parts = [];
    const textRuns = [];
    const cursor = { offset: 0 };
    appendPreformattedText(root, parts, textRuns, cursor);
    return Object.freeze({
        text: parts.join(''),
        textRuns: Object.freeze(textRuns),
        contentContainer: findPreformattedContentContainer(root) || root,
    });
}

function appendPreformattedText(node, parts, textRuns, cursor) {
    if (isTextNode(node)) {
        const value = getTextNodeValue(node);
        if (!value) return;
        const start = cursor.offset;
        parts.push(value);
        cursor.offset += value.length;
        textRuns.push(Object.freeze({
            kind: 'text',
            node,
            start,
            end: cursor.offset,
        }));
        return;
    }
    if (!isElementNode(node) || isProjectionNode(node)) return;

    const tagName = getTagName(node);
    if (tagName === 'br') {
        const start = cursor.offset;
        parts.push('\n');
        cursor.offset += 1;
        textRuns.push(Object.freeze({
            kind: 'break',
            node,
            start,
            end: cursor.offset,
        }));
        return;
    }
    if (['button', 'script', 'style', 'textarea'].includes(tagName)) return;
    for (const child of getChildNodes(node)) {
        appendPreformattedText(child, parts, textRuns, cursor);
    }
}

function findPreformattedContentContainer(root) {
    if (!isElementNode(root) || isProjectionNode(root)) return null;
    if (getTagName(root) === 'code') return root;
    for (const child of getChildNodes(root)) {
        const match = findPreformattedContentContainer(child);
        if (match) return match;
    }
    return null;
}

function collectPreformattedLineBoundaryOffsets(text) {
    const offsets = [];
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (character !== '\n' && character !== '\r') continue;
        if (character === '\r' && text[index + 1] === '\n') index++;
        offsets.push(index + 1);
    }
    offsets.push(text.length);
    return Object.freeze(offsets);
}

function resolvePreformattedDomPoint(textRuns, fallbackContainer, textOffset) {
    const offset = Number(textOffset);
    if (!Number.isInteger(offset) || offset < 0) return null;
    const runs = Array.isArray(textRuns) ? textRuns : [];
    const totalLength = runs.length > 0 ? Number(runs.at(-1)?.end) : 0;
    if (offset > totalLength) return null;

    for (const run of runs) {
        if (run.kind === 'text' && offset >= run.start && offset <= run.end) {
            return {
                textNode: run.node,
                textOffset: offset - run.start,
            };
        }
        if (run.kind !== 'break') continue;
        const parent = getParentNode(run.node);
        if (!parent) continue;
        const childIndex = getChildIndex(parent, run.node);
        if (offset === run.start) return { container: parent, offset: childIndex };
        if (offset === run.end) return { container: parent, offset: childIndex + 1 };
    }

    if (offset !== 0 || !fallbackContainer) return null;
    return { container: fallbackContainer, offset: 0 };
}

function isElementNode(node) {
    return node?.nodeType === 1 || node?.type === 'tag';
}

function isTextNode(node) {
    return node?.nodeType === 3 || node?.type === 'text';
}
