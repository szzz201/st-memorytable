import { IMAGE_FIELD_RESERVED_CHARACTERS, IMAGE_SYNTAX_RESERVED_TOKENS, getImageDimensionPrefixes } from '../image/model/imageBlockSyntax.js';
/**
 * 异步绘图 JSON 协议解析与结构校验。
 *
 * 这里只做实现层协议校验，不判断绘图决策是否正确。
 *
 * @module asyncData/asyncResultSchema
 */

import { normalizeTableOperations, TableOperationError } from '../table/model/tableOperationModel.js';
import {
    ASYNC_CHARACTER_KEYS,
    ASYNC_DRAWING_KEYS,
    ASYNC_TABLE_OPERATION_TYPES,
    ASYNC_TOP_LEVEL_KEYS,
    getAsyncCharacterPrompt,
    getAsyncCharacterUc,
    getAsyncDrawingAfterSegmentId,
    getAsyncDrawingCharacters,
    getAsyncDrawingSceneComposition,
    getAsyncResultDrawings,
    getAsyncResultTableUpdates,
    getAsyncSegmentId,
    getAsyncSegmentText,
} from './asyncDrawingProtocol.js';

const ALLOWED_SCENE_DIMENSION_PREFIXES = getImageDimensionPrefixes();
const RESULT_FIELDS = new Set(Object.values(ASYNC_TOP_LEVEL_KEYS));
const DRAWING_FIELDS = new Set(Object.values(ASYNC_DRAWING_KEYS));
const CHARACTER_FIELDS = new Set(Object.values(ASYNC_CHARACTER_KEYS));

export class AsyncResultSchemaError extends Error {
    constructor(message) {
        super(message);
        this.name = 'AsyncResultSchemaError';
        this.code = 'ASYNC_RESULT_INVALID';
        this.retryable = false;
    }
}

/**
 * A drawing position is part of the request/response transaction identity.
 * Retrying an answer that omitted or invented a segment id would turn a
 * deterministic protocol violation into extra model calls, so it fails the
 * current reply immediately instead of entering the automatic retry loop.
 */
class AsyncDrawingAnchorError extends AsyncResultSchemaError {
    constructor(message) {
        super(message);
        this.name = 'AsyncDrawingAnchorError';
        this.code = 'ASYNC_DRAWING_ANCHOR_INVALID';
    }
}

export function parseAndValidateAsyncResult(content, {
    columns = [],
    segments = [],
} = {}) {
    const json = parseSingleJsonObject(content);
    return validateAsyncResultObject(json, { columns, segments });
}

function parseSingleJsonObject(content) {
    if (typeof content !== 'string') throw new AsyncResultSchemaError('异步模型结果必须是字符串');
    const text = extractJsonPayload(content.trim());
    if (!text) throw new AsyncResultSchemaError('异步模型返回为空');

    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new AsyncResultSchemaError(`JSON 解析失败：${error.message}`);
    }

    if (!isPlainObject(parsed)) {
        throw new AsyncResultSchemaError('返回值必须是单个 JSON object');
    }

    return parsed;
}

function extractJsonPayload(text) {
    if (!text || text.startsWith('{')) return text;

    // The documented envelope allows one thinking block, then drawing notes,
    // followed by exactly one terminal JSON code block.
    let remaining = text;
    if (remaining.startsWith('<thinking>')) remaining = consumeTaggedBlock(remaining, 'thinking');
    while (remaining.startsWith('<drawing>') || remaining.startsWith('<drawing_static>')) {
        const tag = remaining.startsWith('<drawing>') ? 'drawing' : 'drawing_static';
        remaining = consumeTaggedBlock(remaining, tag);
    }

    const opening = /^```json[ \t]*\r?\n/i.exec(remaining);
    if (!opening) throw new AsyncResultSchemaError('返回值必须是 JSON 对象或规定锚定块之后唯一的 JSON 代码块');
    const body = remaining.slice(opening[0].length);
    const closing = /^```[ \t]*(?:\r?\n|$)/m.exec(body);
    if (!closing) throw new AsyncResultSchemaError('JSON 代码块缺少结束标记');
    if (body.slice(closing.index + closing[0].length).trim()) {
        throw new AsyncResultSchemaError('JSON 代码块必须位于末尾，不能包含第二份结果或后续正文');
    }
    return body.slice(0, closing.index).trim();
}

