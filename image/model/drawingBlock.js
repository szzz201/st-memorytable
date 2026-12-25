/** Image content and stable identity. Source placement belongs to its group. */
import { createDrawingPromptInput } from './imagePromptSyntax.js';

export function createDrawingBlock({ id, sceneComposition, characters }) {
    requireDrawingId(id);
    const prompt = createDrawingPromptInput({ sceneComposition, characters });
    return { id, sceneComposition: prompt.sceneComposition, characters: prompt.characters };
}

export function cloneDrawingBlocks(blocks) {
    if (!Array.isArray(blocks)) throw new TypeError('drawingBlocks 必须是数组');
    return blocks.map(createDrawingBlock);
}

export function drawingBlockToPromptInput(block) {
    return createDrawingPromptInput({ sceneComposition: block.sceneComposition, characters: block.characters });
}

export function createDrawingBlockArtifactSlotKey(block) {
    requireDrawingId(block.id);
    return `async:${block.id}`;
}

function requireDrawingId(id) {
    if (typeof id !== 'string' || !id || id !== id.trim()) throw new TypeError('DrawingBlock.id 必须是无首尾空白的非空字符串');
}
