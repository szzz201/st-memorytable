/**
 * Persists image ArtifactRefs without ever saving the wrong active chat.
 *
 * A NovelAI task may finish after its source chat has been unloaded. SillyTavern's
 * normal save API only saves the currently active chat, so an off-chat completion
 * is recorded in the browser outbox and merged when that exact chat is opened
 * again. A written chat removes only the exact versions it contained.
 *
 * @module imageGen/imageArtifactPersistence
 */

import { isHostChatIdentityCurrent, captureHostChatIdentity } from '../../host/hostGenerationContract.js';
import { pinImageArtifactBindingForContext, isPersistenceDescriptor, createChatPersistenceKey, normalizeNonEmptyString, normalizeChatLocatorKind, createChatLocatorKeyFromParts, parseChatLocatorKey, PENDING_IMAGE_ARTIFACT_WRITE_VERSION } from '../model/imageArtifactBinding.js';
import { ImageArtifactBindingExpiredError, createImageArtifactRef, getImageArtifactRefForBinding, writeImageArtifactRefForBinding } from '../model/imageArtifactRef.js';
import { confirmSavedBranch, needsBranchConfirmation, resolveMessageBranch } from '../../message/model/messageSwipeState.js';

const MAX_DELETION_TOMBSTONES = 1000;

