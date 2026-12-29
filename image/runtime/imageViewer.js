/**
 * 图片放大查看窗口。
 *
 * 点图片在完整显示和放大之间切换，双指可以缩放，点空白处关闭。
 *
 * @module imageGen/imageViewer
 */

import { acquireImageObjectUrl, releaseImageObjectUrlOwner } from './imageObjectUrlRegistry.js';

const TAP_ZOOM = 2.5;
const MAX_ZOOM = 6;

/**
 * @param {Blob} blob
 * @param {{ onEditPrompt?: () => void }} [options] 不属于某条消息的图片没有提示词可编辑，不传即不显示这个按钮
 */
export function showImageViewer(blob, { onEditPrompt } = {}) {
    const dialog = document.createElement('dialog');
    dialog.className = 'memorytable-image-viewer';
    dialog.lang = 'zh-CN';
    dialog.ariaLabel = '查看图片';
    dialog.innerHTML = `<div class="memorytable-image-viewer-stage"><img alt="生成的图片"></div>
        <div class="memorytable-image-viewer-actions">
            ${onEditPrompt ? '<button type="button" data-action="edit">编辑提示词</button>' : ''}
            <a>保存图片</a>
            <button type="button" data-action="close" autofocus>关闭</button>
        </div>`;
    const stage = dialog.firstElementChild;
    const image = stage.firstElementChild;
    const save = dialog.querySelector('a');
    const lifetime = new AbortController();
    let zoom = 1;
    image.src = save.href = acquireImageObjectUrl(blob, dialog);
    save.download = `memorytable-${Date.now()}.${blob.type.split('/')[1]}`;

    dialog.addEventListener('click', event => {
        const action = event.target.dataset.action;
        if (event.target === image) zoomTo(zoom > 1 ? 1 : TAP_ZOOM, event.clientX, event.clientY);
        else if (event.target === stage || action) dialog.close();
        if (action === 'edit') onEditPrompt();
    });
    // 方向键和 Esc 只作用于这个窗口，不触发酒馆切换回复或关闭面板。
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('close', () => {
        lifetime.abort();
        dialog.remove();
        releaseImageObjectUrlOwner(dialog);
    });
    window.addEventListener('resize', () => zoomTo(1, 0, 0), { signal: lifetime.signal });
    setupPinchZoom();

    document.body.append(dialog);
    dialog.showModal();

    /** 以屏幕上的一点为中心缩放，这一点下的画面保持不动。 */
    function zoomTo(nextZoom, x, y) {
        zoom = Math.max(1, Math.min(nextZoom, MAX_ZOOM));
        const before = image.getBoundingClientRect();
        image.style.width = '';
        stage.toggleAttribute('data-zoomed', false);
        if (zoom > 1) {
            image.style.width = `${image.offsetWidth * zoom}px`;
            stage.toggleAttribute('data-zoomed', true);
        }
        const after = image.getBoundingClientRect();
        stage.scrollBy(
            after.left + (x - before.left) / before.width * after.width - x,
            after.top + (y - before.top) / before.height * after.height - y,
        );
    }

    function setupPinchZoom() {
        let start = null;
        const distance = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        stage.addEventListener('touchstart', ({ touches }) => {
            if (touches.length === 2) start = { distance: distance(touches), zoom };
        }, { passive: true });
        stage.addEventListener('touchmove', event => {
            const { touches } = event;
            if (!start || touches.length !== 2) return;
            event.preventDefault();
            zoomTo(start.zoom * distance(touches) / start.distance,
                (touches[0].clientX + touches[1].clientX) / 2, (touches[0].clientY + touches[1].clientY) / 2);
        }, { passive: false });
        stage.addEventListener('touchend', () => { start = null; }, { passive: true });
    }
}
