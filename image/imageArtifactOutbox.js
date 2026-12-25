import { createDatabaseOpener } from '../utils/indexedDb.js';
/** One browser-local authority for image references that no chat save contains yet. */
import { getCurrentUserHandle } from '/scripts/user.js';

const DB_NAME = 'memorytable_image_artifact_outbox';
const STORE_NAME = 'accounts';
const stores = new Map();

export function getImageArtifactOutbox() {
    const scope = getCurrentUserHandle();
    if (!stores.has(scope)) stores.set(scope, createImageArtifactOutbox({ scope }));
    return stores.get(scope);
}

function createImageArtifactOutbox({ scope, indexedDB = globalThis.indexedDB, timeoutMs = 10000 }) {
    if (typeof scope !== 'string' || !scope.trim()) throw new TypeError('图片待写记录需要明确的酒馆用户身份');
    const open = createDatabaseOpener({
        indexedDB, name: DB_NAME, version: 1, timeoutMs, label: '图片待写记录',
        upgrade: db => db.createObjectStore(STORE_NAME, { keyPath: 'scope' }),
    });

    async function transact(update = null) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, update ? 'readwrite' : 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            let result;
            let failure;
            const timer = setTimeout(() => {
                failure = new DOMException('图片待写记录事务超时', 'TimeoutError');
                transaction.abort();
            }, timeoutMs);
            transaction.oncomplete = () => { clearTimeout(timer); resolve(result); };
            transaction.onabort = () => { clearTimeout(timer); reject(failure || transaction.error); };
            const request = store.get(scope);
            request.onsuccess = () => {
                try {
                    const records = request.result === undefined ? [] : request.result.records;
                    if (!Array.isArray(records)) throw new TypeError('图片待写记录结构错误');
                    result = update ? update(records) : records;
                    if (!Array.isArray(result)) throw new TypeError('图片待写事务必须返回记录数组');
                    if (update) store.put({ scope, records: result });
                } catch (error) {
                    failure = error;
                    transaction.abort();
                }
            };
        });
    }

    return Object.freeze({ read: () => transact(), update: updater => transact(updater) });
}