export function createImageArtifactPersistenceCoordinator({
    getContext,
    outbox,
    saveCurrentChat,
    onWarning = defaultWarning,
} = {}) {
    requireFunction(getContext, 'getContext');
    requireFunction(outbox.read, 'outbox.read');
    requireFunction(outbox.update, 'outbox.update');
    requireFunction(saveCurrentChat, 'saveCurrentChat');

    const trackedBindings = new Map();
    const bindingDescriptors = new WeakMap();
    const deletedBranchKeys = new Set();
    const deletedChatLocatorKeys = new Set();
    const deletedOwnerKeys = new Set();
    const pendingSaveCompletions = new Set();
    const branchConfirmations = new Map();

    function updatePending(updater) {
        return outbox.update(records => {
            validatePendingWrites(records);
            const next = updater(records);
            validatePendingWrites(next);
            return next;
        });
    }

    function retainPending(pending) {
        return updatePending(records => upsertPendingWrite(records, pending));
    }

    function removeCaptured(captured) {
        const versions = new Set(captured.map(item => JSON.stringify(item)));
        return updatePending(records => records.filter(item => !versions.has(JSON.stringify(item))));
    }

    /** The outbox record outlives the image task until a chat save contains the reference. */
    function saveReferences(options, captured) {
        const chat = getContext().chat;
        const completion = saveCurrentChat({
            ...options,
            verify: async saved => {
                const confirmed = captured.filter(record => {
                    const binding = resolvePendingBinding(saved, record);
                    const ref = binding && getImageArtifactRefForBinding(binding);
                    const matches = ref && ref.artifactId === record.artifactRef.artifactId
                        && ref.requestKey === record.artifactRef.requestKey
                        && ref.logicalJobId === record.artifactRef.logicalJobId;
                    if (matches) confirmSavedBranch(chat[record.messageIndex], record.branchId);
                    return matches;
                });
                const remaining = await removeCaptured(confirmed);
                // 同一位置的新图可能已经取代了本批的旧记录。
                if (confirmed.length !== captured.length) {
                    const versions = new Set(remaining.map(item => JSON.stringify(item)));
                    if (captured.some(item => versions.has(JSON.stringify(item)))) {
                        throw new Error('保存文件中缺少对应消息分支的图片引用');
                    }
                }
            },
        }).catch(error => onWarning('图片已缓存，未确认写入聊天的图片引用已保留。', error));
        pendingSaveCompletions.add(completion);
        void completion.finally(() => pendingSaveCompletions.delete(completion));
    }

    // A first manual drawing must be recoverable after leaving the chat.
    // The button itself may have created an id that is not in the file yet.
    function confirmManualBinding(binding) {
        const { messageObj, branchId, persistence } = binding;
        if (!needsBranchConfirmation(messageObj, branchId)) return;
        const key = createBranchPersistenceKey(persistence);
        const pending = branchConfirmations.get(key);
        if (pending) return pending;
        if (!isBindingTargetInCurrentChat(binding, getContext())) throw new ImageArtifactBindingExpiredError();
        const confirmed = saveCurrentChat({
            transactionKey: `image-branch:${branchId}`,
            verify: saved => {
                if (!resolvePendingBinding(saved, persistence)) throw new Error('聊天文件中没有对应的消息分支');
            },
        }).then(() => {
            if (isPersistenceTargetDeleted(bindingDescriptors.get(binding))) throw new ImageArtifactBindingExpiredError();
            confirmSavedBranch(messageObj, branchId);
        }).finally(() => branchConfirmations.delete(key));
        branchConfirmations.set(key, confirmed);
        return confirmed;
    }

    async function whenIdle() {
        while (pendingSaveCompletions.size) await Promise.all([...pendingSaveCompletions]);
    }

    function pinBinding(messageObj, slotKey) {
        const binding = pinImageArtifactBindingForContext(
            messageObj,
            slotKey,
            getContext(),
        );
        if (isPersistenceDescriptor(binding.persistence) && !trackBinding(binding)) {
            throw new ImageArtifactBindingExpiredError();
        }
        return binding;
    }

    function trackBinding(binding) {
        const descriptor = trackedBindings.get(binding)
            || bindingDescriptors.get(binding)
            || binding?.persistence;
        if (!isPersistenceDescriptor(descriptor)) return false;

        const context = getContext();
        if (isBindingTargetInCurrentChat(binding, context, descriptor)) {
            revivePersistenceTarget(descriptor);
        }
        if (isPersistenceTargetDeleted(descriptor)) return false;

        bindingDescriptors.set(binding, descriptor);
        trackedBindings.set(binding, descriptor);
        return true;
    }

    function releaseBinding(binding) {
        return trackedBindings.delete(binding);
    }

    async function onArtifactRefChanged(binding, artifactRef) {
        const descriptor = trackedBindings.get(binding) || bindingDescriptors.get(binding) || binding.persistence;
        if (!isPersistenceDescriptor(descriptor)) throw new TypeError('图片任务缺少当前版本的持久化身份');
        try {
            if (isPersistenceTargetDeleted(descriptor)) return createPersistenceResult('stale');
            const pending = createPendingWrite(descriptor, createImageArtifactRef(artifactRef));
            await retainPending(pending);
            const context = getContext();
            if (isPersistenceTargetDeleted(descriptor)) {
                await removeCaptured([pending]);
                return createPersistenceResult('stale');
            }
            if (descriptor.chatKey !== createChatPersistenceKey(context) || !isLoadedChatContext(context)) {
                return createPersistenceResult('pending', true);
            }
            const rebound = resolvePendingBinding(context, descriptor);
            if (!rebound || !writeImageArtifactRefForBinding(rebound, pending.artifactRef)) {
                rememberDeletedBranch(descriptor);
                await removeCaptured([pending]);
                return createPersistenceResult('stale');
            }
            saveReferences({
                transactionKey: createSaveTransactionKey(descriptor.slotKey, pending.artifactRef.artifactId),
            }, [pending]);
            return createPersistenceResult('current');
        } finally {
            releaseBinding(binding);
        }
    }

    async function flushCurrentChat({ allowEmptyChat = false } = {}) {
        const context = getContext();
        const chatKey = createChatPersistenceKey(context);
        if (!chatKey || !isLoadedChatContext(context, { allowEmptyChat })) {
            return Object.freeze({ matched: 0, applied: 0, stale: 0 });
        }
        const identity = captureHostChatIdentity(context);
        reconcileTrackedBindingsForCurrentChat(context, chatKey);
        const existing = await readPendingWrites();
        if (!isHostChatIdentityCurrent(identity, getContext())) return Object.freeze({ matched: 0, applied: 0, stale: 0 });
        const matching = existing.filter(item => item.chatKey === chatKey);
        const applied = [];
        const stale = [];
        for (const pending of matching) {
            const binding = !isPersistenceTargetDeleted(pending) && resolvePendingBinding(context, pending);
            if (binding && writeImageArtifactRefForBinding(binding, pending.artifactRef)) applied.push(pending);
            else stale.push(pending);
        }
        // Reserve the original chat's save before waiting on unrelated outbox cleanup.
        if (applied.length) {
            saveReferences({ transactionKey: 'image-artifact:pending:' + chatKey }, applied);
        }
        if (stale.length) await removeCaptured(stale);
        return Object.freeze({ matched: matching.length, applied: applied.length, stale: stale.length });
    }

    async function discardDeletedChat(chatId, { kind = '', ownerKey = '' } = {}) {
        const id = normalizeNonEmptyString(chatId);
        const owner = normalizeNonEmptyString(ownerKey);
        const type = normalizeChatLocatorKind(kind);
        if (!id || !type || !owner) return Object.freeze({ removed: 0, tombstoned: 0, ambiguous: true });
        const locator = createChatLocatorKeyFromParts({ kind: type, ownerKey: owner, chatId: id });
        rememberBoundedValue(deletedChatLocatorKeys, locator, MAX_DELETION_TOMBSTONES);
        for (const [binding, descriptor] of trackedBindings) {
            if (descriptor.chatLocatorKey !== locator) continue;
            rememberDeletedBranch(descriptor);
            trackedBindings.delete(binding);
        }
        let removed = 0;
        await updatePending(records => {
            const next = records.filter(record => record.chatLocatorKey !== locator);
            removed = records.length - next.length;
            return next;
        });
        return Object.freeze({ removed, tombstoned: 1, ambiguous: false });
    }

    async function discardDeletedOwner({ kind = '', ownerKey = '' } = {}) {
        const type = normalizeChatLocatorKind(kind);
        const owner = normalizeNonEmptyString(ownerKey);
        if (!type || !owner) return Object.freeze({ removed: 0, tombstoned: 0 });
        const ownerIdentity = createOwnerIdentity(type, owner);
        rememberBoundedValue(deletedOwnerKeys, ownerIdentity, MAX_DELETION_TOMBSTONES);
        const belongs = descriptor => {
            const locator = parseChatLocatorKey(descriptor.chatLocatorKey);
            return createOwnerIdentity(locator.kind, locator.ownerKey) === ownerIdentity;
        };
        const locators = new Set();
        for (const [binding, descriptor] of trackedBindings) {
            if (!belongs(descriptor)) continue;
            locators.add(descriptor.chatLocatorKey);
            rememberDeletedBranch(descriptor);
            trackedBindings.delete(binding);
        }
        let removed = 0;
        await updatePending(records => records.filter(record => {
            if (!belongs(record)) return true;
            removed++; locators.add(record.chatLocatorKey); return false;
        }));
        for (const locator of locators) rememberBoundedValue(deletedChatLocatorKeys, locator, MAX_DELETION_TOMBSTONES);
        return Object.freeze({ removed, tombstoned: locators.size });
    }

    async function renameChat({ avatarId = '', groupId = '', oldFileName = '', newFileName = '' } = {}) {
        const group = normalizeNonEmptyString(groupId);
        const kind = group ? 'group' : 'character';
        const ownerKey = group || normalizeNonEmptyString(avatarId);
        const oldId = normalizeNonEmptyString(oldFileName);
        const newId = normalizeNonEmptyString(newFileName);
        if (!ownerKey || !oldId || !newId || oldId === newId) return Object.freeze({ pending: 0, tracked: 0 });
        const oldLocator = createChatLocatorKeyFromParts({ kind, ownerKey, chatId: oldId });
        const newLocator = createChatLocatorKeyFromParts({ kind, ownerKey, chatId: newId });
        deletedChatLocatorKeys.delete(newLocator);
        deletedOwnerKeys.delete(createOwnerIdentity(kind, ownerKey));
        let tracked = 0;
        for (const [binding, descriptor] of trackedBindings) {
            const renamed = renamePersistenceDescriptor(descriptor, oldLocator, newLocator);
            if (renamed === descriptor) continue;
            bindingDescriptors.set(binding, renamed);
            trackedBindings.set(binding, renamed);
            tracked++;
        }
        let pending = 0;
        await updatePending(records => records.map(record => {
            const renamed = renamePersistenceDescriptor(record, oldLocator, newLocator);
            if (renamed !== record) pending++;
            return renamed;
        }));
        return Object.freeze({ pending, tracked });
    }

    async function readPendingWrites() {
        const records = await outbox.read();
        validatePendingWrites(records);
        return records;
    }

    function reconcileTrackedBindingsForCurrentChat(context, chatKey) {
        for (const [binding, descriptor] of trackedBindings) {
            if (descriptor.chatKey !== chatKey) continue;
            if (isPersistenceTargetDeleted(descriptor)) {
                trackedBindings.delete(binding);
                continue;
            }
            if (resolvePendingBinding(context, descriptor)) continue;
            rememberDeletedBranch(descriptor);
            trackedBindings.delete(binding);
        }
    }

    function revivePersistenceTarget(descriptor) {
        deletedBranchKeys.delete(createBranchPersistenceKey(descriptor));
        const locatorKey = getPersistenceLocatorKey(descriptor);
        deletedChatLocatorKeys.delete(locatorKey);
        const locator = parseChatLocatorKey(locatorKey);
        if (locator) {
            deletedOwnerKeys.delete(createOwnerIdentity(locator.kind, locator.ownerKey));
        }
    }

    function isPersistenceTargetDeleted(descriptor) {
        if (deletedBranchKeys.has(createBranchPersistenceKey(descriptor))) return true;
        const locatorKey = getPersistenceLocatorKey(descriptor);
        if (locatorKey && deletedChatLocatorKeys.has(locatorKey)) return true;
        const locator = parseChatLocatorKey(locatorKey);
        return Boolean(
            locator
            && deletedOwnerKeys.has(createOwnerIdentity(locator.kind, locator.ownerKey)),
        );
    }

    function rememberDeletedBranch(descriptor) {
        rememberBoundedValue(
            deletedBranchKeys,
            createBranchPersistenceKey(descriptor),
            MAX_DELETION_TOMBSTONES,
        );
    }

    return Object.freeze({
        pinBinding,
        confirmManualBinding,
        trackBinding,
        releaseBinding,
        onArtifactRefChanged,
        flushCurrentChat,
        discardDeletedChat,
        discardDeletedOwner,
        renameChat,
        whenIdle,
    });
}

