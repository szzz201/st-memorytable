

const CONTEXT_LENGTH = 48;

export function createSourceOccurrenceIndex() {
    let source = '';
    const entries = new Map();
    return {
        setSource(text) {
            if (text === source) return;
            if (!text.startsWith(source)) entries.clear();
            source = text;
        },
        find(token) {
            let entry = entries.get(token);
            if (!entry) {
                entry = { matches: findAllOccurrences(source, token), length: source.length };
                entries.set(token, entry);
            } else if (entry.length !== source.length) {
                const last = entry.matches.at(-1);
                let cursor = Math.max(last === undefined ? 0 : last + Math.max(1, token.length), entry.length - token.length + 1);
                while (cursor <= source.length - token.length) {
                    const found = source.indexOf(token, cursor);
                    if (found < 0) break;
                    entry.matches.push(found);
                    cursor = found + Math.max(1, token.length);
                }
                entry.length = source.length;
            }
            return entry.matches;
        },
    };
}

export function bindTokenPatchesToSource(patches, sourceText, { sourceOffset = 0, occurrenceIndex = createSourceOccurrenceIndex() } = {}) {
    const source = String(sourceText ?? '');
    const offset = Math.max(0, Number(sourceOffset) || 0);
    const safePatches = Array.isArray(patches) ? patches : [];
    occurrenceIndex.setSource(source);

    return safePatches.map(patch => {
        const localStart = Math.max(0, Number(patch?.sourceStart) || 0);
        const sourceStart = localStart + offset;
        const sourceEnd = Math.max(localStart, Number(patch?.sourceEnd) || 0) + offset;
        const tokenText = String(patch?.sourceText ?? source.slice(sourceStart, sourceEnd));
        const renderedSourceText = patch?.renderedSourceText === undefined
            ? tokenText
            : String(patch.renderedSourceText ?? '');
        const localId = String(patch?.id || `${patch?.kind || 'token'}:${localStart}:${sourceEnd - offset}`);
        const id = offset ? `${localId}:offset:${offset}` : localId;
        const matches = occurrenceIndex.find(tokenText);

        return Object.freeze({
            ...patch,
            id,
            sourceStart,
            sourceEnd,
            sourceText: tokenText,
            renderedSourceText,
            replacementText: String(patch?.replacementText ?? ''),
            anchor: Object.freeze({
                type: 'source-token',
                tokenId: id,
                occurrence: countOccurrencesBefore(matches, tokenText.length, sourceStart),
                sourceMatchCount: matches.length,
                beforeContext: source.slice(Math.max(0, sourceStart - CONTEXT_LENGTH), sourceStart),
                afterContext: source.slice(sourceEnd, sourceEnd + CONTEXT_LENGTH),
            }),
        });
    });
}

export function resolveAnchoredTextOccurrence(fullText, sourceText, anchor = {}) {
    const text = String(fullText ?? '');
    const token = String(sourceText ?? '');
    const matches = findAllOccurrences(text, token);
    if (matches.length === 0) return null;
    const sourceMatchCount = Number(anchor?.sourceMatchCount);
    if (matches.length === 1 && sourceMatchCount === 1) return matches[0];

    const beforeContext = String(anchor?.beforeContext ?? '');
    const afterContext = String(anchor?.afterContext ?? '');
    const contextualMatches = matches.filter(start => {
        const beforeMatches = !beforeContext
            || text.slice(Math.max(0, start - beforeContext.length), start) === beforeContext;
        const end = start + token.length;
        const afterMatches = !afterContext
            || text.slice(end, end + afterContext.length) === afterContext;
        return beforeMatches && afterMatches;
    });
    if ((beforeContext || afterContext) && contextualMatches.length === 1) return contextualMatches[0];

    const occurrence = Number(anchor?.occurrence);
    if (
        Number.isInteger(sourceMatchCount)
        && sourceMatchCount === matches.length
        && Number.isInteger(occurrence)
        && occurrence >= 0
        && occurrence < matches.length
    ) {
        return matches[occurrence];
    }
    return null;
}

export function findAllOccurrences(text, needle) {
    const matches = [];
    let cursor = 0;
    while (cursor <= text.length - needle.length) {
        const index = text.indexOf(needle, cursor);
        if (index < 0) break;
        matches.push(index);
        cursor = index + Math.max(1, needle.length);
    }
    return matches;
}

function countOccurrencesBefore(matches, tokenLength, boundary) {
    if (!tokenLength) return 0;
    let start = 0;
    let end = matches.length;
    while (start < end) {
        const middle = Math.floor((start + end) / 2);
        // A match must end within the prefix; merely starting before the
        // boundary would incorrectly count a partial/overlapping token.
        if (matches[middle] + tokenLength <= boundary) start = middle + 1;
        else end = middle;
    }
    return start;
}
