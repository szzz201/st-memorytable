import { resolveRenderedMessageBoundaryOffset } from '../../projection/renderedMessageIndex.js';

const PROJECTION_BOUNDARY_ATTR = 'data-memorytable-async-projection-boundary';

const projectionBlockPlacementState = new WeakMap();
const insertionRanges = new WeakMap();

export function createProjectionBoundaryContainer(doc, boundaryKey) {
    const container = doc.createElement('span');
    container.className = 'memorytable-async-projection-boundary';
    container.setAttribute(PROJECTION_BOUNDARY_ATTR, String(boundaryKey || ''));
    return container;
}

export function findProjectionBoundaryContainer(blockContainers, preferredBoundaryKey = '') {
    let fallback = null;
    for (const blockContainer of blockContainers) {
        const parent = blockContainer?.parentNode || blockContainer?.parent || null;
        if (!parent) continue;
        const boundaryKey = readProjectionBoundaryKey(parent);
        if (boundaryKey === null) continue;
        fallback ||= parent;
        if (!preferredBoundaryKey || boundaryKey === preferredBoundaryKey) return parent;
    }
    return fallback;
}

function readProjectionBoundaryKey(container) {
    if (!container) return null;
    const hasBoundaryAttribute = typeof container.hasAttribute === 'function'
        ? container.hasAttribute(PROJECTION_BOUNDARY_ATTR)
        : container.dataset?.memorytableAsyncProjectionBoundary !== undefined;
    if (!hasBoundaryAttribute) return null;
    return String(
        container.getAttribute?.(PROJECTION_BOUNDARY_ATTR)
        ?? container.dataset?.memorytableAsyncProjectionBoundary
        ?? '',
    );
}

export function getStableProjectionBoundaryKey(blockContainer, block, renderedIndex) {
    if (!blockContainer) return '';
    const state = projectionBlockPlacementState.get(blockContainer);
    if (
        !state
        || state.renderedIndex !== renderedIndex
        || state.placementSignature !== block.placementSignature
    ) {
        return '';
    }
    const boundaryContainer = findProjectionBoundaryContainer([blockContainer]);
    const boundaryKey = readProjectionBoundaryKey(boundaryContainer);
    return boundaryKey !== null && boundaryKey === state.boundaryKey
        ? boundaryKey
        : '';
}

export function rememberProjectionBlockPlacement(blockContainer, block, renderedIndex, boundaryKey) {
    projectionBlockPlacementState.set(blockContainer, {
        renderedIndex,
        placementSignature: block.placementSignature,
        boundaryKey: String(boundaryKey || ''),
    });
}

export function hasSameChildOrder(container, desiredChildren) {
    const currentChildren = Array.from(container?.children || container?.childNodes || []);
    return currentChildren.length === desiredChildren.length
        && currentChildren.every((child, index) => child === desiredChildren[index]);
}

export function replaceProjectionBoundaryChildren(container, children) {
    if (typeof container?.replaceChildren === 'function') {
        container.replaceChildren(...children);
        return;
    }
    while (container?.firstChild) container.removeChild?.(container.firstChild);
    for (const child of children) container?.appendChild?.(child);
}

