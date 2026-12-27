/**
 * NovelAI 独立图片任务控制器。
 *
 * DOM 只投影 job 状态。GenerationTask 在创建时固定 request/settings，进入
 * 队列后不再受聊天、swipe、编辑、删除或 wrapper 可见性影响。
 *
 * @module imageGen/imageGenerationControllerCore
 */

import { formatImageJobError, showToast } from './imageDomUtils.js';
import { createLogicalImageJobId, getImageJob, scheduleImageJobPrune } from './imageJobStore.js';
import { withPaidRequestDeadline } from './paidRequestDeadline.js';
import { requireImageBlob } from './imageObjectUrlRegistry.js';
import {
    createImageArtifactBinding,
    getImageArtifactRefForBinding,
    ImageArtifactBindingExpiredError,
    requirePinnedImageArtifactBinding,
    writeImageArtifactRefForBinding,
} from '../model/imageArtifactRef.js';
import {
    createImageGenerationTask,
    createNovelAiRequestIdentity,
    createNovelAiSettingsSnapshot,
    createUniqueArtifactId,
} from './imageGenerationTask.js';

export function createImageGenerationControllerCore({
    getSettings,
    requestRender,
    resolveArtifactBinding,
    confirmManualBinding,
    onArtifactRefChanged,
    trackArtifactBinding,
    releaseArtifactBinding,
    buildRequest,
    generateImage,
    getCachedArtifact,
    putCachedArtifact,
    createRequestKey,
    enqueueTask,
    pinArtifactBinding = createImageArtifactBinding,
    readArtifactRef = getImageArtifactRefForBinding,
    writeArtifactRef = writeImageArtifactRefForBinding,
} = {}) {
    requireFunction(buildRequest, 'buildRequest');
    requireFunction(generateImage, 'generateImage');
    requireFunction(getCachedArtifact, 'getCachedArtifact');
    requireFunction(putCachedArtifact, 'putCachedArtifact');
    requireFunction(createRequestKey, 'createRequestKey');
    requireFunction(enqueueTask, 'enqueueTask');

    const activeTasksByRequestKey = new Map();
    const activeArtifactBindingsByJob = new WeakMap();

    async function triggerGeneration(button, { force = false } = {}) {
        const wrapper = button?.closest('.memorytable-nai-wrapper');
        const job = requireRegisteredJob(button?.dataset?.memorytableImageId);
        return runUserGeneration(job, () => startImageJob(job, {
            manual: true,
            force: force || job.artifactMissing === true || Boolean(job.promptOverride),
            promptOverride: job.promptOverride,
            silent: false,
            artifactBinding: resolveArtifactBinding(wrapper, job),
        }));
    }

    function editImagePrompt(wrapper, editPrompt, { silent = false } = {}) {
        const job = requireRegisteredJob(wrapper?.dataset?.memorytableImageId);
        return runUserGeneration(job, async () => {
            let binding = null;
            let transferred = false;
            try {
                binding = resolveBinding(resolveArtifactBinding(wrapper, job));
                if (!trackBinding(binding)) throw new ImageArtifactBindingExpiredError();
                const prompt = job.promptOverride ?? job.prompt;
                if (!prompt.trim()) throw new Error(`图片任务 ${job.id} 缺少提示词`);
                const edited = await editPrompt(prompt);
                if (edited === null) return job;
                if (typeof edited !== 'string') throw new TypeError('图片提示词编辑结果必须是字符串或取消');
                if (!edited.trim()) {
                    if (!silent) showToast('warning', '提示词不能为空');
                    return job;
                }
                // Transfer the same pinned binding to the ordinary task. The
                // wrapper may have been replaced while the dialog was open.
                transferred = true;
                return await startImageJob(job, {
                    manual: true, force: true, silent, artifactBinding: binding, promptOverride: edited.trim(),
                });
            } catch (error) {
                if (!(error instanceof ImageArtifactBindingExpiredError)) throw error;
                reportExpiredBinding(error, silent);
                return job;
            } finally {
                if (!transferred) releaseBinding(binding);
            }
        });
    }

    async function startImageJob(job, {
        manual = false,
        force = false,
        silent = false,
        artifactBinding = null,
        requireArtifactIdentityMatch = false,
        promptOverride = null,
        settingsSnapshot: providedSettingsSnapshot = null,
    } = {}) {
        if (!job) {
            releaseBinding(artifactBinding);
            throw new TypeError('图片生成缺少任务');
        }
        job.pendingOperations++;
        let binding = null;
        let ownsBinding = false;
        try {
            binding = resolveBinding(artifactBinding);
            ownsBinding = binding !== activeArtifactBindingsByJob.get(job);
            if (ownsBinding && !trackBinding(binding)) throw new ImageArtifactBindingExpiredError();
            const settingsSnapshot = createNovelAiSettingsSnapshot(providedSettingsSnapshot || getSettings?.());

            while (job.promise) {
                if (!force) {
                    if (ownsBinding) {
                        ownsBinding = false;
                        releaseBinding(binding);
                    }
                    return await job.promise;
                }
                await job.promise;
                ownsBinding = binding !== activeArtifactBindingsByJob.get(job);
                if (ownsBinding && !trackBinding(binding)) throw new ImageArtifactBindingExpiredError();
            }

            job.operationRevision = getJobOperationRevision(job) + 1;
            activeArtifactBindingsByJob.set(job, binding);
            const operation = runImageJob(job, {
                manual,
                force,
                silent,
                artifactBinding: binding,
                settingsSnapshot,
                promptOverride,
                requireArtifactIdentityMatch: requireArtifactIdentityMatch === true,
            });
            const operationPromise = operation.finally(() => {
                try {
                    releaseBinding(binding);
                } finally {
                    activeArtifactBindingsByJob.delete(job);
                    if (job.promise === operationPromise) job.promise = null;
                    job.activeTask = null;
                    scheduleImageJobPrune();
                    renderJob(job);
                }
            });
            ownsBinding = false; // The accepted operation now releases its binding.
            job.promise = operationPromise;
            return await operationPromise;
        } catch (error) {
            if (!(error instanceof ImageArtifactBindingExpiredError)) throw error;
            reportExpiredBinding(error, silent);
            return job;
        } finally {
            try {
                if (ownsBinding) releaseBinding(binding);
            } finally {
                job.pendingOperations--;
                scheduleImageJobPrune();
            }
        }
    }

    /**
     * 编辑后的投影只恢复该 slot 已有 artifact；绝不捕获新设置、构建请求、
     * 进入队列或触发网络。用于“编辑保留旧图但不自动重新生成”的产品规则。
     */
    async function restoreImageJobArtifact(job, { artifactBinding = null } = {}) {
        if (!job) {
            releaseBinding(artifactBinding);
            throw new TypeError('图片恢复缺少任务');
        }
        if (job.promise) {
            const activeBinding = activeArtifactBindingsByJob.get(job) || null;
            if (artifactBinding && artifactBinding !== activeBinding) releaseBinding(artifactBinding);
            return false;
        }

        let binding = null;
        const operationRevision = getJobOperationRevision(job);
        job.pendingOperations++;
        try {
            binding = resolveBinding(artifactBinding);
            if (!trackBinding(binding)) throw new ImageArtifactBindingExpiredError();
            const restored = await restoreArtifactBinding(job, binding, {
                expectedOperationRevision: operationRevision,
            });
            // A source-owned task may begin and even finish while IndexedDB is
            // loading an older artifact. The monotonic revision keeps that late
            // hydration result from mutating or resetting the newer job state.
            if (getJobOperationRevision(job) !== operationRevision) return false;
            if (!restored) {
                job.status = 'idle';
                job.statusText = '';
                job.error = null;
                job.artifactMissing = false;
                job.transientArtifact = false;
                renderJob(job);
            }
            return restored;
        } catch (error) {
            if (error instanceof ImageArtifactBindingExpiredError) {
                console.warn('[MemoryTable][NovelAI] 恢复历史图片时消息分支已失效:', error);
                return false;
            }
            if (getJobOperationRevision(job) === operationRevision) {
                job.status = 'error';
                job.error = error;
                renderJob(job);
            }
            throw error;
        } finally {
            try {
                releaseBinding(binding);
            } finally {
                job.pendingOperations--;
                scheduleImageJobPrune();
            }
        }
    }

    async function runImageJob(job, {
        manual,
        force,
        silent,
        artifactBinding,
        settingsSnapshot,
        requireArtifactIdentityMatch,
        promptOverride,
    }) {
        const presentedState = captureArtifactState(job);
        const previousState = force ? presentedState : null;

        try {
            // History restoration consumes the saved artifact directly. A source
            // request must first establish the effective request it is asking for.
            if (!force && !requireArtifactIdentityMatch) {
                if (await restoreArtifactBinding(job, artifactBinding)) {
                    if (!job.artifactMissing) return job;
                    // This is an accepted generation request. A proven missing
                    // artifact is regenerated under the same pinned operation.
                    force = true;
                }
                if (presentedState?.transientArtifact || presentedState?.artifactRef) {
                    if (!presentedState.transientArtifact) await persistArtifactBinding(artifactBinding, presentedState.artifactRef);
                    return job;
                }
            }

            job.status = 'building';
            job.statusText = '正在构建 NovelAI 参数…';
            job.error = null;
            job.keepExistingOutput = Boolean(presentedState?.imageData);
            renderJob(job);

            const prompt = promptOverride ?? job.prompt;
            const request = await buildRequest(promptOverride ?? job.promptSource, settingsSnapshot);
            const task = await createTaskForRequest({
                logicalJobId: promptOverride ? createLogicalImageJobId(promptOverride) : job.logicalJobId,
                prompt,
                request,
                settingsSnapshot,
                force,
            });

            if (!force && requireArtifactIdentityMatch) {
                const requiredIdentity = { logicalJobId: task.logicalJobId, requestKey: task.requestKey };
                const presentedMatches = presentedState && (presentedState.transientArtifact
                    ? presentedState.transientRequestKey === task.requestKey
                    : artifactRefMatchesIdentity(presentedState.artifactRef, requiredIdentity));
                if (presentedMatches) {
                    restoreArtifactState(job, presentedState);
                    if (!presentedState.transientArtifact) await persistArtifactBinding(artifactBinding, presentedState.artifactRef);
                    renderJob(job);
                    return job;
                }
                discardMismatchedArtifactState(job, requiredIdentity);
                const restored = await restoreArtifactBinding(job, artifactBinding, {
                    requiredLogicalJobId: task.logicalJobId,
                    requiredRequestKey: task.requestKey,
                });
                if (restored && !job.artifactMissing) return job;
            }

            job.activeTask = task;
            job.request = task.requestSnapshot;
            job.settingsSnapshot = task.settingsSnapshot;

            // Join before reading IndexedDB. A read queued behind a failing write
            // can otherwise miss both the image and the just-completed paid task.
            const active = !force && activeTasksByRequestKey.get(task.requestKey);
            const unavailable = !getSettings().novelAiEnabled ? 'NovelAI 生图已关闭，请先在 MemoryTable 设置中开启'
                : !settingsSnapshot.novelAiApiKey.trim() ? '请先在 MemoryTable 设置中填写 NovelAI API Key' : '';
            const record = active || {
                lookup: force ? null : getCachedArtifact(task.artifactId),
                users: 0, ready: null, listeners: new Set(),
            };
            if (active) {
                job.status = 'queued';
                job.statusText = '等待相同 NovelAI 任务完成…';
                renderJob(job);
            } else if (!force && !unavailable) {
                activeTasksByRequestKey.set(task.requestKey, record);
            }

            const publish = shared => {
                const result = shared.artifactRef === task.artifactRef ? shared : createTaskResult(task, shared.imageData, shared.displayRequest, {
                    cachePersisted: shared.cachePersisted,
                });
                applyArtifactState(job, result, { fromCache: record.owner !== task });
                renderJob(job);
                return result;
            };
            record.users++;
            try {
                const cached = await record.lookup;
                if (cached?.imageData) {
                    const result = createTaskResult(task, cached.imageData, cached.request);
                    await persistTaskArtifactBinding(artifactBinding, publish(result));
                    return job;
                }
                if (unavailable && !record.promise) {
                    restoreOrSetIdle(job, previousState);
                    if (!silent) showToast('warning', unavailable);
                    renderJob(job);
                    return job;
                }
                // Confirm each manual branch independently. An automatic task
                // sharing this prompt need not wait for that chat to be saved.
                if (manual) {
                    try {
                        await confirmManualBinding(artifactBinding);
                    } catch (cause) {
                        throw new Error(`未能确认原消息已保存，本次未发出生图请求。${cause.message}`, { cause });
                    }
                }
                record.listeners.add(publish);
                if (!record.promise) {
                    record.owner = task;
                    record.promise = generateArtifact(task, job, record);
                }
                if (record.ready) publish(record.ready);
                await persistTaskArtifactBinding(artifactBinding, publish(await record.promise));
            } finally {
                record.listeners.delete(publish);
                if (--record.users === 0 && activeTasksByRequestKey.get(task.requestKey) === record) {
                    activeTasksByRequestKey.delete(task.requestKey);
                }
            }
            return job;
        } catch (error) {
            const imageReady = retainReadyArtifactOnFailure(job, error);
            if (!imageReady && previousState?.imageData) {
                restoreArtifactState(job, previousState);
                job.lastGenerationError = error;
            } else if (!imageReady) {
                job.status = 'error';
                job.statusText = '';
                job.error = error;
                job.keepExistingOutput = false;
                job.request = job.request ? createLoggableRequest(job.request) : null;
                job.settingsSnapshot = null;
            }
            console.error(imageReady ? '[MemoryTable][NovelAI] 图片后续保存失败:' : '[MemoryTable][NovelAI] 生成失败:', error);
            if (imageReady || !silent) showToast('error', imageReady ? `图片保存失败：${error.message}` : formatImageJobError(error));
            renderJob(job);
            return job;
        }
    }

    async function createTaskForRequest({
        logicalJobId,
        prompt,
        request,
        settingsSnapshot,
        force,
    }) {
        const requestIdentity = await createNovelAiRequestIdentity(request, {
            randomSeed: settingsSnapshot.novelAiSeed === 0 || settingsSnapshot.novelAiSeed === -1,
        });
        const requestKey = await createRequestKey(requestIdentity);
        const artifactId = force ? createUniqueArtifactId(requestKey) : requestKey;
        return createImageGenerationTask({
            logicalJobId,
            prompt,
            requestKey,
            artifactId,
            request,
            settingsSnapshot,
        });
    }

    async function generateArtifact(task, job, record) {
        job.status = 'queued';
        job.statusText = '等待生成图片…';
        renderJob(job);
        const request = task.requestSnapshot;
        const settings = task.settingsSnapshot;
        const generated = await enqueueTask({
            id: task.id,
            requestKey: task.requestKey,
            artifactId: task.artifactId,
            run: async () => {
                job.status = 'generating';
                job.statusText = '正在生成图片…';
                renderJob(job);
                return withPaidRequestDeadline(signal => generateImage({
                    apiKey: settings.novelAiApiKey,
                    model: request.model,
                    input: request.input,
                    parameters: request.parameters,
                    safeRetryCount: settings.novelAiSafeRetryCount,
                    timeoutMs: settings.novelAiRequestTimeoutMs,
                    signal,
                }), { signal: task.signal, timeoutMs: settings.novelAiRequestTimeoutMs });
            },
        });
        // The paid queue owns network work. A slow local disk must not hold it.
        const imageData = requireImageBlob(generated, 'NovelAI 生成结果');
        record.ready = createTaskResult(task, imageData, request, { cachePersisted: false });
        for (const publish of record.listeners) publish(record.ready);
        const stored = await putCachedArtifact({
            id: task.artifactId,
            artifactId: task.artifactId,
            requestKey: task.requestKey,
            logicalJobId: task.logicalJobId,
            prompt: task.prompt,
            model: request.model,
            imageData,
            request: createLoggableRequest(request),
        });
        if (typeof stored?.cachePersisted !== 'boolean') throw new TypeError('图片缓存没有返回有效的保存凭据');
        return createTaskResult(task, requireImageBlob(stored.imageData, '图片缓存保存结果'), request, {
            cachePersisted: stored.cachePersisted,
        });
    }

    async function restoreArtifactBinding(job, artifactBinding, {
        expectedOperationRevision = null,
        requiredLogicalJobId = '',
        requiredRequestKey = '',
    } = {}) {
        if (!artifactBinding) return false;
        const ref = readArtifactRef(artifactBinding);
        if (!ref) return false;
        const requiredIdentity = String(requiredLogicalJobId || '').trim();
        if (requiredIdentity && !artifactRefMatchesIdentity(ref, {
            logicalJobId: requiredIdentity,
            requestKey: requiredRequestKey,
        })) return false;

        if (job.artifactRef?.artifactId === ref.artifactId && job.status === 'rendered' && job.imageData) {
            return true;
        }

        const cached = await getCachedArtifact(ref.artifactId);
        if (
            expectedOperationRevision !== null
            && getJobOperationRevision(job) !== expectedOperationRevision
        ) {
            return false;
        }
        job.artifactRef = ref;
        job.renderedRequestKey = ref.requestKey;
        job.renderedArtifactId = ref.artifactId;
        job.settingsSnapshot = null;

        if (!cached?.imageData) {
            job.status = 'idle';
            job.statusText = '';
            job.imageData = null;
            job.request = null;
            job.fromCache = false;
            job.error = null;
            job.artifactMissing = true;
            job.transientArtifact = false;
            job.transientRequestKey = '';
            renderJob(job);
            return true;
        }

        job.status = 'rendered';
        job.statusText = '';
        job.imageData = cached.imageData;
        job.request = cached.request || null;
        job.fromCache = true;
        job.error = null;
        job.artifactMissing = false;
        job.transientArtifact = false;
        job.transientRequestKey = '';
        job.keepExistingOutput = false;
        renderJob(job);
        return true;
    }

    function discardMismatchedArtifactState(job, requiredIdentity) {
        if (
            !job?.artifactRef
            || job.transientArtifact === true
            || artifactRefMatchesIdentity(job.artifactRef, requiredIdentity)
        ) {
            return false;
        }

        job.status = 'idle';
        job.statusText = '';
        job.imageData = null;
        job.request = null;
        job.settingsSnapshot = null;
        job.artifactRef = null;
        job.renderedRequestKey = '';
        job.renderedArtifactId = '';
        job.fromCache = false;
        job.error = null;
        job.lastGenerationError = null;
        job.artifactMissing = false;
        job.transientArtifact = false;
        job.transientRequestKey = '';
        job.keepExistingOutput = false;
        renderJob(job);
        return true;
    }

    function artifactRefMatchesIdentity(ref, {
        logicalJobId = '',
        requestKey = '',
    } = {}) {
        const expectedLogicalJobId = String(logicalJobId || '').trim();
        const expectedRequestKey = String(requestKey || '').trim();
        return Boolean(expectedLogicalJobId)
            && String(ref?.logicalJobId || '') === expectedLogicalJobId
            && String(ref?.requestKey || '') === expectedRequestKey;
    }

    function getJobOperationRevision(job) {
        const revision = Number(job?.operationRevision);
        return Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
    }

    async function persistArtifactBinding(artifactBinding, artifactRef) {
        if (!artifactBinding || !artifactRef) return;
        const written = writeArtifactRef(artifactBinding, artifactRef);
        if (!written) {
            console.warn('[MemoryTable][NovelAI] 图片已生成并缓存，但原消息分支已不存在；未写入其它分支。');
            return;
        }
        await onArtifactRefChanged?.(artifactBinding, written);
    }

    async function persistTaskArtifactBinding(artifactBinding, result) {
        if (result?.cachePersisted === false) return;
        await persistArtifactBinding(artifactBinding, result?.artifactRef);
    }

    function resolveBinding(rawBinding) {
        if (rawBinding === null) throw new ImageArtifactBindingExpiredError();
        if (!isArtifactBinding(rawBinding)) throw new TypeError('图片任务缺少有效的消息分支绑定');
        return requirePinnedImageArtifactBinding(Object.hasOwn(rawBinding, 'pinned')
            ? rawBinding
            : pinArtifactBinding(rawBinding.messageObj, rawBinding.slotKey));
    }

    function trackBinding(binding) {
        if (!trackArtifactBinding) return true;
        const tracked = trackArtifactBinding(binding);
        if (typeof tracked !== 'boolean') throw new TypeError('图片分支跟踪必须返回布尔结果');
        return tracked;
    }

    function releaseBinding(binding) {
        if (binding) releaseArtifactBinding?.(binding);
    }

    function getRenderStateForWrapper(wrapper, job) {
        if (!job || (!job.promptOverride && !job.userPromise)) return job;
        return {
            ...job,
            prompt: job.promptOverride ?? job.prompt,
            ...(job.userPromise ? { userGenerationPending: true } : {}),
        };
    }

    function runUserGeneration(job, run) {
        if (job.userPromise) return job.userPromise;
        let resolve;
        let reject;
        const pending = new Promise((yes, no) => { resolve = yes; reject = no; });
        const completion = pending.finally(() => {
            job.userPromise = null;
            scheduleImageJobPrune();
            renderJob(job);
        });
        // Reserve synchronously, before rendering or invoking the operation. A
        // forced click may wait on a prior task, but that wait must never
        // accumulate additional paid rerolls for the same job.
        job.userPromise = completion;
        try {
            renderJob(job);
            resolve(run());
        } catch (error) {
            reject(error);
        }
        return completion;
    }

    function renderJob(job) {
        requestRender?.(job);
    }

    return {
        editImagePrompt,
        getRenderStateForWrapper,
        restoreImageJobArtifact,
        startImageJob,
        triggerGeneration,
    };
}