function createPendingWrite(descriptor, artifactRef) {
    return Object.freeze({
        ...descriptor,
        artifactRef: { ...artifactRef },
    });
}

function isBindingInCurrentChat(binding, context, descriptor = binding?.persistence) {
    if (!isPersistenceDescriptor(descriptor)) return false;
    if (descriptor.chatKey !== createChatPersistenceKey(context)) return false;
    return context?.chat?.[descriptor.messageIndex] === binding.messageObj;
}

function isBindingTargetInCurrentChat(binding, context, descriptor = binding?.persistence) {
    if (!isBindingInCurrentChat(binding, context, descriptor)) return false;
    return Boolean(resolveMessageBranch(binding.messageObj, {
        branchId: descriptor.branchId,
        preferredSwipeId: descriptor.swipeId,
    }));
}

function resolvePendingBinding(context, pending) {
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const matches = [];
    for (let index = 0; index < chat.length; index++) {
        const messageObj = chat[index];
        const branch = resolveMessageBranch(messageObj, {
            branchId: pending.branchId,
            preferredSwipeId: index === pending.messageIndex ? pending.swipeId : null,
        });
        if (branch) matches.push({ messageObj, branch });
    }
    if (matches.length !== 1) return null;
    const [{ messageObj, branch }] = matches;
    return Object.freeze({
        messageObj,
        swipeId: branch.swipeId,
        branchId: pending.branchId,
        slotKey: pending.slotKey,
        pinned: true,
    });
}

