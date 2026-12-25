/** One writer per chat. A full-chat save covers every mutation made before it started. */
export class PersistenceCoordinator {
    constructor({ saveChat, scheduleFlush = callback => queueMicrotask(callback), onError = null } = {}) {
        if (typeof saveChat !== 'function') throw new TypeError('PersistenceCoordinator requires saveChat');
        this.saveChat = saveChat;
        this.scheduleFlush = scheduleFlush;
        this.onError = onError;
        this.requestedRevision = 0;
        this.immediateRevision = 0;
        this.flushScheduled = false;
        this.flushInProgress = false;
        this.cancelScheduledFlush = null;
        this.waiters = new Set();
        this.settledError = null;
    }

    requestSave(transactionKey) {
        if (typeof transactionKey !== 'string' || !transactionKey.trim()) {
            throw new TypeError('PersistenceCoordinator requires a transaction key');
        }
        this.requestedRevision++;
        if (!this.flushScheduled && !this.flushInProgress) this.scheduleNextFlush();
        return this.whenWritten();
    }

    /** Flush through the current revision, even if another save holds the writer. */
    flushNow() {
        this.immediateRevision = this.requestedRevision;
        if (this.flushScheduled) {
            this.cancelScheduledFlush?.();
            this.flushScheduled = false;
            void this.flushPendingTransactions();
        }
        return this.whenWritten();
    }

    whenWritten() {
        if (this.isIdle()) {
            return this.settledError ? Promise.reject(this.settledError) : Promise.resolve();
        }
        const revision = this.requestedRevision;
        return new Promise((resolve, reject) => this.waiters.add({ revision, resolve, reject }));
    }

    isIdle() {
        return !this.flushScheduled && !this.flushInProgress;
    }

    scheduleNextFlush() {
        this.flushScheduled = true;
        try {
            this.cancelScheduledFlush = this.scheduleFlush(() => {
                this.flushScheduled = false;
                void this.flushPendingTransactions();
            });
        } catch (error) {
            this.flushScheduled = false;
            this.settledError = error;
            this.settleThrough(this.requestedRevision);
        }
    }

    async flushPendingTransactions() {
        if (this.flushInProgress) return;
        this.flushInProgress = true;
        const startedRevision = this.requestedRevision;
        try {
            await this.saveChat();
            this.settledError = null;
        } catch (error) {
            this.settledError = error;
        } finally {
            this.flushInProgress = false;
            this.settleThrough(startedRevision);
            // A new mutation permits another save. Do not spin on a failed
            // revision, or let its error poison a later successful save.
            if (this.immediateRevision > startedRevision) void this.flushPendingTransactions();
            else if (this.requestedRevision > startedRevision) this.scheduleNextFlush();
        }
    }

    // A later successful write cannot confirm an earlier batch's image references.
    settleThrough(revision) {
        for (const waiter of this.waiters) {
            if (waiter.revision > revision) continue;
            this.waiters.delete(waiter);
            if (this.settledError) waiter.reject(this.settledError);
            else waiter.resolve();
        }
        if (this.settledError) this.onError?.(this.settledError);
    }
}
