/**
 * 图片提示词临时编辑弹窗。
 *
 * 使用 SillyTavern 的原生 modal top layer，不知道图片 job 或生成逻辑。
 *
 * @module imageGen/imagePromptEditorDialog
 */

import { POPUP_RESULT, POPUP_TYPE, Popup } from '/scripts/popup.js';

export async function showImagePromptEditorDialog(prompt) {
    const editor = document.createElement('div');
    editor.className = 'memorytable-nai-prompt-editor';

    const title = document.createElement('h3');
    title.className = 'memorytable-nai-prompt-title';
    title.textContent = '编辑图片提示词';

    const hint = document.createElement('div');
    hint.className = 'memorytable-nai-prompt-hint';
    hint.textContent = '修改提示词后生成并保存这张图片，不改动聊天正文和人物表。';

    const textarea = document.createElement('textarea');
    textarea.className = 'text_pole memorytable-nai-prompt-textarea';
    textarea.value = prompt;
    textarea.spellcheck = false;

    editor.appendChild(title);
    editor.appendChild(hint);
    editor.appendChild(textarea);

    const popup = new Popup(editor, POPUP_TYPE.CONFIRM, '', {
        okButton: '生成',
        cancelButton: '取消',
        wider: true,
        allowVerticalScrolling: true,
    });
    popup.dlg.classList.add('memorytable-nai-prompt-popup');

    textarea.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey)) return;
        event.preventDefault();
        popup.completeAffirmative();
    });

    const result = await popup.show();
    return result === POPUP_RESULT.AFFIRMATIVE ? textarea.value : null;
}
