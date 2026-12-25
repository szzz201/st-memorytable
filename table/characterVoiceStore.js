/** 每个聊天的人物音色独立于表格回放保存，重复解析不会重新抽取。 */
import { getContext } from '/scripts/extensions.js';
import { getSettings } from '../settings/settings.js';
import { hasActiveHostChat } from '../host/hostGenerationContract.js';
import { bindCharacterVoices } from '../voice/model/characterVoices.js';

const VOICE_BINDINGS_KEY = 'memorytable_character_voices';

export function getCharacterVoiceBindings() {
    const context = getContext();
    if (!hasActiveHostChat(context)) return [];
    return context.chatMetadata[VOICE_BINDINGS_KEY] || [];
}

export function syncCharacterVoiceBindings(table) {
    const context = getContext();
    const bindings = getCharacterVoiceBindings();
    const next = bindCharacterVoices(table, getSettings().voiceCategories, bindings);
    if (next === bindings) return false;
    context.chatMetadata[VOICE_BINDINGS_KEY] = next;
    return true;
}

export function renameCharacterVoiceBinding(name, nextName) {
    const context = getContext();
    const bindings = getCharacterVoiceBindings();
    const binding = bindings.find(entry => entry.name === name);
    if (!binding) return;
    context.chatMetadata[VOICE_BINDINGS_KEY] = bindings.filter(entry => entry.name !== nextName)
        .map(entry => entry === binding ? { ...entry, name: nextName } : entry);
}
