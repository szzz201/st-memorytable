/**
 * NovelAI 图片 wrapper 渲染模块。
 *
 * 按 job 寻找活动 wrapper，把选定状态投影为按钮、图片或错误。
 * 调用者提供状态选择和动作回调，渲染层不决定生成或缓存读取。
 *
 * @module imageGen/imageWrapperRenderer
 */

import { getImageJob, scheduleImageJobPrune } from './imageJobStore.js';
import { setGeneratedImageClickAction, suppressGeneratedImageClick } from './generatedImageClickGuard.js';
import { showImageViewer } from './imageViewer.js';
import { acquireImageObjectUrl, releaseImageObjectUrlOwner } from './imageObjectUrlRegistry.js';
import { withMemoryTableOwnedDomMutation } from '../../projection/domMutationOwnership.js';
import { withChatReadingPosition } from '../../projection/chatReadingPosition.js';
import { isImageWrapperActive } from './imageWrapperRetention.js';
import { bindImageGenerationButton } from './imageGenerationButton.js';
import { formatImageJobError, showToast } from './imageDomUtils.js';

const SPINNER_ANIMATION_MS = 800;
const LONG_PRESS_MS = 500;

const loadingButtonAnimations = new WeakMap();
const renderedWrapperStates = new WeakMap();
const VIEW_STATE_FIELDS = ['status', 'statusText', 'userGenerationPending', 'keepExistingOutput', 'imageData', 'fromCache', 'request', 'error'];
const renderedOutputImages = new WeakMap();
const imageInteractionDisposers = new WeakMap();
const wrappersByJobId = new Map();
const pendingDisconnectedWrapperDisposals = new WeakSet();

export function createJobWrapper(doc, job, { onTriggerGeneration } = {}) {
    const wrapper = doc.createElement('span');
    wrapper.className = 'memorytable-nai-wrapper';
    trackJobWrapper(wrapper, job.id);

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'menu_button interactable memorytable-nai-button';
    button.dataset.memorytableImageId = job.id;
    button.title = 'MemoryTable NovelAI 生成图片';
    setButtonText(button, '生成图片');
    bindImageGenerationButton(button, onTriggerGeneration);

    const output = doc.createElement('span');
    output.className = 'memorytable-nai-output';
    output.dataset.memorytableImageId = job.id;

    wrapper.appendChild(button);
    wrapper.appendChild(output);
    return wrapper;
}

export function createImagePromptErrorWrapper(doc, { id, error } = {}) {
    const wrapper = doc.createElement('span');
    wrapper.className = 'memorytable-nai-wrapper';
    wrapper.dataset.memorytableImageId = String(id || '');
    wrapper.dataset.memorytableImageState = 'error';

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'menu_button interactable memorytable-nai-button';
    button.disabled = true;
    button.dataset.memorytableImageId = String(id || '');
    setButtonText(button, '生成失败');
    setButtonTitle(button, '图片提示词宏展开失败');

    const output = doc.createElement('span');
    output.className = 'memorytable-nai-output';
    output.dataset.memorytableImageId = String(id || '');
    renderError(output, error);

    wrapper.appendChild(button);
    wrapper.appendChild(output);
    return wrapper;
}

export function renderJobWrappers(jobOrId, { getRenderState, onEditPrompt } = {}) {
    const job = typeof jobOrId === 'string' ? getImageJob(jobOrId) : jobOrId;
    if (!job?.id) return;

    for (const wrapper of getLiveJobWrappers(job.id)) {
        renderJobIntoWrapper(wrapper, job, { getRenderState, onEditPrompt });
    }
}

export function collectTrackedImageJobIds() {
    const ids = new Set();
    for (const jobId of [...wrappersByJobId.keys()]) {
        if (getLiveJobWrappers(jobId).length > 0) {
            ids.add(jobId);
        }
    }
    return ids;
}

