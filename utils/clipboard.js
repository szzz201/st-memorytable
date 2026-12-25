/**
 * 浏览器剪贴板入口。按当前页面能力选择一种 API，失败直接交给操作入口报告。
 * HTTP 页面使用与酒馆相同的同步复制机制，并检查实际结果、恢复焦点与选区。
 */
export async function copyTextToClipboard(text) {
    if (typeof text !== 'string') throw new TypeError('复制内容必须是字符串');
    if (navigator.clipboard) return navigator.clipboard.writeText(text);

    const activeElement = document.activeElement;
    const selection = document.getSelection();
    const ranges = selection
        ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
        : [];
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    const parent = document.querySelector('dialog[open]:last-of-type') ?? document.body;
    parent.appendChild(textarea);
    try {
        textarea.focus();
        textarea.select();
        if (!document.execCommand('copy')) throw new Error('浏览器拒绝复制到剪贴板');
    } finally {
        textarea.remove();
        activeElement?.focus({ preventScroll: true });
        if (selection) {
            selection.removeAllRanges();
            for (const range of ranges) selection.addRange(range);
        }
    }
}