export function isProjectionBoundaryAtPosition(container, boundary) {
    if (boundary.inlineBoundaryNode) {
        const next = getInlineBoundaryBranch(boundary);
        return container.parentNode === boundary.container && container.nextSibling === next;
    }
    if (boundary?.textNode) {
        const textNode = boundary.textNode;
        const parent = textNode?.parentNode || textNode?.parent || null;
        if (!parent || container?.parentNode !== parent) return false;
        const siblings = Array.from(parent.childNodes || parent.children || []);
        const containerIndex = siblings.indexOf(container);
        const textNodeIndex = siblings.indexOf(textNode);
        if (containerIndex < 0 || textNodeIndex < 0) return false;
        const textLength = String(textNode.nodeValue ?? textNode.data ?? '').length;
        const textOffset = Number(boundary.textOffset);
        if (textOffset === 0 && textLength > 0) return containerIndex + 1 === textNodeIndex;
        if (textOffset === textLength) return containerIndex === textNodeIndex + 1;
        return false;
    }

    const parent = container?.parentNode || container?.parent || null;
    if (!parent || parent !== boundary?.container) return false;
    const siblings = Array.from(parent.childNodes || parent.children || []);
    const index = siblings.indexOf(container);
    if (index < 0) return false;

    const hasStableNeighbor = Boolean(boundary?.previousNode || boundary?.nextNode);
    if (hasStableNeighbor) {
        const previousIndex = boundary.previousNode ? siblings.indexOf(boundary.previousNode) : -1;
        const nextIndex = boundary.nextNode ? siblings.indexOf(boundary.nextNode) : -1;
        if (boundary.previousNode && previousIndex < 0) return false;
        if (boundary.nextNode && nextIndex < 0) return false;
        return (!boundary.previousNode || index > previousIndex)
            && (!boundary.nextNode || index < nextIndex);
    }

    const offset = resolveRenderedMessageBoundaryOffset(boundary);
    const kind = String(boundary.kind || '');
    if (kind === 'message-start' || kind.startsWith('after-')) {
        return index === offset;
    }
    if (
        kind === 'message-end'
        || kind === 'container-end'
        || kind === 'inside-list-item'
        || kind.startsWith('before-')
    ) {
        return index + 1 === offset;
    }
    return index === offset || index + 1 === offset;
}

export function moveProjectionBoundaryToPosition(doc, container, boundary) {
    const previousParent = container?.parentNode || container?.parent || null;
    const previousSiblings = Array.from(previousParent?.childNodes || previousParent?.children || []);
    const previousIndex = previousSiblings.indexOf(container);
    let offset = boundary?.textNode || boundary?.inlineBoundaryNode
        ? null : resolveRenderedMessageBoundaryOffset(boundary);
    if (previousParent && previousIndex >= 0) {
        previousParent.removeChild?.(container);
        if (
            offset !== null
            && previousParent === boundary?.container
            && previousIndex < offset
        ) offset--;
    }

    const fragment = doc.createDocumentFragment();
    fragment.appendChild(container);
    insertProjectionGroupAtBoundary(
        doc,
        offset === null ? boundary : { ...boundary, offset },
        fragment,
    );
}

function insertProjectionGroupAtBoundary(doc, boundary, fragment) {
    if (!doc || !boundary?.container || !fragment) return false;
    if (boundary.inlineBoundaryNode) {
        let trailing = boundary.inlineBoundaryNode;
        // Split only the inline ancestor chain. Move original descendant nodes,
        // preserve their order and formatting, and keep the image outside links.
        while (trailing.parentNode !== boundary.container) {
            const parent = trailing.parentNode;
            if (!trailing.previousSibling) {
                trailing = parent;
                continue;
            }
            const continuation = parent.cloneNode(false);
            continuation.removeAttribute('id');
            while (trailing) {
                const next = trailing.nextSibling;
                continuation.appendChild(trailing);
                trailing = next;
            }
            parent.parentNode.insertBefore(continuation, parent.nextSibling);
            trailing = continuation;
        }
        boundary.container.insertBefore(fragment, trailing);
        return true;
    }
    // Each live Range makes later text splits more expensive, even when its
    // message body was detached. Reuse the insertion point across frames.
    let range = insertionRanges.get(doc);
    if (!range) {
        range = doc.createRange();
        insertionRanges.set(doc, range);
    }
    try {
        if (boundary.textNode) range.setStart(boundary.textNode, boundary.textOffset);
        else range.setStart(boundary.container, resolveRenderedMessageBoundaryOffset(boundary));
        range.collapse(true);
        range.insertNode(fragment);
    } finally {
        range.setStart(doc, 0);
        range.collapse(true);
    }
    return true;
}

function getInlineBoundaryBranch(boundary) {
    let branch = boundary.inlineBoundaryNode;
    while (branch.parentNode !== boundary.container) branch = branch.parentNode;
    return branch;
}
