/**
 * One global, narrow observer for SillyTavern's `#chat` subtree.
 *
 * The core observer treats a SillyTavern mutation batch as the host DOM commit
 * boundary. Affected roots are projected immediately in the same microtask
 * checkpoint so retained image wrappers are restored before browser rendering.
 * MemoryTable's own synchronous writes are consumed as exact MutationRecord
 * transactions instead of suppressing a root for a timer-based interval.
 *
 * @module core/messageMutationObserver
 */

import {
    configureDomMutationTransactionController,
} from './domMutationOwnership.js';
import { invalidateRenderedMessageIndex } from './renderedMessageIndex.js';

let observer = null;
let observedChatRoot = null;
let commitProcessRootRef = null;
let removedNodesHandler = null;
let ownedTransactionDepth = 0;
let ownedRootDepth = new WeakMap();
const activeOwnedRoots = new Set();
let drainingPendingRecords = false;
const OWNED_PROJECTION_SELECTOR = [
    '.memorytable-nai-wrapper',
    '.memorytable-nai-live-area',
    '.memorytable-token-patch',
    '.memorytable-async-projection-boundary',
    '.memorytable-async-projection-block-container',
    '[data-memorytable-async-projection-block]',
    '[data-memorytable-segment-anchor]',
].join(',');

export function setMessageMutationRemovedNodesHandler(handler) {
    removedNodesHandler = typeof handler === 'function' ? handler : null;
}

export function setupMessageMutationObserver({
    commitProcessRoot,
    chatRoot = getChatRoot(),
    MutationObserverCtor = globalThis.MutationObserver,
} = {}) {
    if (!chatRoot) return false;
    if (observer && observedChatRoot === chatRoot) {
        commitProcessRootRef = typeof commitProcessRoot === 'function'
            ? commitProcessRoot
            : null;
        return true;
    }
    disconnectMessageMutationObserver();

    commitProcessRootRef = typeof commitProcessRoot === 'function'
        ? commitProcessRoot
        : null;
    observer = createChatMessageMutationObserver({
        chatRoot,
        commitProcessRoot: root => commitProcessRootRef?.(root),
        MutationObserverCtor,
        collectRemovedNodes: nodes => removedNodesHandler?.(nodes) || 0,
    });
    observedChatRoot = observer ? chatRoot : null;

    if (!observer) {
        commitProcessRootRef = null;
        return false;
    }

    configureDomMutationTransactionController({
        begin: beginOwnedDomMutation,
        end: endOwnedDomMutation,
    });
    return true;
}

export function createChatMessageMutationObserver({
    chatRoot,
    commitProcessRoot,
    MutationObserverCtor = globalThis.MutationObserver,
    collectRemovedNodes = null,
} = {}) {
    if (!chatRoot || typeof MutationObserverCtor !== 'function') return null;

    const instance = new MutationObserverCtor(mutations => {
        processMutationRecords(mutations, {
            commitProcessRoot,
            collectRemovedNodes,
            source: 'host',
        });
    });
    instance.observe(chatRoot, { childList: true, subtree: true, characterData: true });
    return instance;
}

export function disconnectMessageMutationObserver() {
    observer?.disconnect?.();
    observer = null;
    observedChatRoot = null;
    commitProcessRootRef = null;
    activeOwnedRoots.clear();
    ownedRootDepth = new WeakMap();
    ownedTransactionDepth = 0;
    drainingPendingRecords = false;
    configureDomMutationTransactionController(null);
}

