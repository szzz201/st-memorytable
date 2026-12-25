/**
 * Image wrapper retention leases.
 *
 * SillyTavern owns `.mes_text` and may replace it on every streaming frame.
 * A wrapper removed by that host render is still alive while the detached
 * wrapper store owns a lease. The renderer uses this neutral registry instead
 * of importing the store, which keeps the DOM lifecycle dependency acyclic.
 *
 * @module imageGen/imageWrapperRetention
 */

const retentionCounts = new WeakMap();

export function retainImageWrapper(wrapper) {
    if (!isObjectLike(wrapper)) return false;
    retentionCounts.set(wrapper, (retentionCounts.get(wrapper) || 0) + 1);
    return true;
}

export function releaseImageWrapperRetention(wrapper) {
    if (!isObjectLike(wrapper)) return false;
    const current = retentionCounts.get(wrapper) || 0;
    if (current <= 0) return false;
    if (current === 1) {
        retentionCounts.delete(wrapper);
    } else {
        retentionCounts.set(wrapper, current - 1);
    }
    return true;
}

export function isImageWrapperRetained(wrapper) {
    return isObjectLike(wrapper) && (retentionCounts.get(wrapper) || 0) > 0;
}

export function isImageWrapperActive(wrapper) {
    return Boolean(
        isObjectLike(wrapper)
        && (wrapper.isConnected === true || isImageWrapperRetained(wrapper)),
    );
}

function isObjectLike(value) {
    return value !== null && (typeof value === 'object' || typeof value === 'function');
}
