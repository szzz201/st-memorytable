/**
 * NovelAI 已保存图片缓存视图模块。
 *
 * 缓存页的渲染、打开、删除、复制提示词全部收敛在这里，让主设置面板
 * 不需要了解缓存记录结构或浏览器剪贴板 / 预览窗口细节。
 *
 * @module imageGen/novelAiCacheView
 */

import { renderButton, renderEmpty, renderIconButton } from '../settingsUi.js';
import { clearNovelAiCache, deleteCachedImage, getCachedImage, getNovelAiCachePage } from '../../../image/runtime/imageCache.js';
import { copyTextToClipboard } from '../../../utils/clipboard.js';
import { acquireImageObjectUrl, releaseImageObjectUrlOwner } from '../../../image/runtime/imageObjectUrlRegistry.js';
import { notify } from '../../../utils/notifications.js';

const CACHE_VIEW_PAGE_SIZE = 24;

export function renderNovelAiCacheHtml(state, escapeHtml) {
    const entries = Array.isArray(state?.entries) ? state.entries : [];
    const stats = state?.stats || {};
    const totalCount = Number.isFinite(Number(stats.totalCount)) ? Number(stats.totalCount) : entries.length;
    let empty = '';
    if (state?.loading) empty = '正在读取已保存图片…';
    else if (state?.error && entries.length === 0) empty = `读取失败：${escapeHtml(state.error)}`;
    else if (totalCount === 0) empty = '暂无已保存图片。';
    const body = empty
        ? `<div class="mt-card">${renderEmpty(empty)}</div>`
        : `<div class="memorytable-nai-cache-grid">${renderNovelAiCacheCards(entries, 0, escapeHtml)}</div>
            <div class="memorytable-nai-cache-footer">${renderNovelAiCacheFooter({ ...state, loadedCount: entries.length }, escapeHtml)}</div>
            <p class="mt-note">已保存图片不会自动淘汰，逐张删除或清空时才移除。</p>`;
    return `<section class="mt-group">
        <header class="mt-group-header">
            <p class="mt-note">${totalCount > 0 ? renderCacheStats(stats) : ''}</p>
            <div class="mt-actions">${renderButton({ id: 'mt_nai_cache_refresh', label: '刷新' })}${totalCount > 0 ? renderButton({ id: 'mt_nai_cache_clear', label: '清空', kind: 'danger' }) : ''}</div>
        </header>
        ${body}
    </section>`;
}

export function renderNovelAiCacheCards(entries, startIndex, escapeHtml) {
    return entries.map((entry, index) => renderCacheImageCard(entry, startIndex + index, escapeHtml)).join('');
}

export function renderNovelAiCacheFooter(state, escapeHtml) {
    let html = state.error ? `<p class="mt-empty" role="alert">读取失败：${escapeHtml(state.error)}</p>` : '';
    if (state.hasMore) {
        html += `<button type="button" class="mt-button" id="mt_nai_cache_load_more"${state.loadingMore ? ' disabled' : ''}>`;
        html += state.loadingMore ? '正在加载…' : `加载更多（已显示 ${state.loadedCount}/${state.stats.totalCount}）`;
        html += '</button>';
    }
    return html;
}

export async function getNovelAiCacheEntries({ cursor = null, stats = null } = {}) {
    return getNovelAiCachePage({ limit: CACHE_VIEW_PAGE_SIZE, cursor, stats });
}

export async function handleNovelAiCacheClick(e, api) {
    const image = e.target.closest?.('.memorytable-nai-cache-image[data-cache-id]');
    if (image) {
        await openCachedImage(image.dataset.cacheId);
        return true;
    }

    const btn = e.target.closest('button');
    if (!btn) return false;

    if (btn.id === 'mt_nai_cache_refresh') {
        await api.refresh();
        return true;
    }
    if (btn.id === 'mt_nai_cache_load_more') {
        await api.loadMore();
        return true;
    }
    if (btn.id === 'mt_nai_cache_clear') {
        if (!confirm('确定清空 MemoryTable 的全部已保存图片？此操作不能恢复，但不会修改聊天正文。')) return true;
        await clearNovelAiCache();
        showToast('success', '已保存图片已清空');
        await api.refresh();
        return true;
    }
    if (btn.classList.contains('mt_nai_cache_open')) {
        await openCachedImage(btn.dataset.cacheId);
        return true;
    }
    if (btn.classList.contains('mt_nai_cache_delete')) {
        if (!confirm('确定删除这张 MemoryTable 已保存图片？此操作不能恢复。')) return true;
        await deleteCachedImage(btn.dataset.cacheId);
        showToast('success', '已保存图片已删除');
        await api.refresh();
        return true;
    }
    if (btn.classList.contains('mt_nai_cache_copy_prompt')) {
        const record = await getCachedImage(btn.dataset.cacheId);
        if (!record) throw new Error('这张已保存图片不存在');
        await copyTextToClipboard(record.prompt);
        showToast('success', '提示词已复制');
        return true;
    }
    return false;
}

