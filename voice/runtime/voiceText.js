/** 使用宿主已有 Markdown 引擎得到对白可见文字，保留情绪中括号。 */
import { showdown } from '/lib.js';

let converter;

export function getVisibleVoiceText(text) {
    converter ??= new showdown.Converter();
    const template = document.createElement('template');
    template.innerHTML = converter.makeHtml(text);
    return template.content.textContent.replace(/\s+/gu, ' ').trim();
}
