/**
 * Shared canonical text identity for source anchors and rendered DOM surfaces.
 *
 * @module core/semanticText
 */

import { stableId } from '../../utils/stableId.js';

const FINGERPRINT_EDGE_LENGTH = 64;

export function normalizeComparableText(value) {
    return String(value ?? '')
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function createSemanticTextFingerprint(value) {
    const normalized = normalizeComparableText(value);
    return Object.freeze({
        hash: stableId(normalized),
        length: normalized.length,
        prefix: normalized.slice(0, FINGERPRINT_EDGE_LENGTH),
        suffix: normalized.slice(-FINGERPRINT_EDGE_LENGTH),
    });
}

/**
 * Content-independent layout identity for preformatted surfaces.
 *
 * SillyTavern AI_OUTPUT regexes may rewrite visible characters before Markdown
 * rendering. Line count and blank-line placement remain a conservative
 * structural identity that can be paired with source/DOM block counts and the
 * fenced-block ordinal when the exact text fingerprint no longer matches.
 */
export function createSemanticLineLayoutFingerprint(value) {
    const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blankLinePattern = lines
        .map(line => (line.trim() ? '1' : '0'))
        .join('');
    return Object.freeze({
        lineCount: lines.length,
        blankLinePatternHash: stableId(blankLinePattern),
    });
}

export function getSemanticLineLayoutFingerprintKey(fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) return '';
    const lineCount = Number(fingerprint.lineCount);
    const blankLinePatternHash = String(fingerprint.blankLinePatternHash ?? '');
    if (!Number.isInteger(lineCount) || lineCount <= 0 || !blankLinePatternHash) return '';
    return `${lineCount}\u001f${blankLinePatternHash}`;
}

export function semanticLineLayoutFingerprintMatches(value, fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) return false;
    const actual = createSemanticLineLayoutFingerprint(value);
    return actual.lineCount === Number(fingerprint.lineCount)
        && actual.blankLinePatternHash === String(fingerprint.blankLinePatternHash ?? '');
}

export function semanticTextFingerprintMatches(value, fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) return false;
    const actual = createSemanticTextFingerprint(value);
    return actual.hash === String(fingerprint.hash ?? '')
        && actual.length === Number(fingerprint.length)
        && actual.prefix === String(fingerprint.prefix ?? '')
        && actual.suffix === String(fingerprint.suffix ?? '');
}

export function semanticTextFingerprintIsAppendOnlyPrefix(value, fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) return false;
    const normalized = normalizeComparableText(value);
    const expectedLength = Number(fingerprint.length);
    if (
        !Number.isInteger(expectedLength)
        || expectedLength < 0
        || normalized.length < expectedLength
    ) {
        return false;
    }

    // Append-only means the complete historical normalized content survives as
    // the prefix, not merely its first fingerprint edge. Re-hash that full prefix
    // so a long streamed block cannot be rebound after an in-place rewrite.
    return semanticTextFingerprintMatches(
        normalized.slice(0, expectedLength),
        fingerprint,
    );
}

export function getSemanticTextFingerprintKey(fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) return '';
    return [
        String(fingerprint.hash ?? ''),
        Number(fingerprint.length),
        String(fingerprint.prefix ?? ''),
        String(fingerprint.suffix ?? ''),
    ].join('\u001f');
}
