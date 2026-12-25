/**
 * NovelAI 图片任务控制器的生产 Adapter。
 *
 * 核心状态机位于 imageGenerationControllerCore；本模块只注入浏览器缓存、
 * payload、client 和默认串行队列。
 *
 * @module imageGen/imageGenerationController
 */

import { buildNovelAiRequest } from '../novelai/novelAiPayload.js';
import { generateNovelAiImage } from '../novelai/novelAiClient.js';
import { createImageCacheKey, getCachedImage, putCachedImage } from './imageCache.js';
import { enqueueGeneration } from './generationQueue.js';
import { createImageGenerationControllerCore } from './imageGenerationControllerCore.js';
import { createImageJobRenderQueue } from './imageJobRenderQueue.js';
import { showToast } from './imageDomUtils.js';

export function createImageGenerationController({ renderJobWrappers, ...options } = {}) {
    const view = createImageJobRenderQueue({
        renderJob: renderJobWrappers,
        reportError: (error, jobId) => {
            console.error('[MemoryTable] 图片显示失败:', jobId, error);
            showToast('error', `图片显示失败：${error.message}`);
        },
    });
    return createImageGenerationControllerCore({
        buildRequest: buildNovelAiRequest,
        generateImage: generateNovelAiImage,
        getCachedArtifact: getCachedImage,
        putCachedArtifact: putCachedImage,
        createRequestKey: createImageCacheKey,
        enqueueTask: enqueueGeneration,
        ...options,
        requestRender: view.request,
    });
}
