/** Preserve the reader's text position (or bottom-follow) across layout commits.
 * One snapshot per chat/frame. Text coordinates ignore image controls and remain
 * valid when the host wraps or splits text nodes during formatting. The host and
 * other extensions may also replace a whole body before the frame ends; the last
 * known coordinate then finds the same text in the new nodes.
 */
let shouldFollowBottom = () => false;
const states = new WeakMap();
const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function configureChatReadingPosition({ followBottom }) {
    shouldFollowBottom = followBottom;
}

export function withChatReadingPosition(root, callback) {
    const release = beginChatReadingPosition(root);
    try { return callback(); } finally { release(); }
}

// A lease may span the host's async formatting step. User input invalidates its
// snapshot; releasing an old lease never restores another chat or branch.
export function beginChatReadingPosition(root, { rewritesText = false } = {}) {
    const chat = root?.closest('#chat');
    if (!chat?.isConnected) return () => {};
    const view = chat.ownerDocument.defaultView;
    let state = states.get(chat);
    if (!state) {
        state = { depth: 0, rewriteDepth: 0, snapshot: null, frame: null, disposed: false, pointerId: null,
            userScrolling: false, scrollMoved: false, inputFrame: null };
        const invalidate = event => {
            if (event.type === 'keydown' && !scrollKeys.has(event.key)) return;
            if (event.type === 'pointerdown') state.pointerId = event.pointerId;
            state.snapshot = null;
            state.userScrolling = true;
            state.scrollMoved = false;
            // A wheel/key event at an edge may produce no scroll and therefore
            // no scrollend. Scroll steps run before animation-frame callbacks.
            if (state.inputFrame === null) state.inputFrame = view.requestAnimationFrame(() => {
                state.inputFrame = null;
                if (!state.scrollMoved) state.userScrolling = false;
            });
        };
        const releasePointer = event => {
            if (state.pointerId !== event.pointerId) return;
            state.pointerId = null;
            // Touch scrolling transfers the pointer to the browser before its
            // first scroll event. Keep ownership through that hand-off.
            if (event.type === 'pointercancel') invalidate(event);
        };
        const onScroll = () => {
            if (!state.userScrolling && state.pointerId === null) return;
            state.scrollMoved = true;
            state.userScrolling = true;
            state.snapshot = null;
        };
        const onScrollEnd = () => {
            state.userScrolling = false;
            state.scrollMoved = false;
        };
        state.invalidate = invalidate;
        state.releasePointer = releasePointer;
        state.onScroll = onScroll;
        state.onScrollEnd = onScrollEnd;
        for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
            chat.addEventListener(type, invalidate, { capture: true, passive: true });
        }
        for (const type of ['pointerup', 'pointercancel']) {
            chat.ownerDocument.addEventListener(type, releasePointer, { capture: true, passive: true });
        }
        chat.addEventListener('scroll', onScroll, { passive: true });
        chat.addEventListener('scrollend', onScrollEnd, { passive: true });
        states.set(chat, state);
    }
    // User ownership spans continuous wheel/touch motion and inertia, as well
    // as a held scrollbar. New stream frames cannot recapture it mid-gesture.
    // Nested writes must not measure layout while retained images are detached.
    if (state.depth === 0 && !state.snapshot && state.pointerId === null && !state.userScrolling) {
        state.snapshot = capturePosition(chat);
    }
    // Owned image writes use a live Range, which follows text splits/removals.
    // A host text rewrite explicitly serializes that range to a text coordinate
    // and rebinds it at commit. Nested formatting belongs to the outer rewrite.
    const outerRewrite = rewritesText && state.rewriteDepth === 0;
    const rebindText = outerRewrite ? trackReadingText(state, root) : null;
    const releaseLayout = outerRewrite ? holdTextRewriteLayout(root) : null;
    if (rewritesText) state.rewriteDepth++;
    state.depth++;
    return () => {
        releaseLayout?.();
        if (state.disposed) return;
        if (rewritesText) state.rewriteDepth--;
        state.depth--;
        rebindText?.();
        if (state.depth || !state.snapshot || state.frame !== null) return;
        state.frame = view.requestAnimationFrame(() => {
            state.frame = null;
            if (state.depth) return; // A host commit is still in progress.
            const snapshot = state.snapshot;
            state.snapshot = null;
            if (!state.disposed && chat.isConnected && snapshot) restorePosition(chat, snapshot);
        });
    };
}

// An image update and a stream frame can share the same paint. Replacing
// the reader's text node collapses a live Range before the scheduled restore.
// Only an already pending position needs tracking during incremental writes.
export function trackPendingReadingText(root) {
    const state = states.get(root.closest('#chat'));
    return state && !state.rewriteDepth ? trackReadingText(state, root) : null;
}

// 换成另一条回复后，旧正文里的位置没有对应内容，不再用于恢复滚动。
export function discardReadingPosition(root) {
    const state = states.get(root.closest('#chat'));
    if (state?.snapshot?.root === root) state.snapshot = null;
}

