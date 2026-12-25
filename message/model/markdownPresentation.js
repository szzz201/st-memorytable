/**
 * Markdown presentation-prefix normalization shared by source compilation and
 * final-DOM projection.
 *
 * A fenced/quoted block is a legitimate display surface. The model-visible
 * image token starts after the first line's Markdown container prefix, while
 * continuation lines in source may repeat `>` prefixes that are absent from the
 * rendered DOM. Keep the authoritative raw token for persistence and derive a
 * second rendered form for prompt parsing and DOM matching.
 *
 * @module core/markdownPresentation
 */

export function normalizeTokenForRenderedPresentation(tokenText, sourceLinePrefix = '') {
    const source = String(tokenText ?? '').replace(/\r\n?/g, '\n');
    const quoteDepth = stripAllBlockquotePrefixes(sourceLinePrefix).depth;
    if (quoteDepth <= 0 || !source.includes('\n')) return source;

    const lines = source.split('\n');
    for (let index = 1; index < lines.length; index++) {
        const view = stripRequiredBlockquotePrefixes(lines[index], quoteDepth);
        if (view.matched) lines[index] = view.content;
    }
    return lines.join('\n');
}

export function stripAllBlockquotePrefixes(line) {
    const source = String(line ?? '');
    let cursor = 0;
    let depth = 0;
    while (true) {
        const next = consumeOneBlockquotePrefix(source, cursor);
        if (next === null) break;
        cursor = next;
        depth++;
    }
    return Object.freeze({
        depth,
        content: source.slice(cursor),
    });
}

export function stripRequiredBlockquotePrefixes(line, depth) {
    const source = String(line ?? '');
    const requiredDepth = Math.max(0, Number(depth) || 0);
    let cursor = 0;
    for (let index = 0; index < requiredDepth; index++) {
        const next = consumeOneBlockquotePrefix(source, cursor);
        if (next === null) {
            return Object.freeze({ matched: false, content: source });
        }
        cursor = next;
    }
    return Object.freeze({ matched: true, content: source.slice(cursor) });
}

function consumeOneBlockquotePrefix(line, start) {
    let cursor = Math.max(0, Number(start) || 0);
    let spaces = 0;
    while (spaces < 3 && line[cursor] === ' ') {
        cursor++;
        spaces++;
    }
    if (line[cursor] !== '>') return null;
    cursor++;
    if (line[cursor] === ' ' || line[cursor] === '\t') cursor++;
    return cursor;
}
