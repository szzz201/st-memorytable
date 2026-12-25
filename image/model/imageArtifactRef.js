/**
 * NovelAI 生成产物在消息 / active swipe 上的固定引用。
 *
 * artifact ref 只指向已经成功写入持久缓存的产物。替换当前 slot 的引用
 * 不删除旧 artifact。active swipe 的 authority 同步镜像到 message.extra，
 * 以适配 SillyTavern 在流式帧和 syncMesToSwipe 中的 extra 覆盖规则。
 *
 * @module imageGen/imageArtifactRef
 */

import {
    ensureActiveMessageBranchId,
    ensureExtra,
    getActiveSwipeInfo,
    resolveMessageBranch,
} from '../../message/model/messageSwipeState.js';

export const IMAGE_ARTIFACT_REFS_KEY = 'memorytable_image_artifact_refs';
const IMAGE_ARTIFACT_REFS_VERSION = 1;

export class ImageArtifactBindingExpiredError extends Error {
    constructor() {
        super('图片所属的消息分支已经失效');
        this.name = 'ImageArtifactBindingExpiredError';
    }
}

/**
 * 在任务启动时固定 artifact 所属的 message/swipe。
 * 后续即使用户切换 swipe，也只会写回任务创建时的分支。
 */
export function createImageArtifactBinding(messageObj, slotKey) {
    if (!messageObj || typeof messageObj !== 'object') {
        throw new TypeError('ImageArtifactBinding requires a message object');
    }
    const key = normalizeSlotKey(slotKey);
    const activeSwipeInfo = getActiveSwipeInfo(messageObj);
    const swipeId = activeSwipeInfo ? messageObj.swipe_id : null;
    return Object.freeze({
        messageObj,
        swipeId,
        branchId: ensureActiveMessageBranchId(messageObj),
        slotKey: key,
        pinned: true,
    });
}

export function createImageArtifactRef({
    logicalJobId,
    requestKey,
    artifactId,
} = {}) {
    const ref = {
        logicalJobId: requireNonEmptyString(logicalJobId, 'logicalJobId'),
        requestKey: requireNonEmptyString(requestKey, 'requestKey'),
        artifactId: requireNonEmptyString(artifactId, 'artifactId'),
    };
    return Object.freeze(ref);
}

export function getImageArtifactRef(messageObj, slotKey) {
    return getImageArtifactRefForBinding(createImageArtifactBinding(messageObj, slotKey));
}

export function getImageArtifactRefForBinding(binding) {
    const normalized = requirePinnedImageArtifactBinding(binding);
    const key = normalized.slotKey;
    const extra = getBoundArtifactAuthorityExtra(normalized, false);
    const state = readArtifactState(extra);
    return state && Object.hasOwn(state.slots, key) ? createImageArtifactRef(state.slots[key]) : null;
}

export function writeImageArtifactRef(messageObj, slotKey, artifactRef) {
    return writeImageArtifactRefForBinding(
        createImageArtifactBinding(messageObj, slotKey),
        artifactRef,
    );
}

export function writeImageArtifactRefForBinding(binding, artifactRef) {
    const normalized = requirePinnedImageArtifactBinding(binding);
    const key = normalized.slotKey;
    const ref = createImageArtifactRef(artifactRef);
    const extras = getBoundArtifactExtras(normalized, true);
    const extra = extras[0];
    // The source swipe may have been deleted or reordered while the paid image
    // task was running. The artifact remains cached, but its stale binding must
    // not attach to a different branch or turn a successful generation into an
    // application error.
    if (!extra) return null;

    const current = readArtifactState(extra);
    const slots = Object.assign(Object.create(null), current?.slots);
    slots[key] = { ...ref };
    const nextState = {
        version: IMAGE_ARTIFACT_REFS_VERSION,
        slots,
    };
    for (const targetExtra of extras) {
        targetExtra[IMAGE_ARTIFACT_REFS_KEY] = cloneArtifactState(nextState);
    }
    return ref;
}

export function clearImageArtifactRefs(messageObj) {
    if (!messageObj || typeof messageObj !== 'object') return false;
    // A pending swipe has only a live extra; the host creates its record later.
    let changed = false;
    for (const extra of [messageObj.extra, getActiveSwipeInfo(messageObj)?.extra]) {
        if (!extra || !Object.hasOwn(extra, IMAGE_ARTIFACT_REFS_KEY)) continue;
        delete extra[IMAGE_ARTIFACT_REFS_KEY];
        changed = true;
    }
    return changed;
}

function getBoundArtifactAuthorityExtra(binding, create) {
    const target = resolveBoundArtifactTarget(binding);
    return create ? ensureExtra(target) : target?.extra;
}

function getBoundArtifactExtras(binding, create) {
    const branch = resolveBoundArtifactBranch(binding);
    if (!branch) return [];
    const authorityExtra = create ? ensureExtra(branch.target) : branch.target.extra;
    const liveExtra = branch.active && branch.swipeId !== null
        ? (create ? ensureExtra(binding.messageObj) : binding.messageObj?.extra)
        : null;
    return [...new Set([authorityExtra, liveExtra].filter(Boolean))];
}

function resolveBoundArtifactTarget(binding) {
    return resolveBoundArtifactBranch(binding)?.target || null;
}

function resolveBoundArtifactBranch(binding) {
    return resolveMessageBranch(binding.messageObj, {
        branchId: binding.branchId,
    });
}

export function requirePinnedImageArtifactBinding(binding) {
    if (!binding || binding.pinned !== true || !binding.messageObj || typeof binding.messageObj !== 'object') {
        throw new TypeError('ImageArtifactRef requires a pinned artifact binding');
    }
    if (binding.swipeId !== null && (!Number.isSafeInteger(binding.swipeId) || binding.swipeId < 0)) {
        throw new TypeError('ImageArtifactRef binding swipeId must be a non-negative integer or null');
    }
    requireNonEmptyString(binding.branchId, 'branchId');
    normalizeSlotKey(binding.slotKey);
    return binding;
}

function cloneArtifactState(state) {
    const slots = Object.create(null);
    for (const [slotKey, ref] of Object.entries(state.slots)) {
        slots[slotKey] = { ...ref };
    }
    return {
        version: IMAGE_ARTIFACT_REFS_VERSION,
        slots,
    };
}

function readArtifactState(extra) {
    if (!extra || !Object.hasOwn(extra, IMAGE_ARTIFACT_REFS_KEY)) return null;
    const value = extra[IMAGE_ARTIFACT_REFS_KEY];
    if (value?.version !== IMAGE_ARTIFACT_REFS_VERSION || !value.slots || typeof value.slots !== 'object'
        || ![null, Object.prototype].includes(Object.getPrototypeOf(value.slots))) {
        throw new TypeError('MemoryTable 图片引用必须使用当前版本和有效的 slots 对象');
    }
    return value;
}

function normalizeSlotKey(slotKey) {
    return requireNonEmptyString(slotKey, 'slotKey');
}

function requireNonEmptyString(value, field) {
    if (typeof value !== 'string' || !value || value !== value.trim()) {
        throw new TypeError(`ImageArtifactRef requires ${field} to be a non-empty string without surrounding whitespace`);
    }
    return value;
}
