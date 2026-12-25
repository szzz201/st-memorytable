/** Shared image block grammar for source compilation and drawing results. */

const IMAGE_DIMENSIONS = Object.freeze([
    'vertical',
    'landscape',
    'square',
]);

export const IMAGE_BLOCK_START = 'image###';
export const IMAGE_BLOCK_END = '###';
const IMAGE_WRAPPER_START = '<image>';
const IMAGE_WRAPPER_END = '</image>';

export const IMAGE_SYNTAX_RESERVED_TOKENS = Object.freeze([
    IMAGE_BLOCK_START,
    IMAGE_BLOCK_END,
    IMAGE_WRAPPER_START,
    IMAGE_WRAPPER_END,
]);

export const IMAGE_FIELD_RESERVED_CHARACTERS = Object.freeze([
    ';',
]);

const IMAGE_FIELD_LABELS = Object.freeze({
    sceneComposition: 'Scene Composition',
    character: 'Character',
    prompt: 'Prompt',
    uc: 'UC',
});

export function getImageDimensionPrefixes() {
    return IMAGE_DIMENSIONS.map(dimension => `${dimension}|`);
}

export function getSceneCompositionLabel() {
    return IMAGE_FIELD_LABELS.sceneComposition;
}

function characterPromptLabel(index) {
    return createCharacterFieldLabel(index, IMAGE_FIELD_LABELS.prompt);
}

function characterUcLabel(index) {
    return createCharacterFieldLabel(index, IMAGE_FIELD_LABELS.uc);
}

export function createSceneCompositionLine(value) {
    return `${getSceneCompositionLabel()}:${String(value ?? '')};`;
}

export function createCharacterPromptLine(index, value) {
    return `${characterPromptLabel(index)}:${String(value ?? '')};`;
}

export function createCharacterUcLine(index, value) {
    return `${characterUcLabel(index)}:${String(value ?? '')};`;
}

export function createImageBlockText(body) {
    return `${IMAGE_BLOCK_START}${String(body ?? '')}${IMAGE_BLOCK_END}`;
}

function createImageBlockPattern(flags = 'g') {
    return new RegExp(
        `${escapeRegExp(IMAGE_BLOCK_START)}([\\s\\S]*?)${escapeRegExp(IMAGE_BLOCK_END)}`,
        flags,
    );
}

export function createWrappedImageBlockPattern() {
    return new RegExp(
        `^\\s*${escapeRegExp(IMAGE_BLOCK_START)}([\\s\\S]*?)${escapeRegExp(IMAGE_BLOCK_END)}\\s*$`,
    );
}

export function createSceneCompositionPattern() {
    return createFieldPattern(getSceneCompositionLabel());
}

export function createCharacterPromptPattern() {
    return createCharacterFieldPattern(IMAGE_FIELD_LABELS.prompt);
}

export function createCharacterUcPattern() {
    return createCharacterFieldPattern(IMAGE_FIELD_LABELS.uc);
}

function createCharacterFieldLabel(index, fieldLabel) {
    const numeric = Number.parseInt(index, 10);
    if (!Number.isInteger(numeric) || numeric <= 0) {
        throw new Error(`legacy Character index 必须是正整数：${index}`);
    }
    return `${IMAGE_FIELD_LABELS.character} ${numeric} ${fieldLabel}`;
}

function createFieldPattern(label) {
    return new RegExp(`^\\s*${flexibleLabelPattern(label)}\\s*:\\s*([\\s\\S]*)$`, 'i');
}

function createCharacterFieldPattern(fieldLabel) {
    return new RegExp(
        `^\\s*${flexibleLabelPattern(IMAGE_FIELD_LABELS.character)}\\s+(\\d+)\\s+${flexibleLabelPattern(fieldLabel)}\\s*:\\s*([\\s\\S]*)$`,
        'i',
    );
}

function flexibleLabelPattern(label) {
    return String(label ?? '')
        .trim()
        .split(/\s+/)
        .map(escapeRegExp)
        .join('\\s+');
}

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const IMAGE_BLOCK_REGEX = createImageBlockPattern('g');

export function collectImageMatches(fullText) {
    const matches = [];
    let match;
    IMAGE_BLOCK_REGEX.lastIndex = 0;
    while ((match = IMAGE_BLOCK_REGEX.exec(String(fullText ?? ''))) !== null) {
        const body = String(match[1] ?? '').trim();
        matches.push({
            fullText: match[0],
            body,
            startIndex: match.index,
            endIndex: match.index + match[0].length,
        });
    }
    return matches;
}
