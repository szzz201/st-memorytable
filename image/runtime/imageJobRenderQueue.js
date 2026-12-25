/** Coalesce job notifications into browser frames. Rendering never owns a generation or save. */
import { getImageJob } from './imageJobStore.js';

export function createImageJobRenderQueue({ renderJob, reportError, getJob = getImageJob, requestFrame = callback => requestAnimationFrame(callback) }) {
    const pendingIds = new Set();
    let frame = null;

    function flush() {
        frame = null;
        const ids = [...pendingIds];
        pendingIds.clear();
        for (const id of ids) {
            const job = getJob(id);
            if (!job) continue;
            try {
                renderJob(job);
            } catch (error) {
                reportError(error, id);
            }
        }
    }

    return {
        request(job) {
            pendingIds.add(job.id);
            if (frame === null) frame = requestFrame(flush);
        },
    };
}
