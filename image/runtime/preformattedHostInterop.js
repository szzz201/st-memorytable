/**
 * Keep source markers and image nodes across SillyTavern's highlight.js rewrite.
 * Coordinates refer to the code's plain text, excluding plugin image controls.
 */
const TOKEN_PATCH_ATTR = 'data-memorytable-token-patch';
const TOKEN_PATCH_SELECTOR = '.memorytable-token-patch';
const TRANSIENT_PROJECTION_SELECTOR = [
    '.memorytable-async-projection-boundary',
    '.memorytable-async-projection-block-container',
    '.memorytable-nai-wrapper',
    '.memorytable-nai-live-area',
    '[data-memorytable-async-projection-block]',
    '[data-memorytable-segment-anchor]',
].join(',');

const registeredHighlighters = new WeakSet();
const pendingHighlights = new WeakMap();
const scheduledRoots = new WeakSet();

export function setupPreformattedHostInterop({
    highlighter,
    collectDetachedWrappers = () => 0,
    commitRootProjection,
    beforeTextRewrite = () => null,
    queueMicrotaskFn = queueMicrotask,
}) {
    if (registeredHighlighters.has(highlighter)) return false;

    highlighter.addPlugin({
        'before:highlightElement': ({ el }) => {
            // highlight.js fires this hook BEFORE its already-highlighted check.
            // In that case no rewrite and no after hook will follow.
            if (el.dataset.highlighted) return;
            if (!el.querySelector(`${TOKEN_PATCH_SELECTOR},${TRANSIENT_PROJECTION_SELECTOR}`)) return;
            const finishTextRewrite = beforeTextRewrite(el);
            try {
                pendingHighlights.set(el, {
                    ...prepareForHighlight(el, collectDetachedWrappers),
                    finishTextRewrite,
                });
            } catch (error) {
                finishTextRewrite?.();
                throw error;
            }
        },
        'after:highlightElement': ({ el }) => {
            const pending = pendingHighlights.get(el);
            if (!pending) return;
            pendingHighlights.delete(el);
            try {
                restoreTokenPatches(el, pending.placements);
                schedulePostHighlightProjection(el, commitRootProjection, queueMicrotaskFn);
            } finally {
                pending.finishTextRewrite?.();
            }
        },
    });

    registeredHighlighters.add(highlighter);
    return true;
}

function prepareForHighlight(code, collectDetachedWrappers) {
    // Measure every patch in one walk before changing any nodes.
    const patches = [];
    let offset = 0;
    const stack = [...code.childNodes].reverse();
    while (stack.length) {
        const node = stack.pop();
        if (node.nodeType === 3) {
            offset += node.data.length;
            continue;
        }
        if (node.nodeType !== 1 || node.matches(TRANSIENT_PROJECTION_SELECTOR)) continue;
        if (node.matches(TOKEN_PATCH_SELECTOR)) {
            const id = node.getAttribute(TOKEN_PATCH_ATTR);
            if (!id) throw new Error('代码块中的宏替换标记缺少身份');
            const text = node.textContent;
            patches.push({ node, id, offset, text });
            offset += text.length;
            continue;
        }
        for (let index = node.childNodes.length - 1; index >= 0; index--) stack.push(node.childNodes[index]);
    }

    const projectionNodes = [...code.querySelectorAll(TRANSIENT_PROJECTION_SELECTOR)]
        .filter(node => {
            for (let parent = node.parentElement; parent !== code; parent = parent.parentElement) {
                if (parent.matches(TRANSIENT_PROJECTION_SELECTOR)) return false;
            }
            return true;
        });
    for (const patch of patches) patch.node.replaceWith(code.ownerDocument.createTextNode(patch.text));
    for (const node of projectionNodes) node.remove();
    if (projectionNodes.length) collectDetachedWrappers(projectionNodes);
    return { placements: patches.map(({ id, offset, text }) => ({ id, offset, text })) };
}

function restoreTokenPatches(code, placements) {
    const doc = code.ownerDocument;
    // Restoring later patches first leaves all earlier text coordinates intact.
    for (const placement of [...placements].reverse()) {
        const start = resolveTextPoint(code, placement.offset);
        const end = resolveTextPoint(code, placement.offset + placement.text.length);
        const range = doc.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const marker = doc.createElement('span');
        marker.className = 'memorytable-token-patch';
        marker.setAttribute(TOKEN_PATCH_ATTR, placement.id);
        if (placement.text) marker.appendChild(range.extractContents());
        else range.collapse(true);
        range.insertNode(marker);
    }
}

function resolveTextPoint(root, target) {
    let cursor = 0;
    let lastTextNode = null;
    const stack = [...root.childNodes].reverse();
    while (stack.length) {
        const node = stack.pop();
        if (node.nodeType === 3) {
            const end = cursor + node.data.length;
            if (target <= end) return { node, offset: target - cursor };
            cursor = end;
            lastTextNode = node;
            continue;
        }
        if (node.nodeType !== 1 || node.matches(TRANSIENT_PROJECTION_SELECTOR) || node.matches(TOKEN_PATCH_SELECTOR)) continue;
        for (let index = node.childNodes.length - 1; index >= 0; index--) stack.push(node.childNodes[index]);
    }

    if (target !== cursor) throw new Error(`高亮后的代码文本无法定位宏替换边界：${target}`);
    return lastTextNode
        ? { node: lastTextNode, offset: lastTextNode.data.length }
        : { node: root, offset: root.childNodes.length };
}

function schedulePostHighlightProjection(code, commitRootProjection, queueMicrotaskFn) {
    const root = code.closest('.mes_text');
    if (!root || scheduledRoots.has(root)) return;
    scheduledRoots.add(root);
    queueMicrotaskFn(() => {
        scheduledRoots.delete(root);
        if (root.isConnected) commitRootProjection(root, 'highlight-complete');
    });
}