function upsertPendingWrite(existing, pending) {
    const identity = pendingWriteIdentity(pending);
    const next = existing.filter(item => pendingWriteIdentity(item) !== identity);
    next.push(pending);
    return next;
}

function renamePersistenceDescriptor(descriptor, oldLocatorKey, newLocatorKey) {
    if (!isPersistenceDescriptor(descriptor)) return descriptor;
    if (getPersistenceLocatorKey(descriptor) !== oldLocatorKey) return descriptor;
    return {
        ...descriptor,
        version: PENDING_IMAGE_ARTIFACT_WRITE_VERSION,
        chatLocatorKey: newLocatorKey,
    };
}

function pendingWriteIdentity(item) {
    return [
        item.chatKey,
        item.branchId,
        item.slotKey,
    ].join('|');
}

function validatePendingWrites(value) {
    if (!Array.isArray(value)) throw new TypeError('图片待写记录必须是数组');
    for (const record of value) {
        if (!isPersistenceDescriptor(record)) throw new TypeError('图片待写记录不符合当前身份契约');
        createImageArtifactRef(record.artifactRef);
    }
}

function getPersistenceLocatorKey(descriptor) {
    return descriptor.chatLocatorKey;
}

function createBranchPersistenceKey(descriptor) {
    const chatKey = normalizeNonEmptyString(descriptor?.chatKey);
    const branchId = normalizeNonEmptyString(descriptor?.branchId);
    return chatKey && branchId ? JSON.stringify([chatKey, branchId]) : '';
}

function createOwnerIdentity(kind, ownerKey) {
    const normalizedKind = normalizeChatLocatorKind(kind);
    const normalizedOwnerKey = normalizeNonEmptyString(ownerKey);
    return normalizedKind && normalizedOwnerKey
        ? JSON.stringify([normalizedKind, normalizedOwnerKey])
        : '';
}

function isLoadedChatContext(context, { allowEmptyChat = false } = {}) {
    return Array.isArray(context?.chat)
        && (allowEmptyChat || context.chat.length > 0);
}

function createPersistenceResult(mode, queued = false) {
    return Object.freeze({ mode, queued: queued === true });
}

function rememberBoundedValue(target, value, maxSize) {
    const normalized = normalizeNonEmptyString(value);
    if (!normalized) return;
    target.delete(normalized);
    target.add(normalized);
    while (target.size > maxSize) {
        target.delete(target.values().next().value);
    }
}

function createSaveTransactionKey(slotKey, artifactId) {
    return `image-artifact:${String(slotKey)}:${String(artifactId)}`;
}

function requireFunction(value, name) {
    if (typeof value !== 'function') {
        throw new TypeError(`ImageArtifactPersistence requires ${name}`);
    }
}

function defaultWarning(message, error) {
    console.warn(`[MemoryTable][NovelAI] ${message}`, error || '');
}