function consumeTaggedBlock(text, tag) {
    const closing = `</${tag}>`;
    const end = text.indexOf(closing, tag.length + 2);
    if (end < 0) throw new AsyncResultSchemaError(`输出缺少 ${closing}`);
    return text.slice(end + closing.length).trimStart();
}

export function validateAsyncResultObject(input, {
    columns = [],
    segments = [],
} = {}) {
    if (!isPlainObject(input)) {
        throw new AsyncResultSchemaError('顶层必须是 JSON object');
    }
    assertKnownFields(input, RESULT_FIELDS, 'result');

    const tableUpdatesInput = getAsyncResultTableUpdates(input);
    if (!Array.isArray(tableUpdatesInput)) {
        throw new AsyncResultSchemaError(`${ASYNC_TOP_LEVEL_KEYS.tableUpdates} 必须是数组`);
    }

    const drawingsInput = getAsyncResultDrawings(input);
    if (!Array.isArray(drawingsInput)) {
        throw new AsyncResultSchemaError(`${ASYNC_TOP_LEVEL_KEYS.drawings} 必须是数组`);
    }

    const allowedSegmentIds = collectAllowedSegmentIds(segments);
    const tableUpdates = normalizeTableUpdates(tableUpdatesInput, { columns });
    const drawings = drawingsInput.map((drawing, index) => normalizeDrawing(drawing, index, { allowedSegmentIds }));

    return {
        [ASYNC_TOP_LEVEL_KEYS.tableUpdates]: tableUpdates,
        [ASYNC_TOP_LEVEL_KEYS.drawings]: drawings,
    };
}

function normalizeDrawing(drawing, index, { allowedSegmentIds }) {
    if (!isPlainObject(drawing)) {
        throw new AsyncResultSchemaError(`${createDrawingPath(index)} 必须是对象`);
    }
    assertKnownFields(drawing, DRAWING_FIELDS, createDrawingPath(index));

    const afterSegmentPath = createDrawingFieldPath(index, ASYNC_DRAWING_KEYS.afterSegmentId);
    let afterSegmentId;
    try {
        afterSegmentId = normalizeRequiredIdentifier(
            getAsyncDrawingAfterSegmentId(drawing),
            afterSegmentPath,
        );
    } catch (error) {
        if (error instanceof AsyncResultSchemaError) {
            throw new AsyncDrawingAnchorError(error.message);
        }
        throw error;
    }
    if (!allowedSegmentIds.has(afterSegmentId)) {
        throw new AsyncDrawingAnchorError(`${afterSegmentPath} 不属于当前请求 segments：${afterSegmentId}`);
    }

    const scenePath = createDrawingFieldPath(index, ASYNC_DRAWING_KEYS.sceneComposition);
    const sceneComposition = normalizeRequiredText(getAsyncDrawingSceneComposition(drawing), scenePath);
    if (!ALLOWED_SCENE_DIMENSION_PREFIXES.some(prefix => sceneComposition.startsWith(prefix))) {
        throw new AsyncResultSchemaError(`${scenePath} 缺少合法尺寸前缀`);
    }

    const matchedPrefix = ALLOWED_SCENE_DIMENSION_PREFIXES.find(prefix => sceneComposition.startsWith(prefix));
    if (!sceneComposition.slice(matchedPrefix.length).trim()) {
        throw new AsyncResultSchemaError(`${scenePath} 尺寸前缀后不能为空`);
    }

    const characters = getAsyncDrawingCharacters(drawing);
    if (!Array.isArray(characters)) {
        throw new AsyncResultSchemaError(`${createDrawingFieldPath(index, ASYNC_DRAWING_KEYS.characters)} 必须是数组`);
    }

    return {
        [ASYNC_DRAWING_KEYS.afterSegmentId]: afterSegmentId,
        [ASYNC_DRAWING_KEYS.sceneComposition]: sceneComposition,
        [ASYNC_DRAWING_KEYS.characters]: characters.map((character, characterIndex) => normalizeCharacter(character, index, characterIndex)),
    };
}