function trackReadingText(state, root) {
    const snapshot = state.snapshot;
    if (!snapshot?.range || !root.contains(snapshot.range.startContainer)) return null;
    snapshot.offset = measureReadingTextOffset(snapshot.root, snapshot.range) ?? snapshot.offset;
    return () => {
        if (state.snapshot !== snapshot) return;
        state.snapshot = null;
        snapshot.range = resolveReadingTextRange(snapshot.root, snapshot.offset);
        state.snapshot = snapshot;
    };
}

function holdTextRewriteLayout(root) {
    const { style } = root;
    const minHeight = style.minHeight, overflowAnchor = style.overflowAnchor;
    // The host temporarily replaces decoded images with text placeholders.
    // Keep the committed height until those same nodes are reattached: otherwise
    // native scroll clamping/anchoring changes the viewport before our commit.
    style.minHeight = root.ownerDocument.defaultView.getComputedStyle(root).height;
    style.overflowAnchor = 'none';
    return () => {
        style.minHeight = minHeight;
        style.overflowAnchor = overflowAnchor;
    };
}

export function resetChatReadingPosition(chat = globalThis.document?.getElementById?.('chat')) {
    const state = chat && states.get(chat);
    if (!state) return;
    state.disposed = true;
    state.snapshot = null;
    if (state.frame !== null) chat.ownerDocument.defaultView.cancelAnimationFrame(state.frame);
    if (state.inputFrame !== null) chat.ownerDocument.defaultView.cancelAnimationFrame(state.inputFrame);
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
        chat.removeEventListener(type, state.invalidate, { capture: true });
    }
    for (const type of ['pointerup', 'pointercancel']) {
        chat.ownerDocument.removeEventListener(type, state.releasePointer, { capture: true });
    }
    chat.removeEventListener('scroll', state.onScroll);
    chat.removeEventListener('scrollend', state.onScrollEnd);
    states.delete(chat);
}

function capturePosition(chat) {
    const height = chat.clientHeight;
    if (!height) return null;
    // Match the host's 5px bottom threshold. Its preference also excludes the
    // special single-message layout, which owns its own scroll policy.
    if (shouldFollowBottom() && Math.abs(chat.scrollHeight - height - chat.scrollTop) < 5) {
        return { bottom: true };
    }
    const doc = chat.ownerDocument;
    const rect = chat.getBoundingClientRect();
    const x = rect.left + chat.clientWidth / 2;
    const y = Math.max(0, rect.top + chat.clientTop) + 12;
    const hit = doc.elementFromPoint(x, y);
    const root = hit?.closest('.mes_text');
    if (!root || !chat.contains(root)) return null;
    const image = hit.closest('.memorytable-nai-wrapper');
    if (image) return { root, element: image, top: image.getBoundingClientRect().top };

    const range = findReadingTextRange(hit, y);
    if (!range) return null;
    return { root, range, offset: measureReadingTextOffset(root, range), top: range.getBoundingClientRect().top };
}

function findReadingTextRange(element, viewportY) {
    const doc = element.ownerDocument;
    const walker = createReadingTextWalker(element);
    const range = doc.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.length === 0) continue;
        range.selectNodeContents(node);
        if (![...range.getClientRects()].some(rect => rect.height > 0 && rect.bottom > viewportY)) continue;

        // A rendered text prefix reaches successively lower lines. Locate the
        // first visible character without relying on browser caret-point APIs
        // or measuring every character in a long paragraph/code block.
        let before = 0;
        let through = node.length;
        while (through - before > 1) {
            const middle = Math.floor((before + through) / 2);
            range.setEnd(node, middle);
            if (range.getBoundingClientRect().bottom > viewportY) through = middle;
            else before = middle;
        }
        return textRange(doc, node, before);
    }
    return null;
}

function restorePosition(chat, snapshot) {
    if (snapshot.bottom) {
        if (shouldFollowBottom()) chat.scrollTop = chat.scrollHeight;
        return;
    }
    // 所在的消息或图片已被移除，没有可以恢复的位置。
    if (!(snapshot.element || snapshot.root).isConnected) return;
    if (snapshot.range && measureReadingTextOffset(snapshot.root, snapshot.range) === null) {
        snapshot.range = resolveReadingTextRange(snapshot.root, snapshot.offset);
    }
    const top = (snapshot.element || snapshot.range).getBoundingClientRect().top;
    const delta = top - snapshot.top;
    // The measured viewport delta already includes native scroll anchoring.
    // Adding scrollHeight differences here would compensate twice in Chrome.
    if (Math.abs(delta) > 0.5) chat.scrollTop += delta;
}

function createReadingTextWalker(root) {
    return root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: node => node.parentElement.closest('.memorytable-nai-wrapper, button, script, style, textarea')
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
}

/** Null when the node that carried the range is no longer part of the message text. */
function measureReadingTextOffset(root, range) {
    const walker = createReadingTextWalker(root);
    let offset = range.startOffset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node === range.startContainer) return offset;
        offset += node.length;
    }
    return null;
}

function resolveReadingTextRange(root, offset) {
    const walker = createReadingTextWalker(root);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (offset < node.length) return textRange(root.ownerDocument, node, offset);
        offset -= node.length;
    }
    throw new RangeError('MemoryTable 阅读位置超出当前正文，检查宿主渲染与正文变换契约');
}

function textRange(doc, node, offset) {
    const range = doc.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range;
}
