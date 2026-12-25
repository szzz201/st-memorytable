/** Shared browser database connections and cancellable transactions. */
import { abortReason } from './requestDeadline.js';

export function createDatabaseOpener({ indexedDB = globalThis.indexedDB, name, version, upgrade, timeoutMs = 10000, label }) {
    let dbPromise = null;
    return function open() {
        if (dbPromise) return dbPromise;
        let settled = false;
        const opening = new Promise((resolve, reject) => {
            const request = indexedDB.open(name, version);
            const timer = setTimeout(() => fail(new DOMException(`${label}打开超时`, 'TimeoutError')), timeoutMs);
            const fail = error => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            };
            request.onupgradeneeded = event => {
                if (settled) { event.target.transaction.abort(); return; }
                const db = event.target.result;
                const transaction = event.target.transaction;
                upgrade(db, transaction);
            };
            request.onsuccess = event => {
                const db = event.target.result;
                if (settled) { db.close(); return; }
                settled = true;
                clearTimeout(timer);
                const invalidate = () => { if (dbPromise === opening) dbPromise = null; };
                db.onversionchange = () => { invalidate(); db.close(); };
                db.onclose = invalidate;
                resolve(db);
            };
            request.onerror = event => fail(event.target.error);
            request.onblocked = () => fail(new DOMException(`${label}被其他页面占用`, 'InvalidStateError'));
        });
        dbPromise = opening;
        void opening.catch(() => { if (dbPromise === opening) dbPromise = null; });
        return opening;
    };
}

export function requestToPromise(request, signal) {
    return observeTransaction(request.transaction, signal, (resolve, reject) => {
        request.onsuccess = event => resolve(event.target.result);
        request.onerror = event => reject(event.target.error);
    });
}

export function transactionToPromise(transaction, signal) {
    return observeTransaction(transaction, signal, resolve => {
        transaction.oncomplete = () => resolve();
    });
}

export function observeTransaction(transaction, signal, observe) {
    let abort;
    const operation = new Promise((resolve, reject) => {
        abort = () => {
            try { transaction.abort(); } catch { /* It may already have committed. */ }
            reject(abortReason(signal));
        };
        transaction.onabort = () => reject(transaction.error || new DOMException('IndexedDB transaction aborted', 'AbortError'));
        transaction.onerror = event => reject(transaction.error || event.target.error);
        if (signal?.aborted) { abort(); return; }
        signal?.addEventListener('abort', abort, { once: true });
        observe(resolve, reject);
    });
    return operation.finally(() => signal?.removeEventListener('abort', abort));
}
