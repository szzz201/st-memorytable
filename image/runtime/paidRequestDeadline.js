/** Paid request deadlines bound local waiting, never authorize an automatic resend. */
import { awaitWithSignal, createRequestDeadline } from '../../utils/requestDeadline.js';

const DEFAULT_IMAGE_REQUEST_TIMEOUT_MS = 180000;

export async function withPaidRequestDeadline(run, { signal, timeoutMs = DEFAULT_IMAGE_REQUEST_TIMEOUT_MS } = {}) {
    const milliseconds = Number(timeoutMs);
    const deadline = createRequestDeadline({ signal, totalMs: Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : DEFAULT_IMAGE_REQUEST_TIMEOUT_MS });
    try {
        if (deadline.signal.aborted) return await awaitWithSignal(undefined, deadline.signal);
        return await awaitWithSignal(run(deadline.signal), deadline.signal);
    } catch (error) {
        if (deadline.signal.aborted && !signal?.aborted) {
            const uncertain = new Error('生图请求超时，服务端结果不确定；没有自动重发。请先核对结果，再手动重试。', { cause: error });
            uncertain.name = 'ImageRequestOutcomeUnknownError';
            uncertain.code = 'NOVELAI_OUTCOME_UNKNOWN';
            uncertain.retryable = false;
            throw uncertain;
        }
        throw error;
    } finally {
        deadline.cleanup();
    }
}
