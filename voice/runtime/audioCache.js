import { createDatabaseOpener, observeTransaction } from '../../utils/indexedDb.js';
/** 音频与图片一样按酒馆用户隔离，持久存储 Blob；消息引用不保存临时 URL。 */
import { getCurrentUserHandle } from '/scripts/user.js';
import { stableId } from '../../utils/stableId.js';
import { awaitWithSignal, createRequestDeadline } from '../../utils/requestDeadline.js';

const stores = new Map();

export function createAudioCacheKey(connection, { text, voiceId, format }) {
    return `tts_${stableId(JSON.stringify([connection.adapter, connection.baseUrl, connection.model, voiceId, text, format]))}`;
}

export function createAudioCache({ scope, indexedDB = globalThis.indexedDB }) {
    const open = createDatabaseOpener({
        indexedDB, name: `memorytable_audio_cache:${encodeURIComponent(scope)}`, version: 1, label: '语音缓存',
        upgrade: db => db.createObjectStore('audio', { keyPath: 'id' }),
    });

    async function run(mode, operation) {
        const deadline = createRequestDeadline({ totalMs: 10000 });
        try {
            const db = await awaitWithSignal(open(), deadline.signal);
            const transaction = db.transaction('audio', mode);
            return await observeTransaction(transaction, deadline.signal, resolve => {
                const result = operation(transaction.objectStore('audio'));
                transaction.oncomplete = () => resolve(result());
            });
        } finally {
            deadline.cleanup();
        }
    }
    return {
        get: id => run('readonly', store => requestResult(store.get(id))),
        put(record) {
            if (!(record.audioData instanceof Blob) || record.audioData.size === 0) throw new TypeError('语音缓存需要非空的音频 Blob');
            return run('readwrite', store => requestResult(store.put({ ...record, size: record.audioData.size })));
        },
        stats: () => run('readonly', store => {
            const stats = { count: 0, bytes: 0 };
            const request = store.openCursor();
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                stats.count++;
                stats.bytes += cursor.value.size;
                cursor.continue();
            };
            return () => stats;
        }),
        clear: () => run('readwrite', store => requestResult(store.clear())),
    };
}

function requestResult(request) {
    return () => request.result ?? null;
}

export function getAudioCache() {
    const scope = getCurrentUserHandle();
    if (!stores.has(scope)) stores.set(scope, createAudioCache({ scope }));
    return stores.get(scope);
}
