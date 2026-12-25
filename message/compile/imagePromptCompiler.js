/** Expand image fields as data, using the caller's current table-resolution session. */
import { createDrawingPromptInput, ImagePromptValidationError, readImagePromptFields } from '../../image/model/imagePromptSyntax.js';

const MACRO_PATTERN = /{{([^{}]+)}}/g;

export function resolveImagePromptFields(input, resolverSession) {
    const source = readImagePromptFields(input);
    let macroReplaced = false;
    const resolve = text => text.replace(MACRO_PATTERN, (match, name) => {
        const result = resolverSession.resolve(name.trim());
        if (result.reason === 'ambiguous') throw new ImagePromptValidationError(result.displayText);
        if (!result.resolved) return match;
        macroReplaced = true;
        return result.content;
    });
    const promptInput = createDrawingPromptInput({
        sceneComposition: resolve(source.sceneComposition),
        characters: source.characters.map(character => ({ prompt: resolve(character.prompt), uc: resolve(character.uc) })),
    });
    return { promptInput, macroReplaced };
}