export function renderJobIntoWrapper(wrapper, job, { getRenderState, onEditPrompt } = {}) {
    const renderState = typeof getRenderState === 'function' ? getRenderState(wrapper, job) : job;
    const previous = renderedWrapperStates.get(wrapper);
    // Projection can revisit a stable image on every text frame. Only a view
    // state change owns DOM writes and a reading-position transaction.
    if (previous && previous.id === job.id && previous.onEditPrompt === onEditPrompt
        && VIEW_STATE_FIELDS.every(field => previous[field] === renderState[field])) return;
    const next = { id: job.id, onEditPrompt };
    for (const field of VIEW_STATE_FIELDS) next[field] = renderState[field];
    const root = wrapper?.closest?.('.mes_text') || null;
    withMemoryTableOwnedDomMutation(root, () => withChatReadingPosition(wrapper, () => {
        renderJobIntoWrapperNow(wrapper, job, renderState, onEditPrompt);
        renderedWrapperStates.set(wrapper, next);
    }));
}

function renderJobIntoWrapperNow(wrapper, job, renderState, onEditPrompt) {
    if (!wrapper || !job) return;
    trackJobWrapper(wrapper, job.id);

    const button = wrapper.querySelector('.memorytable-nai-button');
    const output = wrapper.querySelector('.memorytable-nai-output');
    if (!button || !output) return;

    wrapper.dataset.memorytableImageId = job.id;
    wrapper.dataset.memorytableImageState = renderState.status || 'idle';
    button.dataset.memorytableImageId = job.id;
    output.dataset.memorytableImageId = job.id;

    if (renderState.status === 'rendered' && renderState.imageData) {
        button.dataset.memorytableRendered = 'true';
        if (renderState.userGenerationPending) {
            renderLoadingButton(button, '正在处理图片…');
        } else {
            clearButtonLoading(button);
            setButtonText(button, '重新生成');
            setButtonTitle(button, '重新生成这张图片');
        }
        renderImageOutput(output, renderState.imageData, {
            fromCache: renderState.fromCache,
            request: renderState.request,
            onEditPrompt: () => onEditPrompt?.(wrapper),
        });
        return;
    }

    delete button.dataset.memorytableRendered;

    if (renderState.userGenerationPending || renderState.status === 'queued' || renderState.status === 'building' || renderState.status === 'generating') {
        renderLoadingButton(button, renderState.statusText || '正在生成图片…');
        if (!renderState.keepExistingOutput) {
            clearImageOutput(output);
        }
        return;
    }

    clearButtonLoading(button);
    setButtonText(button, renderState.status === 'error' ? '重新生成' : '生成图片');
    setButtonTitle(button, renderState.status === 'error' ? '重新生成这张图片' : '生成图片');

    if (renderState.status === 'error') {
        renderError(output, renderState.error);
    } else {
        clearImageOutput(output);
    }
}

function trackJobWrapper(wrapper, jobId) {
    const normalizedJobId = String(jobId ?? '').trim();
    if (!wrapper || !normalizedJobId) return;

    const previousJobId = wrapper.dataset?.memorytableImageId;
    if (previousJobId && previousJobId !== normalizedJobId) {
        wrappersByJobId.get(previousJobId)?.delete(wrapper);
    }

    wrapper.dataset.memorytableImageId = normalizedJobId;

    let wrappers = wrappersByJobId.get(normalizedJobId);
    if (!wrappers) {
        wrappers = new Set();
        wrappersByJobId.set(normalizedJobId, wrappers);
    }
    wrappers.add(wrapper);
}

function getLiveJobWrappers(jobId) {
    const wrappers = wrappersByJobId.get(jobId);
    if (!wrappers) return [];

    const live = [];
    for (const wrapper of [...wrappers]) {
        if (isImageWrapperActive(wrapper) && wrapper.dataset?.memorytableImageId === jobId) {
            live.push(wrapper);
        } else {
            // MutationObserver retention is delivered at the microtask
            // checkpoint. Keep a just-detached wrapper renderable for that one
            // checkpoint so a job completing in the same turn updates the node
            // that will be reinserted, rather than losing its final state.
            scheduleDisconnectedWrapperDisposal(wrapper);
            live.push(wrapper);
        }
    }

    if (wrappers.size === 0) {
        wrappersByJobId.delete(jobId);
    }

    return live;
}

