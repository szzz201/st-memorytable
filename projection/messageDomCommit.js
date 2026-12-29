/** Reconcile a fully formatted message without replacing stable view nodes. */
import { morphdom } from '/lib.js';
import { trackPendingReadingText } from './chatReadingPosition.js';

export function commitMessageDom(root, target, { onNodeDiscarded, hostBody = null } = {}) {
    const rebindText = trackPendingReadingText(root);
    const registered = hostBody && findRegisteredNodes(target, hostBody.registeredNodes);
    const result = morphdom(root, target, {
        childrenOnly: true,
        getNodeKey,
        onNodeDiscarded,
        onBeforeElUpdated(current, next) {
            if (current.matches('.memorytable-voice-ready')
                && current.dataset.memorytableVoiceKey === next.dataset.memorytableVoiceKey) keepVoiceState(current, next);
            // A projected reference names a live image widget. Its renderer
            // owns the subtree and updates it only when its view state changes.
            if (current.matches('.memorytable-nai-wrapper')
                && current.dataset.memorytableInlineKey === next.dataset.memorytableInlineKey) return false;
            return !current.isEqualNode(next);
        },
    });
    if (hostBody) {
        mountRegisteredNodes(root, registered, hostBody.registeredNodes, onNodeDiscarded);
        hostBody.onMounted();
    }
    rebindText?.();
    return result;
}

/** 酒馆按节点对象登记了一部分正文，用来显示 HTML 界面，这些对象必须出现在页面上。
 * 增量更新后两边结构相同，只需逐个换上登记的节点，内容沿用已更新好的。
 */
function mountRegisteredNodes(root, registered, selector, onNodeDiscarded) {
    const live = findRegisteredNodes(root, selector);
    registered.forEach((node, index) => {
        const current = live[index];
        if (current === node) return;
        node.replaceChildren(...current.childNodes);
        current.replaceWith(node);
        onNodeDiscarded?.(current);
    });
}

function findRegisteredNodes(root, selector) {
    return [...root.querySelectorAll(selector)].filter(node => !node.closest('.memorytable-nai-wrapper'));
}

function keepVoiceState(current, next) {
    next.classList.toggle('memorytable-voice-playing', current.classList.contains('memorytable-voice-playing'));
}

function getNodeKey(node) {
    if (node.nodeType !== 1) return undefined;
    const voiceKey = node.getAttribute('data-memorytable-voice-key');
    if (voiceKey) return `voice:${voiceKey}`;
    const inlineKey = node.getAttribute('data-memorytable-inline-key');
    if (inlineKey) return `image:${inlineKey}`;
    const blockKey = node.getAttribute('data-memorytable-async-projection-block-container');
    if (blockKey) return `image-block:${blockKey}`;
    if (node.hasAttribute('data-memorytable-async-projection-boundary')) {
        const firstBlock = node.firstElementChild?.getAttribute('data-memorytable-async-projection-block-container');
        if (firstBlock) return `image-boundary:${firstBlock}`;
    }
    return node.id ? `id:${node.id}` : undefined;
}
