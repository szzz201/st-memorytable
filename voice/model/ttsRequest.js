/** Platform request construction, independent of how the request is sent. */
import { loadTtsAdapter } from './adapterRegistry.js';

export async function createTtsSynthesisRequest(connection, utterance) {
    if (!connection.model.trim()) throw new TypeError('请先选择 TTS 模型');
    if (!connection.apiKey.trim()) throw new TypeError('请先填写 TTS API Key');
    if (!utterance.text.trim()) throw new TypeError('语音文本不能为空');
    if (!utterance.voiceId.trim()) throw new TypeError('人物尚未绑定音色 ID');
    const adapter = await loadTtsAdapter(connection.adapter);
    return adapter.createSynthesisRequest(connection, utterance);
}
