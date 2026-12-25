/**
 * 图片任务的唯一运行状态：消息/分支/slot 隔离可变状态，
 * 正在执行或尚未保存的结果保留；空闲的已保存图片按字节预算淘汰。
 *
 * @module imageGen/imageJobStore
 */

import {
    createLogicalImageJobId,
    normalizeImagePromptInput,
} from '../model/imagePromptIdentity.js';
import { stableId } from '../../utils/stableId.js';
import { assertResolvedImagePromptText } from '../model/imagePromptValidation.js';
import { ensureActiveMessageBranchId } from '../../message/model/messageSwipeState.js';
import { hasImageObjectUrlOwners, setImageObjectUrlReleaseHandler } from './imageObjectUrlRegistry.js';

export { createLogicalImageJobId };

const MAX_IMAGE_JOBS = 500;
const TARGET_IMAGE_JOBS_AFTER_PRUNE = 400;
const MAX_IDLE_IMAGE_BYTES = 64 * 1024 * 1024;

const runtimeScopeIds = new WeakMap();
let nextRuntimeScopeId = 1;

export function createImageJobStore({ maxIdleImageBytes = MAX_IDLE_IMAGE_BYTES } = {}) {
    const imageJobs = new Map();
    let liveImageJobIdsProvider = () => new Set();
    let pruneScheduled = false;
    let accessSequence = 0;

    function setLiveImageJobIdsProvider(provider) {
        liveImageJobIdsProvider = provider;
    }

    function getImageJob(id) {
        const job = imageJobs.get(id);
        if (job) job.lastAccessedAt = ++accessSequence;
        return job;
    }

    function getOrCreateImageJob(promptBody, {
        slotKey = '',
        scopeKey = '',
        messageObj = null,
        branchId = '',
    } = {}) {
        const { prompt, promptSource, logicalJobId } = normalizeImagePromptInput(promptBody);
        if (!prompt) return null;
        assertResolvedImagePromptText(promptSource, { context: 'NovelAI job prompt' });

        const normalizedSlotKey = String(slotKey ?? '').trim();
        const normalizedScopeKey = String(scopeKey ?? '').trim() || getImageJobRuntimeScopeKey(messageObj, branchId);
        const idParts = [logicalJobId];
        if (normalizedScopeKey) idParts.push(`scope_${stableId(normalizedScopeKey)}`);
        if (normalizedSlotKey) idParts.push(`slot_${stableId(normalizedSlotKey)}`);
        const id = idParts.join('_');
        let job = imageJobs.get(id);
        if (!job) {
            job = {
                id,
                logicalJobId,
                slotKey: normalizedSlotKey,
                scopeKey: normalizedScopeKey,
                prompt,
                promptSource,
                promptOverride: null,
                status: 'idle',
                statusText: '',
                imageData: null,
                request: null,
                fromCache: false,
                error: null,
                promise: null,
                userPromise: null,
                pendingOperations: 0,
                operationRevision: 0,
                activeTask: null,
                artifactRef: null,
                renderedRequestKey: '',
                renderedArtifactId: '',
                transientArtifact: false,
                transientRequestKey: '',
                settingsSnapshot: null,
                createdAt: Date.now(),
                lastAccessedAt: ++accessSequence,
            };
            imageJobs.set(id, job);
            // The synchronous batch must attach its wrappers and reserve tasks first.
            scheduleImageJobPrune();
        } else {
            job.promptSource = promptSource;
            job.lastAccessedAt = ++accessSequence;
        }
        return job;
    }

    function scheduleImageJobPrune() {
        if (pruneScheduled) return;
        pruneScheduled = true;
        queueMicrotask(() => {
            pruneScheduled = false;
            pruneImageJobsIfNeeded();
        });
    }

    function pruneImageJobsIfNeeded() {
        // Protect bytes used by any active task, display owner or unsaved result.
        const protectedBlobs = new Set();
        for (const job of imageJobs.values()) {
            if (job.imageData && (!canReleaseImage(job) || hasImageObjectUrlOwners(job.imageData))) {
                protectedBlobs.add(job.imageData);
            }
        }

        // Several jobs may share one generated Blob. Charge and release it once.
        const idleImages = new Map();
        let idleBytes = 0;
        for (const job of imageJobs.values()) {
            const blob = job.imageData;
            if (!blob || protectedBlobs.has(blob)) continue;
            let entry = idleImages.get(blob);
            if (!entry) {
                entry = { blob, jobs: [], lastAccessedAt: job.lastAccessedAt };
                idleImages.set(blob, entry);
                idleBytes += blob.size;
            }
            entry.jobs.push(job);
            entry.lastAccessedAt = Math.max(entry.lastAccessedAt, job.lastAccessedAt);
        }
        if (idleBytes > maxIdleImageBytes) {
            for (const entry of [...idleImages.values()].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt)) {
                if (idleBytes <= maxIdleImageBytes) break;
                for (const job of entry.jobs) {
                    job.imageData = null;
                    job.status = 'idle';
                    job.statusText = '';
                    job.keepExistingOutput = false;
                }
                idleBytes -= entry.blob.size;
            }
        }

        if (imageJobs.size <= MAX_IMAGE_JOBS) return 0;
        const liveJobIds = liveImageJobIdsProvider();
        const removable = [...imageJobs.values()]
            .filter(job => !isBusy(job) && !liveJobIds.has(job.id)
                && (!job.imageData || (canReleaseImage(job) && !hasImageObjectUrlOwners(job.imageData))))
            .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
        let removed = 0;
        for (const job of removable) {
            if (imageJobs.size <= TARGET_IMAGE_JOBS_AFTER_PRUNE) break;
            imageJobs.delete(job.id);
            removed++;
        }
        return removed;
    }

    return {
        setLiveImageJobIdsProvider,
        getImageJob,
        getOrCreateImageJob,
        getImageJobStoreSize: () => imageJobs.size,
        scheduleImageJobPrune,
        pruneImageJobsIfNeeded,
    };
}

function isBusy(job) {
    return Boolean(job.promise || job.userPromise || job.pendingOperations);
}

function canReleaseImage(job) {
    return !isBusy(job) && Boolean(job.artifactRef) && !job.transientArtifact;
}

export const {
    setLiveImageJobIdsProvider,
    getImageJob,
    getOrCreateImageJob,
    getImageJobStoreSize,
    scheduleImageJobPrune,
    pruneImageJobsIfNeeded,
} = createImageJobStore();

setImageObjectUrlReleaseHandler(scheduleImageJobPrune);

function getImageJobRuntimeScopeKey(messageObj, branchId = '') {
    if (!messageObj || typeof messageObj !== 'object') return '';
    const branchKey = String(branchId || '') || ensureActiveMessageBranchId(messageObj);
    if (!branchKey) return '';
    let branchIds = runtimeScopeIds.get(messageObj);
    if (!branchIds) {
        branchIds = new Map();
        runtimeScopeIds.set(messageObj, branchIds);
    }
    let id = branchIds.get(branchKey);
    if (!id) {
        id = `message-scope:${nextRuntimeScopeId++}`;
        branchIds.set(branchKey, id);
    }
    return id;
}
