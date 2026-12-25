/**
 * NovelAI interpretation of the shared image prompt data model.
 */
import { NOVELAI_SIZE_PRESETS } from './novelAiSettings.js';
import { ImagePromptValidationError, readImagePromptFields, serializeImagePromptFields } from '../model/imagePromptSyntax.js';
import {
    createImageBlockText,
    getSceneCompositionLabel,
    getImageDimensionPrefixes,
} from '../model/imageBlockSyntax.js';

export { ImagePromptValidationError, stripImageWrapper } from '../model/imagePromptSyntax.js';

const SIZE_TOKEN_ALIASES = new Map([
    ['landscape', 'landscape'], ['horizontal', 'landscape'], ['wide', 'landscape'],
    ['square', 'square'], ['vertical', 'vertical'], ['portrait', 'vertical'],
]);

export function parseImagePrompt(input) {
    const fields = readImagePromptFields(input);
    const scene = parseSceneComposition(fields.sceneComposition);
    return {
        raw: serializeImagePromptFields(fields),
        scene: scene.prompt,
        sizePreset: scene.sizePreset,
        sizeToken: scene.sizeToken,
        characters: fields.characters.map((character, index) => {
            const parsed = parseCharacterPrompt(character.prompt);
            return { index: index + 1, prompt: parsed.prompt, uc: character.uc, center: parsed.center };
        }),
    };
}

export function validateImagePrompt(parsedPrompt, {
    requireScene = true,
    requireSizeToken = true,
} = {}) {
    const parsed = parsedPrompt && typeof parsedPrompt === 'object' ? parsedPrompt : {};
    if (!String(parsed.raw ?? '').trim() && !String(parsed.scene ?? '').trim() && !Array.isArray(parsed.characters)) {
        throw new ImagePromptValidationError('图片提示词为空');
    }

    if (requireScene && !String(parsed.scene ?? '').trim()) {
        throw new ImagePromptValidationError(`图片提示词缺少非空 ${getSceneCompositionLabel()}`);
    }

    if (requireSizeToken && (!parsed.sizePreset || !NOVELAI_SIZE_PRESETS[parsed.sizePreset])) {
        throw new ImagePromptValidationError(`${getSceneCompositionLabel()} 缺少合法尺寸前缀 ${getImageDimensionPrefixes().join('、')}`);
    }

    const characters = Array.isArray(parsed.characters) ? parsed.characters : [];
    if (!String(parsed.scene ?? '').trim() && characters.length === 0) {
        throw new ImagePromptValidationError('图片提示词至少需要 Scene Composition 或 Character Prompt');
    }

    characters.forEach((character, index) => {
        const expectedIndex = index + 1;
        if (Number(character?.index || expectedIndex) !== expectedIndex) {
            throw new ImagePromptValidationError(`Character ${Number(character?.index)} 不连续，缺少 Character ${expectedIndex}`);
        }
        if (!String(character?.prompt ?? '').trim()) {
            throw new ImagePromptValidationError(`Character ${expectedIndex} Prompt 不能为空`);
        }
    });

    return parsedPrompt;
}

export function resolvePromptDimensions(parsedPrompt) {
    const preset = NOVELAI_SIZE_PRESETS[parsedPrompt.sizePreset];
    return {
        width: preset.width,
        height: preset.height,
        preset: parsedPrompt.sizePreset,
    };
}

export function getDefaultCenter(settings) {
    switch (settings?.novelAiDefaultPosition) {
        case 'center': return { x: 0.5, y: 0.5 };
        case 'left': return { x: 0.3, y: 0.5 };
        case 'right': return { x: 0.7, y: 0.5 };
        case 'none': return {};
        default: throw new ImagePromptValidationError(`未知人物默认位置：${settings?.novelAiDefaultPosition}`);
    }
}

function centersToCoordinates(centerText) {
    const match = centerText.trim().match(/^([a-e])([1-5])$/i);
    if (!match) throw new ImagePromptValidationError(`角色坐标无效：${centerText}，必须为 a1 至 e5`);

    const xMap = { a: 0.1, b: 0.3, c: 0.5, d: 0.7, e: 0.9 };
    const yMap = { 1: 0.1, 2: 0.3, 3: 0.5, 4: 0.7, 5: 0.9 };
    return {
        x: xMap[match[1].toLowerCase()],
        y: yMap[match[2]],
    };
}

export function normalizePromptForDisplay(rawText) {
    const parsed = parseImagePrompt(rawText);
    validateImagePrompt(parsed);
    return createImageBlockText(serializeImagePromptFields({
        sceneComposition: `${parsed.sizeToken ? `${parsed.sizeToken}|` : ''}${parsed.scene}`,
        characters: parsed.characters.map(character => {
            const suffix = coordinateToCenterToken(character.center);
            return { prompt: `${character.prompt}${suffix ? ` | centers:${suffix}` : ''}`, uc: character.uc };
        }),
    }));
}

function parseSceneComposition(sceneText) {
    const pipeIndex = sceneText.indexOf('|');
    if (pipeIndex <= 0) {
        return { prompt: sceneText, sizePreset: '', sizeToken: '' };
    }

    const candidate = sceneText.slice(0, pipeIndex).trim().toLowerCase();
    const mapped = SIZE_TOKEN_ALIASES.get(candidate);
    if (!mapped) {
        return { prompt: sceneText, sizePreset: '', sizeToken: '' };
    }

    return {
        prompt: sceneText.slice(pipeIndex + 1).trim(),
        sizePreset: mapped,
        sizeToken: candidate,
    };
}

function parseCharacterPrompt(promptText) {
    const markers = [...promptText.matchAll(/(?:^|\|)\s*centers?\s*:/gi)];
    if (markers.length === 0) {
        return { prompt: promptText, center: {} };
    }
    if (markers.length > 1) throw new ImagePromptValidationError('一个人物只能指定一次角色坐标');
    const marker = markers[0];

    const prompt = promptText.slice(0, marker.index).trim();
    return {
        prompt,
        center: centersToCoordinates(promptText.slice(marker.index + marker[0].length)),
    };
}

function coordinateToCenterToken(center) {
    if (!center || typeof center !== 'object' || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return '';
    const xs = [['a', 0.1], ['b', 0.3], ['c', 0.5], ['d', 0.7], ['e', 0.9]];
    const ys = [['1', 0.1], ['2', 0.3], ['3', 0.5], ['4', 0.7], ['5', 0.9]];
    const nearest = (pairs, value) => pairs.reduce((best, pair) => Math.abs(pair[1] - value) < Math.abs(best[1] - value) ? pair : best, pairs[0])[0];
    return `${nearest(xs, center.x)}${nearest(ys, center.y)}`;
}
