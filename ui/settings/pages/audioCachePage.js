import { renderButton, renderField, renderGroup } from '../settingsUi.js';
import { getAudioCache } from '../../../voice/runtime/audioCache.js';

const views = new WeakMap();

async function updateStats(view) {
    const stats = await getAudioCache().stats();
    if (!view.isCurrent()) return;
    view.status.textContent = `${stats.count} 条音频 · ${(stats.bytes / 1024 / 1024).toFixed(2)} MB（${stats.bytes.toLocaleString()} 字节）`;
}

async function runAction(view, action) {
    for (const button of view.buttons) button.disabled = true;
    try {
        await action();
    } catch (error) {
        if (view.isCurrent()) view.status.textContent = `操作失败：${error.message}`;
        throw error;
    } finally {
        if (view.isCurrent()) for (const button of view.buttons) button.disabled = false;
    }
}

export const page = {
    async render(container, { isCurrent }) {
        container.innerHTML = renderGroup({
            title: '当前用户的音频缓存',
            note: ['只统计当前酒馆用户保存在本浏览器的音频数据。', '清空后，这些历史语音无法再次播放，也不会自动重新合成。'],
        },
        renderField({ label: '已保存', kind: 'actions' }, '<output data-audio-cache-status role="status" aria-live="polite">正在统计…</output>')
            + renderField({ label: '管理', kind: 'actions' },
                renderButton({ label: '刷新统计', attrs: 'data-audio-cache-action="refresh"' })
                + renderButton({ label: '清空音频缓存', kind: 'danger', attrs: 'data-audio-cache-action="clear"' })));
        const view = { isCurrent, status: container.querySelector('[data-audio-cache-status]'), buttons: container.querySelectorAll('[data-audio-cache-action]') };
        for (const button of view.buttons) views.set(button, view);
        await runAction(view, () => updateStats(view));
    },
    async click(event) {
        const button = event.target.closest('[data-audio-cache-action]');
        if (!button) return false;
        const view = views.get(button);
        if (button.disabled || !view.isCurrent()) return true;
        const clear = button.dataset.audioCacheAction === 'clear';
        if (clear && !confirm('清空当前用户在本浏览器保存的全部音频？这些历史语音将无法再次播放，也不会自动重新合成。')) return true;
        await runAction(view, async () => {
            if (clear) await getAudioCache().clear();
            await updateStats(view);
        });
        return true;
    },
};
