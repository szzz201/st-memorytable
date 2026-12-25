/**
 * Finalizes one AsyncDrawingSession against the append-only transport stream.
 *
 * The host's committed message is intentionally absent from this contract. It
 * may have been rewritten by display regexes and must never participate in the
 * session's append-only catch-up validation.
 *
 * @module asyncData/asyncDrawingTransportFinalizer
 */

export async function finalizeAsyncDrawingTransportSession(
    session,
    transportGeneratedText,
    chatId,
) {
    if (!session) throw new TypeError('AsyncDrawingSession is required');
    const finalTransportText = String(transportGeneratedText ?? '');
    const processedTransportText = session.getGeneratedText();
    if (!finalTransportText.startsWith(processedTransportText)) {
        throw new Error('最终 transport generated suffix 与已处理流式文本不一致');
    }

    const finalDelta = finalTransportText.slice(processedTransportText.length);
    if (finalDelta) session.processDelta(finalDelta, chatId);
    await session.finalize();
    return Object.freeze({
        processedTransportText,
        finalTransportText,
        finalDelta,
    });
}
