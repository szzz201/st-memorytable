/**
 * One character-generation text frame.
 *
 * STREAM_TOKEN_RECEIVED and the final committed message have different owners
 * and different contracts. The transport text is append-only and feeds
 * incremental consumers; the committed message is assigned once by the host
 * and feeds final display/persistence. They are deliberately never reconciled
 * by byte-prefix assumptions.
 *
 * @module core/generationTextFrame
 */

import { cloneTable } from '../table/model/tableClone.js';
import { generateUUID } from '../utils/helpers.js';

export class GenerationTextFrame {
    constructor({
        messageId = null,
        generationType = 'normal',
        replacementBranchId = '',
        existingPrefix = '',
        baseTable = null,
        messageBaseTable = baseTable,
        manualTableEvents = [],
        sourceRevision = 0,
        novelContent = '',
        hostIdentity = null,
        settingsSnapshot = null,
        promptValues = null,
        dataRevision = null,
        expectedMessage = null,
    } = {}) {
        this.messageId = normalizeMessageId(messageId);
        this.generationType = String(generationType || 'normal');
        this.replacementBranchId = String(replacementBranchId ?? '').trim();
        this.existingPrefix = String(existingPrefix ?? '');
        this.transportGeneratedText = '';
        this.hasTransportSnapshot = false;
        this.hasReply = false;
        this.committedMessageText = null;
        this.committedGeneratedText = null;
        this.baseTable = cloneTable(baseTable);
        this.messageBaseTable = messageBaseTable === baseTable ? this.baseTable : cloneTable(messageBaseTable);
        this.manualTableEvents = structuredClone(manualTableEvents);
        this.sourceRevision = Number(sourceRevision) || 0;
        this.novelContent = String(novelContent ?? '');
        this.runId = generateUUID();
        this.hostIdentity = hostIdentity;
        this.settingsSnapshot = settingsSnapshot;
        this.promptValues = promptValues;
        this.dataRevision = dataRevision;
        this.expectedMessage = expectedMessage;
    }

    get transportFullMessageText() {
        return this.existingPrefix + this.transportGeneratedText;
    }

    get committedPreservesExistingPrefix() {
        return this.committedGeneratedText !== null;
    }

    get committedPrefixText() {
        return this.committedPreservesExistingPrefix ? this.existingPrefix : '';
    }

    get committedProcessingText() {
        return this.committedGeneratedText ?? this.committedMessageText ?? '';
    }

    get processingExistingPrefix() {
        return this.hasTransportSnapshot ? this.existingPrefix : this.committedPrefixText;
    }

    get processingGeneratedText() {
        return this.hasTransportSnapshot
            ? this.transportGeneratedText
            : (this.committedProcessingText || this.transportGeneratedText);
    }

    bindMessage(messageId) {
        const normalized = normalizeMessageId(messageId);
        if (normalized === null) {
            throw new Error('GenerationTextFrame requires a valid messageId');
        }
        if (this.messageId !== null && this.messageId !== normalized) {
            throw new Error(`GenerationTextFrame messageId changed from ${this.messageId} to ${normalized}`);
        }
        this.messageId = normalized;
        return this.messageId;
    }

    /** 本轮回复已经写进这条消息，正式提交之前只有本轮生成可以处理它。 */
    bindReply(messageId) {
        this.bindMessage(messageId);
        this.hasReply = true;
    }

    consumeCumulativeGeneratedText(cumulativeGeneratedText) {
        const delta = cumulativeGeneratedTextToDelta(
            this.transportGeneratedText,
            cumulativeGeneratedText,
        );
        this.appendDelta(delta);
        return delta;
    }

    appendDelta(delta) {
        const text = String(delta ?? '');
        if (!text) return this.transportFullMessageText;
        this.hasTransportSnapshot = true;
        this.transportGeneratedText += text;
        return this.transportFullMessageText;
    }

    finalizeFromFullMessage(fullMessageText) {
        const committedMessageText = String(fullMessageText ?? '');
        this.committedMessageText = committedMessageText;
        this.committedGeneratedText = committedMessageText.startsWith(this.existingPrefix)
            ? committedMessageText.slice(this.existingPrefix.length)
            : null;
        return this.committedMessageText;
    }

    snapshot() {
        return Object.freeze({
            messageId: this.messageId,
            generationType: this.generationType,
            replacementBranchId: this.replacementBranchId,
            existingPrefix: this.existingPrefix,
            transportGeneratedText: this.transportGeneratedText,
            transportFullMessageText: this.transportFullMessageText,
            hasTransportSnapshot: this.hasTransportSnapshot,
            committedMessageText: this.committedMessageText,
            committedGeneratedText: this.committedGeneratedText,
            committedPreservesExistingPrefix: this.committedPreservesExistingPrefix,
            committedPrefixText: this.committedPrefixText,
            committedProcessingText: this.committedProcessingText,
            processingExistingPrefix: this.processingExistingPrefix,
            processingGeneratedText: this.processingGeneratedText,
            baseTable: cloneTable(this.baseTable),
            sourceRevision: this.sourceRevision,
            novelContent: this.novelContent,
        });
    }
}

export function deriveGeneratedSuffix(existingPrefix, fullMessageText) {
    const prefix = String(existingPrefix ?? '');
    const full = String(fullMessageText ?? '');
    if (!full.startsWith(prefix)) {
        throw new Error('最终消息与 continue 前缀不匹配');
    }
    return full.slice(prefix.length);
}

function cumulativeGeneratedTextToDelta(previousGeneratedText, cumulativeGeneratedText) {
    const previous = String(previousGeneratedText ?? '');
    const current = String(cumulativeGeneratedText ?? '');
    if (current.length < previous.length || !current.startsWith(previous)) {
        throw new Error('SillyTavern 累计生成文本不是 append-only，无法安全转换为 generatedDelta');
    }
    return current.slice(previous.length);
}

function normalizeMessageId(value) {
    if (value === null) return null;
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('GenerationTextFrame requires a non-negative integer messageId');
    return value;
}
