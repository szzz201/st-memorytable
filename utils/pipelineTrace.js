/** Bounded always-on stage metadata. No prompt, response or credential fields. */
const LIMIT = 500;
const fields = new Set(['runId', 'jobId', 'messageId', 'operation', 'renderedType', 'branchId', 'reason', 'status', 'count', 'attempt', 'elapsedMs', 'sourceRevision', 'schemaRevision', 'dataRevision', 'slotKey']);
const events = [];
let sequence = 0;
export function tracePipeline(stage, input = {}) {
    const details = {};
    for (const [key, value] of Object.entries(input || {})) {
        if (!fields.has(key)) continue;
        if (typeof value === 'number' && Number.isFinite(value)) details[key] = value;
        else if (typeof value === 'boolean') details[key] = value;
        else if (typeof value === 'string') details[key] = value.slice(0, 160);
    }
    const entry = Object.freeze({ sequence: ++sequence, timestamp: Date.now(), stage: String(stage).slice(0, 80), ...details });
    events.push(entry);
    if (events.length > LIMIT) events.splice(0, events.length - LIMIT);
    return entry;
}
export function getPipelineTrace() { return events.slice(); }
export function clearPipelineTrace() { events.length = 0; }
