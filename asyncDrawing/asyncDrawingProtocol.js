/** Async drawing JSON request and response protocol. */

import { MODEL_VISIBLE_TABLE_OPERATION_TYPES } from '../table/model/tableOperationModel.js';

export const ASYNC_TOP_LEVEL_KEYS = Object.freeze({
    tableUpdates: 'table_updates',
    drawings: 'drawings',
});

export const ASYNC_REQUEST_KEYS = Object.freeze({
    segments: 'segments',
    currentTableState: 'current_table_state',
});

export const ASYNC_SEGMENT_KEYS = Object.freeze({
    id: 'id',
    text: 'text',
});

export const ASYNC_DRAWING_KEYS = Object.freeze({
    afterSegmentId: 'after_segment_id',
    sceneComposition: 'scene_composition',
    characters: 'characters',
});

export const ASYNC_CHARACTER_KEYS = Object.freeze({
    prompt: 'prompt',
    uc: 'uc',
});

export const ASYNC_TABLE_OPERATION_TYPES = MODEL_VISIBLE_TABLE_OPERATION_TYPES;

export function getAsyncResultTableUpdates(result) {
    return result?.[ASYNC_TOP_LEVEL_KEYS.tableUpdates];
}

export function getAsyncSegmentId(segment) {
    return segment?.[ASYNC_SEGMENT_KEYS.id];
}

export function getAsyncSegmentText(segment) {
    return segment?.[ASYNC_SEGMENT_KEYS.text];
}

export function getAsyncResultDrawings(result) {
    return result?.[ASYNC_TOP_LEVEL_KEYS.drawings];
}

export function getAsyncDrawingAfterSegmentId(drawing) {
    return drawing?.[ASYNC_DRAWING_KEYS.afterSegmentId];
}

export function getAsyncDrawingSceneComposition(drawing) {
    return drawing?.[ASYNC_DRAWING_KEYS.sceneComposition];
}

export function getAsyncDrawingCharacters(drawing) {
    return drawing?.[ASYNC_DRAWING_KEYS.characters];
}

export function getAsyncCharacterPrompt(character) {
    return character?.[ASYNC_CHARACTER_KEYS.prompt];
}

export function getAsyncCharacterUc(character) {
    return character?.[ASYNC_CHARACTER_KEYS.uc];
}