function processMutationRecords(records, {
    suppressedRoots = null,
    commitProcessRoot = commitProcessRootRef,
    collectRemovedNodes = nodes => removedNodesHandler?.(nodes) || 0,
    source = 'host',
} = {}) {
    const roots = new Set();
    const removedNodes = [];

    for (const mutation of records || []) {
        if (mutation.type === 'childList') {
            for (const node of mutation.removedNodes || []) {
                removedNodes.push(node);
            }

            // Image status/output updates are plugin-owned view mutations. They
            // cannot change semantic message text, so treating each completed
            // image as a host commit would invalidate the long-message index and
            // recursively project the whole message again.
            if (isInsideOwnedProjection(mutation.target)) continue;

            collectMessageTextRootsFromNode(roots, mutation.target);
            for (const node of mutation.addedNodes || []) {
                collectMessageTextRootsFromNode(roots, node, true);
            }
            continue;
        }

        if (mutation.type === 'characterData') {
            if (isInsideOwnedProjection(mutation.target)) continue;
            collectMessageTextRootsFromNode(roots, mutation.target);
        }
    }

    if (removedNodes.length > 0) {
        collectRemovedNodes?.(removedNodes);
    }

    for (const root of roots) {
        if (suppressedRoots?.has(root)) continue;
        invalidateRenderedMessageIndex(root);
        commitProcessRoot?.(root, source);
    }
}

function beginOwnedDomMutation(root) {
    const messageRoot = normalizeMessageTextRoot(root);
    if (!messageRoot || !observer) return null;

    if (ownedTransactionDepth === 0 && !drainingPendingRecords) {
        flushQueuedHostMutationRecords();
    }

    ownedTransactionDepth++;
    incrementOwnedRoot(messageRoot);

    return {
        root: messageRoot,
        finished: false,
    };
}

function endOwnedDomMutation(token) {
    if (!token || token.finished) return;
    token.finished = true;

    const suppressedRoots = new Set(activeOwnedRoots);

    try {
        const ownedRecords = observer?.takeRecords?.() || [];
        if (ownedRecords.length > 0) {
            processMutationRecords(ownedRecords, {
                source: 'memorytable-owned-drain',
                suppressedRoots,
            });
        }
    } finally {
        decrementOwnedRoot(token.root);
        ownedTransactionDepth = Math.max(0, ownedTransactionDepth - 1);
    }
}

function flushQueuedHostMutationRecords() {
    if (!observer || drainingPendingRecords) return;

    const pending = observer.takeRecords?.() || [];
    if (pending.length === 0) return;

    drainingPendingRecords = true;
    try {
        processMutationRecords(pending, {
            source: 'host-drain-before-owned-write',
        });
    } finally {
        drainingPendingRecords = false;
    }
}

function incrementOwnedRoot(root) {
    const current = ownedRootDepth.get(root) || 0;
    ownedRootDepth.set(root, current + 1);
    activeOwnedRoots.add(root);
}

function decrementOwnedRoot(root) {
    const current = ownedRootDepth.get(root) || 0;
    if (current <= 1) {
        ownedRootDepth.delete(root);
        activeOwnedRoots.delete(root);
        return;
    }

    ownedRootDepth.set(root, current - 1);
}

function isInsideOwnedProjection(node) {
    let element = isElementNode(node) ? node : node?.parentElement;
    while (isElementNode(element)) {
        if (element.matches?.(OWNED_PROJECTION_SELECTOR)) return true;
        element = element.parentElement || element.parentNode || element.parent || null;
    }
    return false;
}

function collectMessageTextRootsFromNode(roots, node, includeDescendants = false) {
    const element = isElementNode(node) ? node : node?.parentElement;
    if (!element) return;

    const closestRoot = element.matches?.('.mes_text')
        ? element
        : element.closest?.('.mes_text');
    if (closestRoot) {
        roots.add(closestRoot);
        return;
    }

    // A changed ancestor does not imply that its existing messages changed.
    // Descendants matter only inside a newly inserted subtree.
    if (includeDescendants) {
        for (const root of element.querySelectorAll('.mes_text')) roots.add(root);
    }
}

function normalizeMessageTextRoot(root) {
    if (!isElementNode(root)) return null;
    if (root.matches?.('.mes_text')) return root;
    return root.closest?.('.mes_text') || null;
}

function isElementNode(node) {
    return node?.nodeType === 1 || Boolean(node?.matches && node?.querySelectorAll);
}

function getChatRoot() {
    return document.querySelector('#chat');
}
