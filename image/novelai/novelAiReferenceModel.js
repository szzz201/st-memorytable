import { getModelEncodingKey, isNovelAiV3Model } from './novelAiSettings.js';

/** Encoded bytes retain the parameters that produced them, separately from editable settings. */
export function getVibeReferenceProblem(ref, targetModel = ref.model) {
    if (isNovelAiV3Model(targetModel)) return ref.processedAssetId || ref.imageAssetId ? '' : '缺少图片资源';
    if (getModelEncodingKey(ref.model) !== getModelEncodingKey(targetModel)) {
        return '适用模型与当前绘图模型不同';
    }
    const encoding = ref.encoding;
    if (!encoding?.assetId) return '尚未处理';
    if (encoding.imageAssetId !== ref.imageAssetId || encoding.model !== ref.model || encoding.informationExtracted !== ref.informationExtracted) {
        return '原图或编码参数已更改，需要重新处理';
    }
    return '';
}

export function createVibeEncodingBinding(assetId, { imageAssetId, model, informationExtracted }) {
    if (!assetId || typeof imageAssetId !== 'string' || !model || !Number.isFinite(informationExtracted) || informationExtracted < 0 || informationExtracted > 1) {
        throw new TypeError('氛围编码必须包含资源、模型和有效的信息提取参数');
    }
    return { assetId, imageAssetId, model, informationExtracted };
}
