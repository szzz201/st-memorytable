/** Pure message semantics shared by live generation, display and history replay. */

import { createStreamingMacroRunner } from './streamingMacroRunner.js';

export function hasTableDependentTokens(sourceText) {
    const source = String(sourceText ?? '');
    return source.includes('{{') || source.includes('<tableEdit>');
}

export function compileMessageSource({ sourceText, baseTable = null, settings, tableEvents = [] }) {
    const source = String(sourceText ?? '');
    const runner = createStreamingMacroRunner({ getBaseTableBeforeMessage: () => baseTable, settings, tableEvents });
    const result = runner.process(source, null, { includePublicState: false });
    if (tableEvents.some(event => event.sourceLength > source.length)) {
        result.tableErrors.push(new Error('消息被缩短，手工改表所在的续写边界已消失'));
    }
    return result;
}
