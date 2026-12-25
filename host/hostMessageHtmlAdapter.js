/** Intercept the host's string HTML writes to managed message bodies only.
 * Do this before jQuery.html cleans every descendant's data and handlers.
 * Getters, callback setters, other value types and other elements stay native.
 */
export function observeHostMessageHtml(jquery, { handlesRoot, commitHtml }) {
    const original = jquery.fn.html;
    function html(value) {
        if (typeof value !== 'string') return original.apply(this, arguments);
        const roots = Array.from(this);
        const managed = new Set(roots.filter(handlesRoot));
        if (managed.size === 0) return original.apply(this, arguments);
        for (const root of roots) {
            if (managed.has(root)) commitHtml(root, value);
            else original.call(jquery(root), value);
        }
        return this;
    }
    jquery.fn.html = html;
    return () => { if (jquery.fn.html === html) jquery.fn.html = original; };
}

const observedBodies = new WeakSet();
// Ownership is fixed at page startup. Managed ChatSurface participants can
// claim specific incoming nodes and require those exact objects to be mounted.
const usesDetachedBody = globalThis.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired?.() === false;

/** TauriTavern commits a detached .mes_text directly, bypassing jQuery.
 * Intercept only that whole-body transfer on the live message itself. Once
 * replaceChildren removes the images, the browser can already clamp scrollTop.
 */
export function observeHostMessageChildren(root, handlesRoot, commitContent) {
    if (!usesDetachedBody || observedBodies.has(root)) return;
    observedBodies.add(root);
    const original = root.replaceChildren;
    Object.defineProperty(root, 'replaceChildren', {
        configurable: true, writable: true,
        value(...nodes) {
            const source = nodes[0]?.parentElement;
            if (this !== root || !source?.matches('.mes_text') || source.isConnected
                || source.childNodes.length !== nodes.length || !nodes.every((node, i) => source.childNodes[i] === node)
                || !handlesRoot(root) || !root.querySelector('.memorytable-nai-wrapper')
                // A host moving live embedded runtimes must receive its exact new source nodes.
                || root.closest('.mes').querySelector('.tt-runtime-stash')) {
                return original.apply(this, nodes);
            }
            commitContent(root, source);
        },
    });
}
