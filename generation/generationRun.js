import { GenerationRunState } from './generationRunState.js';
import { cancelLoadedAsyncRuns, loadAsyncRuntime, getReadyImageRuntime, loadImageRuntimeFeature, hasImageRuntimeFeature } from './lifecyclePorts.js';
import { disposeStreamingMacroRenderState } from './streamingMacroRender.js';
import { createLazyRuntimeCommandQueue } from '../utils/lazyRuntimeCommandQueue.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { createRawImageIntentDispatcher } from '../image/rawImageIntentDispatcher.js';
import { pinImageArtifactBindingForContext } from '../image/model/imageArtifactBinding.js';
import { getSettings } from '../settings/settings.js';
import { redactSensitiveText } from '../utils/redaction.js';
import { resetChatReadingPosition } from '../projection/chatReadingPosition.js';
import { trackReplyWork } from '../host/chatPersistence.js';
import { clearGenerationPrompts } from '../prompt/promptInjector.js';
import { notify } from '../utils/notifications.js';

export const generationState = new GenerationRunState({
    cancelAsyncRuns: cancelLoadedAsyncRuns,
    disposeStreamingMacroRenderState,
});

export const asyncRuntimeCommands = createLazyRuntimeCommandQueue({
    loadRuntime: loadAsyncRuntime,
    onError: error => {
        const frame = generationState.getGenerationFrame();
        if (!asyncRuntimeOptionsByFrame.get(frame)?.isCurrent()) return;
        cancelLoadedAsyncRuns();
        tracePipeline('async.failed', { runId: frame.runId, messageId: frame.messageId, reason: error.code || 'ASYNC_RUNTIME_FAILED' });
        reportRuntimeFailure(error, 'MemoryTable 异步处理已停止', frame.settingsSnapshot);
    },
});

export const asyncRuntimeOptionsByFrame = new WeakMap();

export const rawImageIntentDispatcher = createRawImageIntentDispatcher({
    getReadyRuntime: getReadyImageRuntime,
    loadRuntime: binding => loadImageRuntimeForReply(binding.messageObj, binding.branchId),
    pinArtifactBinding: pinImageArtifactBindingForContext,
    onError: reportImageSubmissionError,
});

/** 关闭生图时不登记图片任务，正文和表格照常处理。 */
export function submitSourceImages(intents, options) {
    if (getSettings().novelAiEnabled) rawImageIntentDispatcher.submit(intents, options);
}

const reportedRuntimeErrorRuns = new WeakMap();

let generationDependencyChange = new AbortController();

let observedStream = null;

let releaseHostStream = null;

export function reportRuntimeFailure(error, title, settingsSnapshot = getSettings()) {
    const runId = generationState.getGenerationFrame()?.runId || '';
    if (reportedRuntimeErrorRuns.has(error) && reportedRuntimeErrorRuns.get(error) === runId) return;
    reportedRuntimeErrorRuns.set(error, runId);
    const secrets = [
        settingsSnapshot.novelAiApiKey, settingsSnapshot.generalApiKey,
        settingsSnapshot.generalBaseUrl,
    ];
    // 酒馆的显示组件出错后只说自己已停止，最初的原因放在 cause 里。
    const cause = error.cause?.message && !error.message.includes(error.cause.message) ? error.cause : null;
    const message = cause ? `${error.message}：${cause.message}` : error.message;
    const stack = [error, cause].filter(Boolean).map(item => item.stack || item.message).join('\n原因：');
    const detail = redactSensitiveText(message, secrets).slice(0, 2000);
    console.error(`[${title}]`, redactSensitiveText(stack, secrets));
    notify('error', detail, title);
}

export function reportImageSubmissionError(error, { messageId = null, settingsSnapshot } = {}) {
    reportRuntimeFailure(
        error,
        messageId === null ? 'MemoryTable 图片模块失败' : `MemoryTable 消息 #${messageId} 图片提交失败`,
        settingsSnapshot,
    );
}

export async function loadImageRuntime() {
    try {
        return await loadImageRuntimeFeature();
    } catch (error) {
        reportImageSubmissionError(error);
        throw error;
    }
}

// 首次加载绘图模块也属于这条回复的工作。模块就绪后，图片任务接管等待。
export async function loadImageRuntimeForReply(message, branchId) {
    const finish = trackReplyWork(message, branchId);
    try {
        return await loadImageRuntime();
    } finally {
        finish();
    }
}

export function warmImageRuntimeForGeneration(settings) {
    const apiKey = String(settings?.novelAiApiKey ?? '').trim();
    if (!hasImageRuntimeFeature() || !settings.novelAiEnabled || !apiKey) return;
    // A role-reply generation is an explicit feature use. Initialize the image
    // runtime in parallel with early text tokens so the first completed image
    // intent normally reaches an already-ready task controller.
    void loadImageRuntime().catch(reportImageSubmissionError);
}

export function invalidateGenerationDependencies() {
    generationDependencyChange.abort();
    generationDependencyChange = new AbortController();
}

export function resetTransientGenerationState({ clearPendingBaseTable = false } = {}) {
    clearGenerationPrompts();
    invalidateGenerationDependencies();
    resetChatReadingPosition();
    releaseObservedHostStream();
    asyncRuntimeCommands.reset();
    generationState.reset({ clearPendingBaseTable });
}

export function getGenerationDependencySignal() {
    return generationDependencyChange.signal;
}

export function getObservedHostStream() {
    return observedStream;
}

export function setObservedHostStream(processor, release) {
    observedStream = processor;
    releaseHostStream = release;
}

export function releaseObservedHostStream() {
    releaseHostStream?.();
    releaseHostStream = null;
    observedStream = null;
}
