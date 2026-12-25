/** Image prompt data and its textual syntax; independent of models, DOM and jobs. */
import {
    createCharacterPromptLine,
    createCharacterPromptPattern,
    createCharacterUcLine,
    createCharacterUcPattern,
    createSceneCompositionLine,
    createSceneCompositionPattern,
    createWrappedImageBlockPattern,
} from './imageBlockSyntax.js';

export const DRAWING_PROMPT_INPUT_TYPE = 'memorytable-drawing-block-prompt';
const SCENE_PATTERN = createSceneCompositionPattern();
const PROMPT_PATTERN = createCharacterPromptPattern();
const UC_PATTERN = createCharacterUcPattern();
const WRAPPER_PATTERN = createWrappedImageBlockPattern();
const ownedInputs = new WeakSet();

export class ImagePromptValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ImagePromptValidationError';
        this.kind = 'validation';
        this.code = 'IMAGE_PROMPT_INVALID';
    }
}

export function stripImageWrapper(text) {
    if (typeof text !== 'string') throw new ImagePromptValidationError('图片提示词必须是字符串');
    const match = WRAPPER_PATTERN.exec(text.trim());
    return (match ? match[1] : text).trim();
}

export function createDrawingPromptInput(fields) {
    if (ownedInputs.has(fields)) return fields;
    const normalized = normalizeFields(fields);
    const input = Object.freeze({
        type: DRAWING_PROMPT_INPUT_TYPE,
        sceneComposition: normalized.sceneComposition,
        characters: Object.freeze(normalized.characters.map(character => Object.freeze(character))),
    });
    ownedInputs.add(input);
    return input;
}

export function readImagePromptFields(input) {
    if (input && typeof input === 'object' && input.type === DRAWING_PROMPT_INPUT_TYPE) {
        return createDrawingPromptInput(input);
    }
    const body = stripImageWrapper(input);
    const statements = splitOutsideQuotes(body, ';').map(value => value.trim()).filter(Boolean);
    const compact = /^\d+\s*:/.test(statements[0] || '');
    const characters = new Map();
    const declared = new Set();
    let sceneComposition;

    function declare(key, value) {
        if (declared.has(key)) throw new ImagePromptValidationError(`图片提示词字段重复：${key}`);
        declared.add(key);
        return readValue(value);
    }
    function characterField(indexText, field, value) {
        const index = Number(indexText);
        if (!Number.isSafeInteger(index) || index < 1) {
            throw new ImagePromptValidationError(`Character 编号必须是正整数：${indexText}`);
        }
        const character = characters.get(index) || {};
        character[field] = declare(`Character ${index} ${field === 'prompt' ? 'Prompt' : 'UC'}`, value);
        characters.set(index, character);
    }

    for (const statement of statements) {
        if (compact) {
            const match = /^([1-9]\d*)\s*:\s*([\s\S]*)$/.exec(statement);
            if (!match || !Number.isSafeInteger(Number(match[1]))) {
                throw new ImagePromptValidationError(`图片提示词编号无效：${statement}`);
            }
            const index = Number(match[1]);
            if (index === 1) sceneComposition = declare('Scene Composition', match[2]);
            else {
                const parts = splitOutsideQuotes(match[2], '|', 1);
                characterField(index - 1, 'prompt', parts[0]);
                if (parts.length === 2) characterField(index - 1, 'uc', parts[1]);
            }
            continue;
        }
        const scene = SCENE_PATTERN.exec(statement);
        const prompt = PROMPT_PATTERN.exec(statement);
        const uc = UC_PATTERN.exec(statement);
        if (scene) sceneComposition = declare('Scene Composition', scene[1]);
        else if (prompt) characterField(prompt[1], 'prompt', prompt[2]);
        else if (uc) characterField(uc[1], 'uc', uc[2]);
        else throw new ImagePromptValidationError(`未知图片提示词字段：${statement}`);
    }

    const indexes = [...characters.keys()].sort((left, right) => left - right);
    const ordered = indexes.map((index, position) => {
        if (index !== position + 1) {
            throw new ImagePromptValidationError(`Character ${index} 不连续，缺少 Character ${position + 1}`);
        }
        return characters.get(index);
    });
    return createDrawingPromptInput({ sceneComposition, characters: ordered });
}

export function serializeImagePromptFields(fields) {
    const input = createDrawingPromptInput(fields);
    const lines = [createSceneCompositionLine(writeValue(input.sceneComposition))];
    input.characters.forEach((character, index) => {
        lines.push(createCharacterPromptLine(index + 1, writeValue(character.prompt)));
        if (character.uc) lines.push(createCharacterUcLine(index + 1, writeValue(character.uc)));
    });
    return lines.join('\n');
}

function normalizeFields(fields) {
    if (typeof fields?.sceneComposition !== 'string' || !fields.sceneComposition.trim()) {
        throw new ImagePromptValidationError('图片提示词缺少非空 Scene Composition');
    }
    if (!Array.isArray(fields.characters)) throw new ImagePromptValidationError('图片 characters 必须是数组');
    return {
        sceneComposition: fields.sceneComposition.trim(),
        characters: fields.characters.map((character, index) => {
            if (typeof character?.prompt !== 'string' || !character.prompt.trim()) {
                throw new ImagePromptValidationError(`Character ${index + 1} Prompt 不能为空`);
            }
            if (character.uc !== undefined && typeof character.uc !== 'string') {
                throw new ImagePromptValidationError(`Character ${index + 1} UC 必须是字符串`);
            }
            return { prompt: character.prompt.trim(), uc: character.uc === undefined ? '' : character.uc.trim() };
        }),
    };
}

function readValue(source) {
    const value = source.trim();
    if (!value.startsWith('"')) return value;
    try {
        const parsed = JSON.parse(value);
        if (typeof parsed !== 'string') throw new TypeError('字段必须是字符串');
        return parsed;
    } catch (error) {
        throw new ImagePromptValidationError(`图片提示词字段的引号格式错误：${error.message}`);
    }
}

function writeValue(value) {
    if (!/[;"\r\n]/.test(value) && !value.includes('###')) return value;
    // A quoted field may contain statement delimiters. Escape image boundaries
    // as JSON characters so the outer source tokenizer still sees one image.
    return JSON.stringify(value).replaceAll('###', '\\u0023\\u0023\\u0023');
}

function splitOutsideQuotes(text, delimiter, maxSplits = Infinity) {
    const parts = [];
    let start = 0;
    let quoted = false;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (escaped) { escaped = false; continue; }
        if (quoted && char === '\\') { escaped = true; continue; }
        if (char === '"') { quoted = !quoted; continue; }
        if (!quoted && char === delimiter && parts.length < maxSplits) {
            parts.push(text.slice(start, index));
            start = index + 1;
        }
    }
    if (quoted) throw new ImagePromptValidationError('图片提示词字段的引号未闭合');
    parts.push(text.slice(start));
    return parts;
}
