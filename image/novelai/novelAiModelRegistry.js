/** Model prompt text is loaded only by the image feature. Capabilities live in the shared model contract. */

import { NOVELAI_MODELS, getNovelAiModelDefinition, NovelAiModelRegistryError } from '../model/novelAiModelDefinitions.js';
export * from '../model/novelAiModelDefinitions.js';

const MODEL_PROMPTS = {
  'nai-diffusion-5-full': {
    qualityPrompt: 'very aesthetic, masterpiece, no text',
    negativePresets: {
      'Human Focus': 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
      Heavy: 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
      Light: 'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
      'Furry Focus': '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic'
    }
  },
  'nai-diffusion-5-curated': {
    qualityPrompt: 'very aesthetic, masterpiece, no text',
    negativePresets: {
      'Human Focus': 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
      Heavy: 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
      Light: 'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
      'Furry Focus': '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic'
    }
  },
  'nai-diffusion-4-5-full': {
    qualityPrompt: 'very aesthetic, masterpiece, no text',
    negativePresets: {
      'Human Focus': 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
      Heavy: 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
      Light: 'lowres, artistic error, scan artifacts, worst quality, bad quality, jpeg artifacts, multiple views, very displeasing, too many watermarks, negative space, blank page',
      'Furry Focus': '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic'
    }
  },
  'nai-diffusion-4-5-curated': {
    qualityPrompt: 'very aesthetic, masterpiece, no text, -0.8::feet::, rating:general',
    negativePresets: {
      'Human Focus': 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, bad anatomy, bad hands, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, @_@, mismatched pupils, glowing eyes, negative space, blank page',
      Heavy: 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page',
      Light: 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page'
    }
  },
  'nai-diffusion-4-full': {
    qualityPrompt: 'no text, best quality, very aesthetic, absurdres',
    negativePresets: {
      Heavy: 'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, multiple views, logo, too many watermarks, white blank page, blank page',
      Light: 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, white blank page, blank page'
    }
  },
  'nai-diffusion-4-curated-preview': {
    qualityPrompt: 'rating:general, best quality, very aesthetic, absurdres',
    negativePresets: {
      Heavy: 'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, logo, dated, signature, multiple views, gigantic breasts, white blank page, blank page',
      Light: 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, logo, dated, signature, white blank page, blank page'
    }
  },
  'nai-diffusion-3': {
    qualityPrompt: 'best quality, amazing quality, very aesthetic, absurdres',
    negativePresets: {
      Heavy: 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract]',
      Light: 'lowres, jpeg artifacts, worst quality, watermark, blurry, very displeasing',
      'Human Focus': 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract], bad anatomy, bad hands, @_@, mismatched pupils, heart-shaped pupils, glowing eyes'
    }
  }
};

export const NOVELAI_POSITIVE_QUALITY_PRESETS = Object.freeze([
    Object.freeze({ value: 'auto', label: '自动（按模型）' }),
    Object.freeze({ value: 'none', label: '禁用' }),
    Object.freeze({ value: 'best quality, amazing quality, very aesthetic, absurdres', label: '通用高质量' }),
    ...NOVELAI_MODELS
        .map(({ value, label }) => ({ value: MODEL_PROMPTS[value].qualityPrompt, label: label.replace(/^NAI Diffusion /, '') }))
        .filter((option, index, options) => option.value && options.findIndex(item => item.value === option.value) === index)
        .map(Object.freeze),
]);


export function resolveNovelAiQualityPrompt(model, preset) {
    getNovelAiModelDefinition(model);
    if (preset === 'none') return '';
    if (typeof preset !== 'string' || !preset.trim()) throw new NovelAiModelRegistryError('正面质量预设不能为空');
    return preset === 'auto' ? MODEL_PROMPTS[model].qualityPrompt : preset;
}

export function resolveNovelAiNegativePresetPrompt(model, preset) {
    const definition = getNovelAiModelDefinition(model);
    if (!definition.negativePresetNames.includes(preset)) {
        throw new NovelAiModelRegistryError(`${definition.label} 不支持负面预设：${preset}`);
    }
    return preset === 'None' ? '' : MODEL_PROMPTS[model].negativePresets[preset];
}
