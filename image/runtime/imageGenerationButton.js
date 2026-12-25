/** Keep a button gesture alive when the host detaches its message between down and up. */
import { showToast } from './imageDomUtils.js';

const documents = new WeakMap();
const MAX_GESTURE_DISTANCE = 8;

export function bindImageGenerationButton(button, onTriggerGeneration) {
    const doc = button.ownerDocument;
    const gestures = doc?.addEventListener ? getDocumentGestures(doc) : null;
    const activate = () => {
        if (button.disabled || button.isConnected === false) return;
        try {
            Promise.resolve(onTriggerGeneration?.(button, {
                force: button.dataset.memorytableRendered === 'true',
            })).catch(reportActivationError);
        } catch (error) {
            reportActivationError(error);
        }
    };
    gestures?.buttons.set(button, activate);
    button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        // Pointer-up already owns this physical gesture, even if it was cancelled.
        // Keyboard and accessibility activation still use the native click path.
        if (event.detail > 0 && gestures?.consumedClick(button, event)) return;
        activate();
    });
}

function getDocumentGestures(doc) {
    if (documents.has(doc)) return documents.get(doc);
    const buttons = new WeakMap();
    let active = null;
    let completed = null;

    const findButton = target => {
        const button = target?.closest?.('.memorytable-nai-button');
        return button && buttons.has(button) ? button : null;
    };
    const cancel = () => {
        if (active) active.cancelled = true;
    };
    const reset = () => { active = null; completed = null; };
    const complete = gesture => {
        completed = gesture;
        const timer = setTimeout(() => {
            if (completed === gesture) completed = null;
        }, 1000);
        timer?.unref?.();
    };
    doc.addEventListener('pointerdown', event => {
        completed = null;
        if (event.isPrimary === false) {
            cancel();
            return;
        }
        if (event.button !== 0) return;
        const button = findButton(event.target);
        active = button && !button.disabled ? {
            ...captureIdentity(button),
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            cancelled: false,
        } : null;
    }, true);
    doc.addEventListener('pointermove', event => {
        if (!active || active.pointerId !== event.pointerId) return;
        if (Math.hypot(event.clientX - active.x, event.clientY - active.y) > MAX_GESTURE_DISTANCE) cancel();
    }, true);
    doc.addEventListener('pointercancel', event => {
        if (active?.pointerId !== event.pointerId) return;
        complete({ ...active, cancelled: true });
        active = null;
    }, true);
    doc.addEventListener('pointerup', event => {
        if (!active || active.pointerId !== event.pointerId) return;
        complete(active);
        active = null;
        const hit = typeof doc.elementFromPoint === 'function'
            ? doc.elementFromPoint(event.clientX, event.clientY)
            : event.target;
        const button = findButton(hit);
        if (completed.cancelled || event.button !== 0
            || Math.hypot(event.clientX - completed.x, event.clientY - completed.y) > MAX_GESTURE_DISTANCE
            || !matchesIdentity(completed, button)) return;
        buttons.get(button)?.();
    }, true);
    doc.defaultView?.addEventListener('blur', reset);
    doc.addEventListener('visibilitychange', () => {
        if (doc.hidden) reset();
    });

    const state = {
        buttons,
        consumedClick: (_button, event) => Boolean(completed
            && (event.pointerId === undefined || event.pointerId === completed.pointerId)),
    };
    documents.set(doc, state);
    return state;
}

function captureIdentity(button) {
    return {
        button,
        jobId: button.dataset.memorytableImageId,
        inlineKey: button.closest('.memorytable-nai-wrapper')?.dataset.memorytableInlineKey,
        root: button.closest('.mes_text'),
    };
}

function matchesIdentity(identity, button) {
    if (!button || button.disabled || button.isConnected === false) return false;
    const current = captureIdentity(button);
    return current.root === identity.root
        && current.jobId === identity.jobId
        && current.inlineKey === identity.inlineKey
        && (button === identity.button || Boolean(identity.inlineKey && identity.jobId));
}

function reportActivationError(error) {
    console.error('[MemoryTable] 图片按钮操作失败:', error);
    showToast('error', `图片操作失败：${error?.message || String(error)}`);
}
