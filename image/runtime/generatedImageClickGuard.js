/**
 * 生成图片点击拦截模块。
 *
 * SillyTavern 对消息区域有多层点击处理。生成图片需要阻止这些全局
 * 处理抢走点击，所以这里把捕获阶段的 click/auxclick/dblclick guard
 * 收敛成一个 setup 函数。拦下的单击转交给图片自己的动作。
 *
 * @module imageGen/generatedImageClickGuard
 */

const clickActions = new WeakMap();

export function setGeneratedImageClickAction(image, action) {
    clickActions.set(image, action);
}

export function setupGeneratedImageClickGuard() {
    if (document.body?.dataset?.memorytableNaiImageClickGuard === 'true') return;
    document.body.dataset.memorytableNaiImageClickGuard = 'true';
    document.addEventListener('click', suppressGeneratedImageClick, true);
    document.addEventListener('auxclick', suppressGeneratedImageClick, true);
    document.addEventListener('dblclick', suppressGeneratedImageClick, true);
}

export function suppressGeneratedImageClick(event) {
    if (!isGeneratedImageClick(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (event.type === 'click') clickActions.get(event.target)?.();
}

function isGeneratedImageClick(event) {
    const target = event?.target;
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest('.memorytable-nai-image-container, img[data-memorytable-generated-image="true"]'));
}