function renderCacheImageCard(entry, index, escapeHtml) {
    const title = entry.promptSummary ? compactText(entry.promptSummary, 36) : `缓存图片 #${index + 1}`;
    const meta = [formatDate(entry.createdAt), entry.model, formatSize(entry.size)].filter(Boolean).join(' · ');
    const id = escapeHtml(entry.id);
    if (typeof entry.thumbnailData !== 'string' || !entry.thumbnailData) throw new TypeError(`缓存图片 ${entry.id} 缺少缩略图`);
    const actions = [
        { icon: 'open', label: '打开', className: 'mt_nai_cache_open' },
        { icon: 'copy', label: '复制提示词', className: 'mt_nai_cache_copy_prompt' },
        { icon: 'trash', label: '删除', className: 'mt_nai_cache_delete' },
    ].map(action => renderIconButton({ ...action, attrs: `data-cache-id="${id}"` })).join('');
    return `<div class="memorytable-nai-cache-card" data-cache-id="${id}">
        <img class="memorytable-nai-cache-image" data-cache-id="${id}" src="${escapeHtml(entry.thumbnailData)}" alt="${escapeHtml(title)}" loading="lazy">
        <div class="memorytable-nai-cache-title" title="${escapeHtml(entry.promptSummary || '')}">${escapeHtml(title)}</div>
        ${meta && `<div class="memorytable-nai-cache-meta">${escapeHtml(meta)}</div>`}
        <div class="mt-actions">${actions}</div>
    </div>`;
}

function renderCacheStats(stats) {
    const totalCount = Number(stats?.totalCount) || 0;
    const cacheBytes = formatSize(stats?.totalBytes) || '0 B';
    const originUsage = formatSize(stats?.originUsage);
    const originQuota = formatSize(stats?.originQuota);
    const origin = originUsage && originQuota
        ? `酒馆在此浏览器已用 ${originUsage} / ${originQuota}。`
        : '无法读取浏览器的存储用量。';
    return `共 ${totalCount} 张，占用 ${cacheBytes}。${origin}`;
}

async function openCachedImage(cacheId) {
    // 必须在点击事件的同步调用栈里先创建窗口；等 IndexedDB 读取完成后再
    // window.open 会失去用户手势，容易被浏览器当作弹窗拦截。
    const preview = openImagePreview();
    if (!preview) {
        showToast('warning', '浏览器拦截了图片预览窗口，请允许此页面打开弹窗');
        return false;
    }

    try {
        const record = await getCachedImage(cacheId);
        if (!record?.imageData) {
            preview.close();
            showToast('warning', '这张已保存图片不存在');
            return false;
        }
        preview.show(record.imageData);
        return true;
    } catch (error) {
        preview.close();
        console.error('[MemoryTable][NovelAI] 读取已保存图片失败:', error);
        showToast('error', '读取已保存图片失败');
        return false;
    }
}

function openImagePreview() {
    const win = window.open('', '_blank');
    if (!win) return null;
    const objectUrlOwner = {};
    let released = false;

    const release = () => {
        if (released) return;
        released = true;
        releaseImageObjectUrlOwner(objectUrlOwner);
    };

    try {
        win.document.title = 'MemoryTable Image';
        win.document.body.style.margin = '0';
        win.document.body.style.minHeight = '100vh';
        win.document.body.style.display = 'grid';
        win.document.body.style.placeItems = 'center';
        win.document.body.textContent = '正在读取已保存图片…';
        win.addEventListener?.('beforeunload', release, { once: true });
    } catch (error) {
        release();
        win.close?.();
        console.error('[MemoryTable][NovelAI] 初始化图片预览窗口失败:', error);
        return null;
    }

    return Object.freeze({
        show(imageData) {
            if (released || win.closed) return false;
            try {
                const image = win.document.createElement('img');
                image.src = acquireImageObjectUrl(imageData, objectUrlOwner);
                image.alt = 'MemoryTable Image';
                image.style.maxWidth = '100%';
                image.style.height = 'auto';
                image.style.display = 'block';
                image.style.margin = 'auto';
                win.document.body.style.display = 'block';
                win.document.body.replaceChildren(image);
                return true;
            } catch (error) {
                release();
                win.close?.();
                throw error;
            }
        },
        close() {
            release();
            win.close?.();
        },
    });
}

function compactText(text, maxLength) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (value.length <= maxLength) return value;
    return value.slice(0, Math.max(0, maxLength - 1)) + '…';
}

function formatDate(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString();
}

function formatSize(size) {
    const bytes = Number(size);
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes === 0) return '0 B';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.ceil(bytes / 1024)} KB`;
    return `${bytes} B`;
}

function showToast(type, message) {
    notify(type, message, 'MemoryTable');
}