function renderLoadingButton(button, title) {
    button.disabled = true;
    if (!loadingButtonAnimations.has(button)) {
        const spinner = button.ownerDocument.createElement('span');
        spinner.className = 'memorytable-nai-spinner';
        spinner.setAttribute('aria-hidden', 'true');
        button.appendChild(spinner);
        // A script-owned animation keeps its document timeline while the host
        // detaches and reattaches this exact node. Rendering never resets it.
        const animation = spinner.animate([
            { transform: 'translate(-50%, -50%) rotate(0deg)' },
            { transform: 'translate(-50%, -50%) rotate(360deg)' },
        ], { duration: SPINNER_ANIMATION_MS, iterations: Infinity, easing: 'linear' });
        loadingButtonAnimations.set(button, { spinner, animation });
    }
    button.dataset.loading = 'true';
    setButtonText(button, '加载中...');
    setButtonTitle(button, title);
}

function clearButtonLoading(button) {
    const loading = loadingButtonAnimations.get(button);
    if (loading) {
        loading.animation.cancel();
        loading.spinner.remove();
        loadingButtonAnimations.delete(button);
    }
    button.disabled = false;
    if (button.dataset.loading) delete button.dataset.loading;
}

function setButtonText(button, text) {
    if (!button) return;
    const normalized = String(text ?? '');
    if (button.dataset?.memorytableLabel !== normalized) {
        button.dataset.memorytableLabel = normalized;
    }
    if (button.getAttribute?.('aria-label') !== normalized) {
        button.setAttribute?.('aria-label', normalized);
    }
    // SillyTavern copies and highlight.js reparses <code>.textContent. Keep all
    // interactive labels out of that semantic surface. CSS paints the label from
    // data-memorytable-label and aria-label preserves its accessible name.
    if (button.textContent) button.textContent = '';
}

function setButtonTitle(button, title) {
    if (button.title !== title) button.title = title;
}

function renderImageOutput(output, imageData, { fromCache = false, request, onEditPrompt } = {}) {
    if (!output) return;

    const currentImage = output.querySelector('img[data-memorytable-generated-image="true"]');
    if (currentImage && renderedOutputImages.get(output) === imageData) {
        const currentContainer = output.querySelector('.memorytable-nai-image-container');
        if (currentContainer) {
            if (fromCache) currentContainer.dataset.fromCache = 'true';
            else delete currentContainer.dataset.fromCache;
        }
        return;
    }

    const imageUrl = acquireImageObjectUrl(imageData, output);
    // Replace the DOM only after the new Blob has a usable owned URL.
    disposeImageInteraction(output);
    renderedOutputImages.delete(output);
    output.replaceChildren();
    setImageSlotDimensions(output, request?.dimensions);
    const doc = output.ownerDocument;
    const container = doc.createElement('span');
    container.className = 'memorytable-nai-image-container';
    if (fromCache) container.dataset.fromCache = 'true';

    const inner = doc.createElement('span');
    inner.className = 'memorytable-nai-image-inner';

    const image = doc.createElement('img');
    const dimensions = request?.dimensions;
    if (validImageDimensions(dimensions)) {
        image.width = dimensions.width;
        image.height = dimensions.height;
    }
    // The image is contained by the reserved slot, so decoding cannot change
    // layout before this controlled update (including unexpected API sizes).
    image.addEventListener('load', () => {
        if (renderedOutputImages.get(output) !== imageData || !output.contains(image)) return;
        if (dimensions && dimensions.width === image.naturalWidth && dimensions.height === image.naturalHeight) return;
        withChatReadingPosition(output, () => setImageSlotDimensions(output, {
            width: image.naturalWidth, height: image.naturalHeight,
        }));
    }, { once: true });
    image.addEventListener('error', () => {
        if (renderedOutputImages.get(output) !== imageData || !output.contains(image)) return;
        withMemoryTableOwnedDomMutation(output.closest('.mes_text'), () => withChatReadingPosition(output, () => {
            renderError(output, new Error('图片无法解码'));
        }));
    }, { once: true });
    image.src = imageUrl;
    image.alt = 'MemoryTable NovelAI Generated Image';
    // The Blob is already local and belongs to the message currently being
    // watched. Lazy loading can defer the first visible paint after generation,
    // so inline chat images decode asynchronously but are requested eagerly.
    image.loading = 'eager';
    image.decoding = 'async';
    image.draggable = false;
    image.title = '点击放大，长按编辑提示词';
    image.dataset.memorytableGeneratedImage = 'true';
    image.addEventListener('click', suppressGeneratedImageClick, { capture: true });
    image.addEventListener('auxclick', suppressGeneratedImageClick, { capture: true });
    image.addEventListener('dblclick', suppressGeneratedImageClick, { capture: true });
    setGeneratedImageClickAction(image, () => showImageViewer(imageData, { onEditPrompt: () => openPromptEditor(onEditPrompt) }));
    imageInteractionDisposers.set(output, setupImagePromptLongPress(image, onEditPrompt));
    inner.appendChild(image);

    container.appendChild(inner);
    output.appendChild(container);
    renderedOutputImages.set(output, imageData);
}