function collectAllowedSegmentIds(segments) {
    if (!Array.isArray(segments) || segments.length === 0) {
        throw new AsyncResultSchemaError('当前请求 segments 必须是非空数组');
    }

    const ids = new Set();
    for (let index = 0; index < segments.length; index++) {
        const segment = segments[index];
        if (!isPlainObject(segment)) {
            throw new AsyncResultSchemaError(`segments[${index}] 必须是对象`);
        }
        const id = normalizeRequiredIdentifier(getAsyncSegmentId(segment), `segments[${index}].id`);
        const text = getAsyncSegmentText(segment);
        if (typeof text !== 'string' || !text.trim()) {
            throw new AsyncResultSchemaError(`segments[${index}].text 必须是非空字符串`);
        }
        if (ids.has(id)) {
            throw new AsyncResultSchemaError(`segments[${index}].id 重复：${id}`);
        }
        ids.add(id);
    }
    return ids;
}

function normalizeRequiredIdentifier(value, path) {
    if (typeof value !== 'string') {
        throw new AsyncResultSchemaError(`${path} 必须是字符串`);
    }
    const normalized = value.trim();
    if (!normalized) {
        throw new AsyncResultSchemaError(`${path} 不能为空`);
    }
    if (normalized !== value) {
        throw new AsyncResultSchemaError(`${path} 不能包含首尾空白`);
    }
    return normalized;
}

function normalizeCharacter(character, drawingIndex, characterIndex) {
    if (!isPlainObject(character)) {
        throw new AsyncResultSchemaError(`${createCharacterPath(drawingIndex, characterIndex)} 必须是对象`);
    }
    assertKnownFields(character, CHARACTER_FIELDS, createCharacterPath(drawingIndex, characterIndex));

    const ucValue = getAsyncCharacterUc(character);
    return {
        [ASYNC_CHARACTER_KEYS.prompt]: normalizeRequiredText(getAsyncCharacterPrompt(character), createCharacterFieldPath(drawingIndex, characterIndex, ASYNC_CHARACTER_KEYS.prompt)),
        [ASYNC_CHARACTER_KEYS.uc]: ucValue === undefined
            ? ''
            : normalizeOptionalText(ucValue, createCharacterFieldPath(drawingIndex, characterIndex, ASYNC_CHARACTER_KEYS.uc)),
    };
}

function assertKnownFields(value, allowed, path) {
    for (const key of Object.keys(value)) {
        if (!allowed.has(key)) throw new AsyncResultSchemaError(`${path} 包含未知字段：${key}`);
    }
}

function normalizeTableUpdates(operations, { columns = [] } = {}) {
    try {
        return normalizeTableOperations(operations, {
            source: 'async.table_updates',
            path: ASYNC_TOP_LEVEL_KEYS.tableUpdates,
            columns,
            allowedTypes: ASYNC_TABLE_OPERATION_TYPES,
        });
    } catch (error) {
        if (error instanceof TableOperationError) {
            throw new AsyncResultSchemaError(error.message);
        }
        throw error;
    }
}

function normalizeRequiredText(value, path) {
    if (typeof value !== 'string') {
        throw new AsyncResultSchemaError(`${path} 必须是字符串`);
    }
    const normalized = normalizeProtocolText(value);
    if (!normalized.trim()) {
        throw new AsyncResultSchemaError(`${path} 不能为空`);
    }
    return normalized;
}

function normalizeOptionalText(value, path) {
    if (typeof value !== 'string') {
        throw new AsyncResultSchemaError(`${path} 必须是字符串`);
    }
    return normalizeProtocolText(value);
}

function normalizeProtocolText(value) {
    const normalized = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();

    for (const token of IMAGE_SYNTAX_RESERVED_TOKENS) {
        if (normalized.includes(token)) {
            throw new AsyncResultSchemaError(`绘图字段不能包含协议边界符：${token}`);
        }
    }

    for (const character of IMAGE_FIELD_RESERVED_CHARACTERS) {
        if (normalized.includes(character)) {
            throw new AsyncResultSchemaError(character === ';'
                ? '绘图字段不能包含分号'
                : `绘图字段不能包含字符：${character}`);
        }
    }

    return normalized;
}

function createDrawingPath(index) {
    return `${ASYNC_TOP_LEVEL_KEYS.drawings}[${index}]`;
}

function createDrawingFieldPath(index, fieldName) {
    return `${createDrawingPath(index)}.${fieldName}`;
}

function createCharacterPath(drawingIndex, characterIndex) {
    return `${createDrawingFieldPath(drawingIndex, ASYNC_DRAWING_KEYS.characters)}[${characterIndex}]`;
}

function createCharacterFieldPath(drawingIndex, characterIndex, fieldName) {
    return `${createCharacterPath(drawingIndex, characterIndex)}.${fieldName}`;
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
