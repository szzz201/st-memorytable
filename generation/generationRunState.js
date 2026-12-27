/**
 * Owns all transient state for one foreground generation.
 *
 * messageLifecycle translates SillyTavern events into state transitions; this
 * module guarantees one owner and one cleanup path for the text frame, table
 * baseline, streaming macro projection, and async drawing session.
 *
 * @module core/generationRunState
 */

import { GenerationTextFrame } from './generationTextFrame.js';
import { matchesHostGenerationType, isHostChatIdentityCurrent } from '../host/hostGenerationContract.js';

export const GENERATION_RUN_PHASE = Object.freeze({
    IDLE: 'idle',
    GENERATING: 'generating',
    AWAITING_HOST_COMMIT: 'awaiting-host-commit',
    FINALIZING: 'finalizing',
});

export class GenerationRunState {
    constructor({
        cancelAsyncRuns,
        disposeStreamingMacroRenderState,
    }) {
        this.cancelAsyncRuns = cancelAsyncRuns;
        this.disposeStreamingMacroRenderState = disposeStreamingMacroRenderState;
        this.pendingBaseTable = null;
        this.pendingGeneratedMessage = null;
        this.generationFrame = null;
        this.activeAsyncDrawingStream = null;
        this.activeStreamingMacroRender = null;
        this.phase = GENERATION_RUN_PHASE.IDLE;
    }

    beginGeneration(type, { dryRun = false, frame = null } = {}) {
        if (type === 'quiet' || dryRun) return false;
        this.reset();
        if (!(frame instanceof GenerationTextFrame)) {
            throw new TypeError('GenerationRunState.beginGeneration requires a GenerationTextFrame');
        }
        this.pendingGeneratedMessage = { type };
        this.generationFrame = frame;
        this.phase = GENERATION_RUN_PHASE.GENERATING;
        return true;
    }

    reset({ clearPendingBaseTable = false } = {}) {
        this.cancelAsyncRuns();
        if (clearPendingBaseTable) {
            this.pendingBaseTable = null;
        }
        this.pendingGeneratedMessage = null;
        this.generationFrame = null;
        this.activeAsyncDrawingStream = null;
        this.clearStreamingMacroRender();
        this.phase = GENERATION_RUN_PHASE.IDLE;
    }

    getPhase() {
        return this.phase;
    }

    /**
     * A user stop ends transport production, but current SillyTavern still
     * finalizes the retained partial reply through onFinishStreaming(). Keep
     * ownership until that host-committed CHARACTER_MESSAGE_RENDERED arrives.
     */
    markUserStoppedTransport({ clearPendingBaseTable = false } = {}) {
        const frame = this.generationFrame;
        const hasRetainedPartialReply = Boolean(
            this.pendingGeneratedMessage
            && frame instanceof GenerationTextFrame
            && frame.messageId !== null
            && String(frame.transportGeneratedText ?? '').length > 0
            && (
                this.phase === GENERATION_RUN_PHASE.GENERATING
                || this.phase === GENERATION_RUN_PHASE.AWAITING_HOST_COMMIT
            ),
        );

        if (hasRetainedPartialReply) {
            this.phase = GENERATION_RUN_PHASE.AWAITING_HOST_COMMIT;
            return true;
        }

        this.reset({ clearPendingBaseTable });
        return false;
    }

    getGenerationType(fallback = 'normal') {
        return this.pendingGeneratedMessage?.type || fallback;
    }

    clearPendingGeneratedMessage() {
        this.pendingGeneratedMessage = null;
        if (!this.generationFrame) this.phase = GENERATION_RUN_PHASE.IDLE;
    }

    getGenerationFrame() {
        return this.generationFrame;
    }

    consumeCumulativeGeneratedText(cumulativeText, messageId) {
        const frame = this.requireGenerationFrame();
        frame.bindReply(messageId);
        const delta = frame.consumeCumulativeGeneratedText(cumulativeText);
        return { frame, delta };
    }

    finalizeGenerationFrame(messageId, fullMessageText) {
        const frame = this.requireGenerationFrame();
        frame.bindMessage(messageId);
        frame.finalizeFromFullMessage(fullMessageText);
        return frame;
    }

    clearGenerationFrame() {
        this.generationFrame = null;
        if (!this.pendingGeneratedMessage) this.phase = GENERATION_RUN_PHASE.IDLE;
    }

    requireGenerationFrame() {
        if (!(this.generationFrame instanceof GenerationTextFrame)) {
            throw new Error('MemoryTable generation frame is missing; generation-derived processing was stopped');
        }
        return this.generationFrame;
    }

    /** 非流式回复没有逐字事件，宿主写入消息时认领。 */
    claimStoredReply(messageId, generationType, context) {
        if (this.isFreshGeneratedMessage(messageId, generationType, context)) this.generationFrame.bindReply(messageId);
    }

    isReplyAwaitingCommit(messageId, context) {
        return Boolean(this.pendingGeneratedMessage)
            && this.generationFrame.hasReply
            && this.generationFrame.messageId === messageId
            && isHostChatIdentityCurrent(this.generationFrame.hostIdentity, context);
    }

    consumeFreshGeneratedMessage(chatId, generationType, context) {
        const matched = this.isFreshGeneratedMessage(chatId, generationType, context);
        if (matched) {
            this.pendingGeneratedMessage = null;
            this.phase = GENERATION_RUN_PHASE.FINALIZING;
        }
        return matched;
    }

    isFreshGeneratedMessage(chatId, generationType, context) {
        if (!this.pendingGeneratedMessage) return false;
        if (
            this.phase !== GENERATION_RUN_PHASE.GENERATING
            && this.phase !== GENERATION_RUN_PHASE.AWAITING_HOST_COMMIT
        ) return false;
        if (!matchesHostGenerationType(this.pendingGeneratedMessage.type, generationType)) return false;
        if (!isHostChatIdentityCurrent(this.generationFrame?.hostIdentity, context)) return false;
        if (this.generationFrame?.messageId !== null && this.generationFrame?.messageId !== chatId) return false;
        if (this.generationFrame?.expectedMessage && context.chat?.[chatId] !== this.generationFrame.expectedMessage) return false;
        if (generationType === 'first_message' || generationType === 'quiet') return false;
        if (chatId !== context.chat.length - 1) return false;
        return true;
    }

    setBaseTable(baseTable) {
        this.pendingBaseTable = baseTable || null;
    }

    peekBaseTable() {
        return this.pendingBaseTable || undefined;
    }

    takeBaseTable() {
        const baseTable = this.peekBaseTable();
        this.pendingBaseTable = null;
        return baseTable;
    }

    setStreamingMacroRender(state) {
        this.activeStreamingMacroRender = state || null;
    }

    getStreamingMacroRender() {
        return this.activeStreamingMacroRender;
    }

    clearStreamingMacroRender() {
        this.disposeStreamingMacroRenderState(this.activeStreamingMacroRender);
        this.activeStreamingMacroRender = null;
    }

    getAsyncStream() {
        return this.activeAsyncDrawingStream;
    }

    setAsyncStream(streamState) {
        this.activeAsyncDrawingStream = streamState || null;
    }

    clearAsyncStream() {
        this.activeAsyncDrawingStream = null;
    }
}
