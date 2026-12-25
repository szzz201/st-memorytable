import { renderNovelAiCacheHtml, getNovelAiCacheEntries, renderNovelAiCacheCards, renderNovelAiCacheFooter, handleNovelAiCacheClick } from './novelAiCacheView.js';
import { escapeHtml } from '../../../utils/html.js';

const cacheViews = new WeakMap();

async function loadCachePage(view, { reset = false } = {}) {
    if (!view.isCurrent() || !view.root.isConnected) return;
    if (!reset && (!view.state.hasMore || view.state.loadingMore)) return;
    const version = ++view.version;
    const previous = view.state;
    view.state = reset
        ? { loadedCount: 0, loading: true }
        : { ...previous, loadingMore: true, error: null };
    if (reset) view.root.innerHTML = renderNovelAiCacheHtml(view.state, escapeHtml);
    else renderCacheFooter(view);
    const ownsResult = () => view.version === version && view.root.isConnected && view.isCurrent();

    try {
        const page = await getNovelAiCacheEntries({
            cursor: reset ? null : previous.nextCursor,
            stats: reset ? null : previous.stats,
        });
        if (!ownsResult()) return;
        // Prepare the complete new markup before publishing state or DOM.
        if (reset) {
            view.root.innerHTML = renderNovelAiCacheHtml(page, escapeHtml);
        } else {
            const cards = renderNovelAiCacheCards(page.entries, previous.loadedCount, escapeHtml);
            view.root.querySelector('.memorytable-nai-cache-grid').insertAdjacentHTML('beforeend', cards);
        }
        view.state = {
            stats: page.stats,
            loadedCount: (reset ? 0 : previous.loadedCount) + page.entries.length,
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
        };
    } catch (error) {
        if (!ownsResult()) return;
        console.error('[MemoryTable][NovelAI] 缓存图片读取失败:', error);
        view.state = { ...view.state, loading: false, loadingMore: false, error: error.message };
        if (reset) view.root.innerHTML = renderNovelAiCacheHtml(view.state, escapeHtml);
    }
    if (!reset) renderCacheFooter(view);
}

function renderCacheFooter(view) {
    view.root.querySelector('.memorytable-nai-cache-footer').innerHTML = renderNovelAiCacheFooter(view.state, escapeHtml);
}

export const page = {
    render(container, { isCurrent }) {
        const root = container.ownerDocument.createElement('div');
        root.className = 'memorytable-nai-cache-view';
        const view = { root, isCurrent, version: 0, state: { loadedCount: 0 } };
        cacheViews.set(root, view);
        container.replaceChildren(root);
        void loadCachePage(view, { reset: true });
    },
    click(event) {
        const view = cacheViews.get(event.target.closest('.memorytable-nai-cache-view'));
        return handleNovelAiCacheClick(event, {
            refresh: () => loadCachePage(view, { reset: true }),
            loadMore: () => loadCachePage(view),
        });
    },
};