function reportExpiredBinding(error, silent) {
    console.warn('[MemoryTable][NovelAI] 图片所属消息分支已失效，本次生成已停止:', error);
    if (!silent) showToast('warning', '图片所属的消息分支已经失效，已停止本次生成');
}

function createTaskResult(task, imageData, request, { cachePersisted = true } = {}) {
    return Object.freeze({
        logicalJobId: task.logicalJobId,
        prompt: task.prompt,
        requestKey: task.requestKey,
        artifactId: task.artifactId,
        artifactRef: task.artifactRef,
        cachePersisted: cachePersisted !== false,
        imageData,
        displayRequest: request ? createLoggableRequest(request) : null,
    });
}

function applyArtifactState(target, result, { fromCache = false } = {}) {
    const persisted = result.cachePersisted !== false;
    target.status = 'rendered';
    target.statusText = '';
    target.imageData = result.imageData;
    target.promptOverride = result.prompt === target.prompt ? null : result.prompt;
    target.request = result.displayRequest;
    target.settingsSnapshot = null;
    if (persisted) {
        target.artifactRef = result.artifactRef;
        target.renderedRequestKey = result.requestKey;
        target.renderedArtifactId = result.artifactId;
    }
    target.transientArtifact = !persisted;
    target.transientRequestKey = persisted ? '' : result.requestKey;
    target.fromCache = fromCache;
    target.error = null;
    target.lastGenerationError = null;
    target.artifactMissing = false;
    target.keepExistingOutput = false;
}

