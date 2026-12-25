/** Observe the host's processed-message boundary and optionally stage its DOM.
 * Formatting, sanitization and fade-in remain owned by the host. Only its body
 * destination changes for the duration of this frame; the caller commits it.
 *
 * TauriTavern writes the body straight into the page through writeMesText and
 * leaves it alone only while messageTextDom is not an element. renderBody then
 * fills the staged root with the same message.
 */
const pendingFrames = new WeakSet();

export function isHostStreamCommitting(processor) {
    return Boolean(processor && pendingFrames.has(processor));
}

export function observeHostStream(processor, onCommittedFrame, { createRenderTarget, renderBody, onRenderError } = {}) {
    const original = processor.onProgressStreaming;
    const hostWritesPage = typeof processor.writeMesText === 'function';
    async function onProgressStreaming(...args) {
        const liveRoot = processor.messageTextDom;
        const renderTarget = createRenderTarget?.(liveRoot);
        const hostBody = renderTarget && hostWritesPage ? { skipped: true } : renderTarget;
        if (renderTarget) processor.messageTextDom = hostBody;
        pendingFrames.add(processor);
        let result;
        try {
            result = await original.apply(this, args);
        } finally {
            pendingFrames.delete(processor);
            if (renderTarget && processor.messageTextDom === hostBody) processor.messageTextDom = liveRoot;
        }
        // The host treats a rejected progress callback as a failed model stream.
        // Only errors after the host has completed this frame belong to our view.
        try {
            if (renderTarget && hostWritesPage) renderBody(renderTarget, args[0]);
            onCommittedFrame(args[0], renderTarget, args[2] === true);
        } catch (error) {
            onRenderError(error);
        }
        return result;
    }
    processor.onProgressStreaming = onProgressStreaming;
    return () => {
        if (processor.onProgressStreaming === onProgressStreaming) processor.onProgressStreaming = original;
    };
}
