/** Source compilation produces the same token/image view for history and editing. */
import { bindRawImageIntentsToSource, createRawImageProjectionGroups, createRawImageTokenPatches } from '../../image/model/rawImageIntent.js';
import { mergeImageProjectionGroups } from '../../image/model/imageProjectionGroupState.js';
import { bindTokenPatchesToSource } from '../model/tokenPatchBinding.js';
import { applyTokenPatchesToText, createTokenPatchedSourceView } from '../model/tokenPatchText.js';
import { createNaturalSegmentRegistry, createPreformattedProjectionSurface } from '../model/naturalSegmentRegistry.js';

export function applyMessageProjectionToSource(sourceText, projection) {
    const text = applyTokenPatchesToText(sourceText, projection.tokenPatches);
    // SillyTavern treats an empty display_text as absent.
    return !text && sourceText && projection.groups.length ? '\u200B' : text;
}

export function createCompiledMessageProjection(compilation, previousGroups = []) {
    const source = compilation.sourceText;
    const intents = bindRawImageIntentsToSource(compilation.imageIntents, source);
    return mergeCompiledMessageProjection({
        groups: createRawImageProjectionGroups(intents, { includeUnresolved: true }),
        tokenPatches: bindTokenPatchesToSource([
            ...compilation.patches.filter(patch => patch.kind !== 'image'),
            ...createRawImageTokenPatches(intents),
        ], source),
    }, previousGroups);
}

/** Source-derived values can be cached; committed groups belong to the current branch. */
export function mergeCompiledMessageProjection(projection, previousGroups = []) {
    return {
        groups: mergeImageProjectionGroups(
            previousGroups.filter(group => !group.groupId.startsWith('raw-image:')),
            projection.groups,
        ),
        tokenPatches: projection.tokenPatches,
    };
}

/** Convert source-owned code anchors into the display produced by known token patches. */
export function createRenderedProjectionBlocks(sourceText, blocks, tokenPatches) {
    if (tokenPatches.length === 0 || !blocks.some(block => block.projectionAnchor.preformattedSurface)) return blocks;
    const view = createTokenPatchedSourceView(sourceText, tokenPatches);
    if (view.text === sourceText) return blocks;
    const displayRegistry = createNaturalSegmentRegistry(view.text);
    return blocks.map(block => {
        const anchor = block.projectionAnchor;
        if (!anchor.preformattedSurface) return block;
        const start = view.mapBoundary(anchor.sourceStart);
        const end = view.mapBoundary(anchor.sourceEnd);
        const surface = displayRegistry.findPreformattedBlockContainingRange(start, end);
        if (!surface) throw new Error('已编译正文中的代码块无法对应图片源锚点');
        let boundary = anchor.preformattedSurface.contentBoundary;
        if (boundary.kind === 'after-line') {
            const line = surface.contentLines.findIndex(item => item.sourceStart <= end && end <= item.sourceEnd);
            if (line < 0) throw new Error('已编译正文中的代码行无法对应图片源锚点');
            boundary = Object.freeze({ kind: 'after-line', lineOrdinal: line + 1 });
        }
        return { ...block, projectionAnchor: {
            ...anchor, preformattedSurface: createPreformattedProjectionSurface(surface, boundary),
        } };
    });
}