function retainReadyArtifactOnFailure(target, error) {
    if (target?.status !== 'rendered' || !target.imageData) return false;
    target.lastGenerationError = error;
    return true;
}

function captureArtifactState(job) {
    if (job?.status !== 'rendered' || !job.imageData) return null;
    return {
        status: job.status,
        statusText: job.statusText,
        imageData: job.imageData,
        promptOverride: job.promptOverride,
        request: job.request,
        settingsSnapshot: job.settingsSnapshot,
        artifactRef: job.artifactRef,
        renderedRequestKey: job.renderedRequestKey,
        renderedArtifactId: job.renderedArtifactId,
        fromCache: job.fromCache,
        error: job.error,
        artifactMissing: job.artifactMissing,
        transientArtifact: job.transientArtifact,
        transientRequestKey: job.transientRequestKey,
        keepExistingOutput: job.keepExistingOutput,
    };
}

function restoreArtifactState(job, state) {
    Object.assign(job, state);
}

function restoreOrSetIdle(job, previousState) {
    if (previousState) {
        restoreArtifactState(job, previousState);
        return;
    }
    job.status = 'idle';
    job.statusText = '';
    job.error = null;
    job.keepExistingOutput = false;
}

function isArtifactBinding(value) {
    return value?.messageObj !== null
        && typeof value?.messageObj === 'object'
        && typeof value.slotKey === 'string' && value.slotKey.length > 0 && value.slotKey === value.slotKey.trim();
}

function requireRegisteredJob(id) {
    const job = getImageJob(id);
    if (!job) throw new Error(`图片任务不存在：${id}`);
    return job;
}

function createLoggableRequest(request) {
    return {
        input: request.input,
        model: request.model,
        dimensions: request.dimensions,
        parameters: summarizeParameters(request.parameters),
    };
}

function summarizeParameters(parameters) {
    const copy = { ...parameters };
    if (Array.isArray(copy.reference_image_multiple)) copy.reference_image_multiple = copy.reference_image_multiple.map(value => `image:${value?.length || 0}`);
    if (Array.isArray(copy.reference_image_multiple_cached)) copy.reference_image_multiple_cached = copy.reference_image_multiple_cached.map(value => ({ cache_secret_key: value.cache_secret_key, data: `encoding:${value.data?.length || 0}` }));
    if (Array.isArray(copy.director_reference_images_cached)) copy.director_reference_images_cached = copy.director_reference_images_cached.map(value => ({ cache_secret_key: value.cache_secret_key, data: `image:${value.data?.length || 0}` }));
    return copy;
}

function requireFunction(value, name) {
    if (typeof value !== 'function') {
        throw new TypeError(`ImageGenerationController requires ${name} to be a function`);
    }
}
