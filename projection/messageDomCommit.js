/** Reconcile a fully formatted message without replacing stable view nodes. */
import { morphdom } from '/lib.js';
import { trackPendingReadingText } from './chatReadingPosition.js';

export function commitMessageDom(root, target, { onNodeDiscarded } = {}) {
    const rebindText = trackPendingReadingText(root);
    const result = morphdom(root, target, {
        childrenOnly: true,
        getNodeKey,
        onNodeDiscarded,
        onBeforeElUpdated(current, next) {
            if (current.matches('.memorytable-voice-ready')
                && current.dataset.memorytableVoiceKey === next.dataset.memorytableVoiceKey) {
                next.classList.toggle('memorytable-voice-playing', current.classList.contains('memorytable-voice-playing'));
            }
            // A projected reference names a live image widget. Its renderer
            // owns the subtree and updates it only when its view state changes.
            if (current.matches('.memorytable-nai-wrapper')
                && current.dataset.memorytableInlineKey === next.dataset.memorytableInlineKey) return false;
            return !current.isEqualNode(next);
        },
    });
    rebindText?.();
    return result;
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