function setupImagePromptLongPress(image, onEditPrompt) {
    const doc = image.ownerDocument;
    const lifetime = new AbortController();
    let gesture = null;
    const cancel = () => {
        if (!gesture) return;
        clearTimeout(gesture.timer);
        gesture.controller.abort();
        gesture = null;
    };
    const start = event => {
        if (event.button !== 0 || event.isPrimary === false || !image.isConnected) return;
        cancel();
        const wrapper = image.closest('.memorytable-nai-wrapper');
        const root = wrapper.closest('.mes_text');
        const jobId = wrapper.dataset.memorytableImageId;
        const { pointerId, clientX, clientY } = event;
        const controller = new AbortController();
        const options = { capture: true, signal: controller.signal };
        doc.addEventListener('pointermove', move => {
            if (move.pointerId === pointerId && Math.hypot(move.clientX - clientX, move.clientY - clientY) > 8) cancel();
        }, options);
        const finish = up => { if (up.pointerId === pointerId) cancel(); };
        doc.addEventListener('pointerup', finish, options);
        doc.addEventListener('pointercancel', finish, options);
        doc.addEventListener('pointerdown', cancel, options);
        doc.addEventListener('scroll', cancel, { ...options, passive: true });
        doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, options);
        doc.defaultView.addEventListener('blur', cancel, options);
        gesture = { controller, timer: setTimeout(() => {
            cancel();
            if (!image.isConnected || image.closest('.mes_text') !== root || wrapper.dataset.memorytableImageId !== jobId) return;
            swallowReleaseClick(doc.defaultView);
            openPromptEditor(onEditPrompt);
        }, LONG_PRESS_MS) };
    };
    image.addEventListener('pointerdown', start, { signal: lifetime.signal });
    image.addEventListener('contextmenu', event => {
        event.preventDefault();
        event.stopPropagation();
    }, { signal: lifetime.signal });
    return () => { cancel(); lifetime.abort(); };
}

/** 长按已经打开编辑框，松手时的单击不再放大图片，也不会误点到编辑框里的按钮。 */
function swallowReleaseClick(view) {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    view.addEventListener('click', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        controller.abort();
    }, options);
    view.addEventListener('pointerdown', () => controller.abort(), options);
}

function openPromptEditor(onEditPrompt) {
    Promise.resolve().then(onEditPrompt).catch(error => {
        console.error('[MemoryTable] 图片编辑失败:', error);
        showToast('error', `图片编辑失败：${error.message}`);
    });
}

