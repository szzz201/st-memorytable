/**
 * 中文自然段增量分批器。
 *
 * 输入必须是主模型原始累积文本；本模块只消费 append-only delta，
 * 不接触本地后插入的 <image> 块。
 *
 * @module asyncData/naturalParagraphBatcher
 */

import { findNextNaturalSegmentBoundary } from '../message/model/naturalSegmentRegistry.js';

const DEFAULT_HAN_THRESHOLD = 1500;
const APPEND_CHECK_TAIL_LENGTH = 256;

export class NaturalParagraphBatcher {
    constructor({ hanThreshold = DEFAULT_HAN_THRESHOLD } = {}) {
        this.hanThreshold = Number.isFinite(hanThreshold) && hanThreshold > 0
            ? hanThreshold
            : DEFAULT_HAN_THRESHOLD;
        this.reset();
    }

    reset() {
        this.currentText = '';
        this.lastLength = 0;
        this.lastTail = '';
        this.paragraphStart = 0;
        this.scanStart = 0;
        this.nextSegmentNumber = 1;
        this.nextBatchNumber = 1;
        this.pendingSegments = [];
        this.pendingHanCount = 0;
    }

    consume(fullText) {
        const text = String(fullText ?? '');
        if (!isAppendOnlyUpdate(text, this.lastLength, this.lastTail)) {
            throw new Error('NaturalParagraphBatcher requires append-only cumulative text.');
        }

        this.currentText = text;
        const batches = [];

        while (this.scanStart < text.length) {
            const boundary = findNextNaturalSegmentBoundary(text, this.scanStart);
            if (!boundary) {
                // 未闭合的当前自然段不再从段首反复扫描；保留最后一个字符，
                // 以便处理跨 chunk 的连续换行边界。
                this.scanStart = Math.max(this.paragraphStart, text.length - 1);
                break;
            }

            const segmentText = text.slice(this.paragraphStart, boundary.contentEnd);
            const segmentStart = this.paragraphStart;
            this.paragraphStart = boundary.nextStart;
            this.scanStart = boundary.nextStart;

            if (!segmentText.trim()) continue;

            const segment = {
                id: `p${this.nextSegmentNumber++}`,
                start: segmentStart,
                end: boundary.contentEnd,
                text: segmentText,
                hanCount: countHanChars(segmentText),
            };

            this.pendingSegments.push(segment);
            this.pendingHanCount += segment.hanCount;

            if (this.pendingHanCount >= this.hanThreshold) {
                batches.push(this.flushPendingBatch());
            }
        }

        this.lastLength = text.length;
        this.lastTail = text.slice(Math.max(0, text.length - APPEND_CHECK_TAIL_LENGTH));

        return batches;
    }

    finalize({ flushPending = false } = {}) {
        const batches = [];

        if (flushPending) {
            const text = String(this.currentText ?? '');
            const tailText = text.slice(this.paragraphStart);
            if (tailText.trim()) {
                const tailHanCount = countHanChars(tailText);
                this.pendingSegments.push({
                    id: `p${this.nextSegmentNumber++}`,
                    start: this.paragraphStart,
                    end: text.length,
                    text: tailText,
                    hanCount: tailHanCount,
                });
                this.pendingHanCount += tailHanCount;
                this.paragraphStart = text.length;
                this.scanStart = text.length;
            }

            if (this.pendingSegments.length > 0) {
                batches.push(this.flushPendingBatch());
            }
        } else {
            // 流式增量模式下明确不 flush 不足阈值的尾部正文。
            this.pendingSegments = [];
            this.pendingHanCount = 0;
        }

        return batches.filter(Boolean);
    }

    flushPendingBatch() {
        if (this.pendingSegments.length === 0) return null;

        const segments = this.pendingSegments;
        const batch = {
            id: `batch-${this.nextBatchNumber++}`,
            segments,
        };

        this.pendingSegments = [];
        this.pendingHanCount = 0;
        return batch;
    }
}

function countHanChars(text) {
    const source = String(text ?? '');
    let count = 0;

    for (let i = 0; i < source.length; i++) {
        let codePoint = source.charCodeAt(i);

        if (codePoint >= 0xD800 && codePoint <= 0xDBFF && i + 1 < source.length) {
            const low = source.charCodeAt(i + 1);
            if (low >= 0xDC00 && low <= 0xDFFF) {
                codePoint = ((codePoint - 0xD800) * 0x400) + (low - 0xDC00) + 0x10000;
                i++;
            }
        }

        if (isHanCodePoint(codePoint)) count++;
    }

    return count;
}

function isAppendOnlyUpdate(text, lastLength, lastTail) {
    if (text.length < lastLength) return false;
    if (!lastTail) return true;

    const tailStart = Math.max(0, lastLength - lastTail.length);
    return text.slice(tailStart, lastLength) === lastTail;
}

function isHanCodePoint(codePoint) {
    return (
        (codePoint >= 0x3400 && codePoint <= 0x4DBF)
        || (codePoint >= 0x4E00 && codePoint <= 0x9FFF)
        || (codePoint >= 0xF900 && codePoint <= 0xFAFF)
        || (codePoint >= 0x20000 && codePoint <= 0x2A6DF)
        || (codePoint >= 0x2A700 && codePoint <= 0x2B73F)
        || (codePoint >= 0x2B740 && codePoint <= 0x2B81F)
        || (codePoint >= 0x2B820 && codePoint <= 0x2CEAF)
        || (codePoint >= 0x2CEB0 && codePoint <= 0x2EBEF)
        || (codePoint >= 0x30000 && codePoint <= 0x3134F)
    );
}
