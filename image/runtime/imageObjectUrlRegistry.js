/**
 * Blob/Object URL 生命周期注册表。
 *
 * 每个可见投影必须用明确 owner acquire；owner 隐藏、替换或销毁时 release。
 * 同一个 Blob 可被多个 owner 共享，最后一个 owner 释放后才 revoke。
 *
 * @module imageGen/imageObjectUrlRegistry
 */

export class ImageObjectUrlRegistry {
    constructor({ urlApi = globalThis.URL, onRelease = () => {} } = {}) {
        this.urlApi = urlApi;
        this.onRelease = onRelease;
        this.entriesByBlob = new WeakMap();
        this.entries = new Set();
        this.entryByOwner = new Map();
    }

    acquire(source, owner) {
        if (owner === null || owner === undefined) {
            throw new TypeError('Object URL owner 不能为空');
        }

        const blob = requireImageBlob(source, '生成图片');
        const current = this.entryByOwner.get(owner);
        if (current?.blob === blob) return current.url;

        let entry = this.entriesByBlob.get(blob);
        if (!entry) {
            // Allocate first: a failed replacement cannot release the old owner.
            entry = {
                blob,
                url: this.urlApi.createObjectURL(blob),
                owners: new Set(),
            };
            this.entriesByBlob.set(blob, entry);
            this.entries.add(entry);
        }
        if (current) this.releaseOwner(owner);

        entry.owners.add(owner);
        this.entryByOwner.set(owner, entry);
        return entry.url;
    }

    releaseOwner(owner) {
        const entry = this.entryByOwner.get(owner);
        if (!entry) return false;

        this.entryByOwner.delete(owner);
        entry.owners.delete(owner);
        if (entry.owners.size === 0) this.revokeEntry(entry);
        return true;
    }

    dispose() {
        for (const entry of [...this.entries]) this.revokeEntry(entry);
        this.entryByOwner.clear();
    }

    getStats() {
        return {
            objectUrlCount: this.entries.size,
            ownerCount: this.entryByOwner.size,
        };
    }

    revokeEntry(entry) {
        if (!entry || !this.entries.has(entry)) return;
        this.entries.delete(entry);
        this.entriesByBlob.delete(entry.blob);
        for (const owner of entry.owners) this.entryByOwner.delete(owner);
        entry.owners.clear();
        this.urlApi.revokeObjectURL(entry.url);
        this.onRelease();
    }
}

const defaultRegistry = new ImageObjectUrlRegistry();

export function acquireImageObjectUrl(source, owner) {
    return defaultRegistry.acquire(source, owner);
}

export function releaseImageObjectUrlOwner(owner) {
    return defaultRegistry.releaseOwner(owner);
}

export function hasImageObjectUrlOwners(blob) {
    return defaultRegistry.entriesByBlob.has(blob);
}

export function setImageObjectUrlReleaseHandler(handler) {
    defaultRegistry.onRelease = handler;
}

export function getImageObjectUrlRegistryStats() {
    return defaultRegistry.getStats();
}

/** The generation, persistence and presentation boundary uses one image type. */
export function requireImageBlob(value, label = '图片') {
    if (!isBlob(value)) throw new TypeError(`${label}必须是 Blob`);
    return value;
}

export function isBlob(value) {
    return value instanceof Blob;
}