function disposeImageInteraction(output) {
    imageInteractionDisposers.get(output)?.();
    imageInteractionDisposers.delete(output);
}

function renderError(output, error) {
    if (!output) return;
    const message = formatImageJobError(error);
    const current = output.querySelector?.('.memorytable-nai-error');
    if (
        current
        && current.dataset?.memorytableLabel === message
        && output.childNodes?.length === 1
    ) {
        return;
    }

    clearImageOutput(output);
    const doc = output.ownerDocument || globalThis.document;
    if (!doc?.createElement) return;
    const element = doc.createElement('span');
    element.className = 'memorytable-nai-error';
    element.dataset.memorytableLabel = message;
    element.setAttribute?.('role', 'alert');
    element.setAttribute?.('aria-label', message);
    // Visible text is supplied by ::before so code copy/highlight never absorbs
    // runtime UI or error strings into the user's presentation block.
    element.textContent = '';
    output.appendChild(element);
}

function scheduleDisconnectedWrapperDisposal(wrapper) {
    if (!wrapper || pendingDisconnectedWrapperDisposals.has(wrapper)) return;
    pendingDisconnectedWrapperDisposals.add(wrapper);
    const disposeIfStillInactive = () => {
        pendingDisconnectedWrapperDisposals.delete(wrapper);
        if (!isImageWrapperActive(wrapper)) disposeImageWrapper(wrapper);
    };
    queueMicrotask(disposeIfStillInactive);
}

export function disposeImageWrapper(wrapper) {
    pendingDisconnectedWrapperDisposals.delete(wrapper);
    const jobId = String(wrapper?.dataset?.memorytableImageId || '').trim();
    if (jobId) {
        const wrappers = wrappersByJobId.get(jobId);
        wrappers?.delete(wrapper);
        if (wrappers?.size === 0) wrappersByJobId.delete(jobId);
    }
    releaseImageWrapperResources(wrapper);
    scheduleImageJobPrune();
}

function releaseImageWrapperResources(wrapper) {
    if (!wrapper?.querySelectorAll) return;
    renderedWrapperStates.delete(wrapper);
    for (const button of wrapper.querySelectorAll('.memorytable-nai-button')) clearButtonLoading(button);
    const outputs = wrapper.matches?.('.memorytable-nai-output')
        ? [wrapper]
        : [...wrapper.querySelectorAll('.memorytable-nai-output')];
    for (const output of outputs) clearImageOutput(output);
}

function clearImageOutput(output) {
    if (!output) return;
    disposeImageInteraction(output);
    releaseImageObjectUrlOwner(output);
    renderedOutputImages.delete(output);
    if (output.childNodes.length > 0) output.replaceChildren();
    delete output.dataset.memorytableImageSized;
    output.style.removeProperty('aspect-ratio');
    const wrapper = output.closest?.('.memorytable-nai-wrapper');
    if (wrapper) {
        delete wrapper.dataset.memorytableImageSized;
        wrapper.style.removeProperty('--memorytable-image-width');
    }
}

function validImageDimensions(dimensions) {
    return Number.isFinite(dimensions?.width) && dimensions.width > 0
        && Number.isFinite(dimensions?.height) && dimensions.height > 0;
}

function setImageSlotDimensions(output, dimensions) {
    if (!validImageDimensions(dimensions)) return;
    const wrapper = output.closest?.('.memorytable-nai-wrapper');
    if (!wrapper) return;
    const width = `${Math.min(dimensions.width, 720)}px`;
    const ratio = `${dimensions.width} / ${dimensions.height}`;
    if (wrapper.style.getPropertyValue('--memorytable-image-width') !== width) {
        wrapper.style.setProperty('--memorytable-image-width', width);
    }
    if (output.style.aspectRatio !== ratio) output.style.aspectRatio = ratio;
    wrapper.dataset.memorytableImageSized = 'true';
    output.dataset.memorytableImageSized = 'true';
}
