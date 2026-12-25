/**
 * Pure source-text application for already-bound token patches.
 *
 * @module core/tokenPatchText
 */

export function applyTokenPatchesToText(sourceText, patches = [], options = {}) {
    return createTokenPatchedSourceView(sourceText, patches, options).text;
}

/** Text and boundary mapping must use the exact same accepted patch set. */
export function createTokenPatchedSourceView(sourceText, patches = [], {
    includePatch = () => true,
} = {}) {
    const source = String(sourceText ?? '');

    let output = source;
    const accepted = (Array.isArray(patches) ? patches : [])
        .filter(patch => includePatch(patch) !== false)
        .map(normalizePatch)
        .filter(Boolean)
        .sort((left, right) => (
            right.sourceStart - left.sourceStart
            || right.sourceEnd - left.sourceEnd
            || right.id.localeCompare(left.id)
        ));

    let lastStart = source.length + 1;
    const applied = [];
    for (const patch of accepted) {
        if (patch.sourceEnd > lastStart) continue;
        if (source.slice(patch.sourceStart, patch.sourceEnd) !== patch.sourceText) continue;
        output = output.slice(0, patch.sourceStart)
            + patch.replacementText
            + output.slice(patch.sourceEnd);
        lastStart = patch.sourceStart;
        applied.push(patch);
    }
    applied.reverse();
    return {
        text: output,
        mapBoundary(offset) {
            let delta = 0;
            for (const patch of applied) {
                if (offset < patch.sourceStart) break;
                if (offset > patch.sourceStart && offset < patch.sourceEnd) {
                    throw new RangeError('图片锚点不能位于已替换指令的内部');
                }
                if (offset >= patch.sourceEnd) delta += patch.replacementText.length - (patch.sourceEnd - patch.sourceStart);
            }
            return offset + delta;
        },
    };
}

function normalizePatch(patch) {
    if (!patch || typeof patch !== 'object') return null;
    const sourceStart = Number(patch.sourceStart);
    const sourceEnd = Number(patch.sourceEnd);
    if (
        !Number.isInteger(sourceStart)
        || !Number.isInteger(sourceEnd)
        || sourceStart < 0
        || sourceEnd < sourceStart
    ) {
        return null;
    }
    return {
        id: String(patch.id || `${sourceStart}:${sourceEnd}`),
        sourceStart,
        sourceEnd,
        sourceText: String(patch.sourceText ?? ''),
        replacementText: String(patch.replacementText ?? ''),
    };
}
