/**
 * Parse the tableEdit call grammar once, without executing JavaScript.
 * Names and string cells share the same quote/escape rules. Only flat data
 * objects, scalar values and the three table operations belong to this grammar.
 */
import { MODEL_VISIBLE_TABLE_OPERATION_TYPES } from './tableOperationModel.js';

export const TABLE_EDIT_START = '<tableEdit>';
const TABLE_EDIT_END = '</tableEdit>';

const COLUMN_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
const ESCAPES = { '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

export function extractTableEditTags(text) {
    return extractTableEditBlocks(text).map(block => block.content);
}

/** Recognize command boundaries incrementally; argument validation stays in the reader. */
export function createTableEditBoundaryState() {
    return { phase: 'command', operation: '', quote: '', escaped: false, hasCommand: false, closingIndex: 0 };
}

export function consumeTableEditBoundaryChar(state, char) {
    if (state.phase === 'arguments') {
        if (state.quote) {
            if (char.charCodeAt(0) < 32) return 'invalid';
            if (state.escaped) state.escaped = false;
            else if (char === '\\') state.escaped = true;
            else if (char === state.quote) state.quote = '';
        } else if (char === '"' || char === "'") {
            state.quote = char;
        } else if (char === ')') {
            state.hasCommand = true;
            state.phase = 'after-command';
            state.operation = '';
        } else if (char === '<' || char === '(') {
            return 'invalid';
        }
        return 'pending';
    }

    if (state.phase === 'closing') {
        if (char !== TABLE_EDIT_END[state.closingIndex]) return 'invalid';
        state.closingIndex++;
        return state.closingIndex === TABLE_EDIT_END.length ? 'complete' : 'pending';
    }

    if (state.phase === 'open-parenthesis') {
        if (/\s/.test(char)) return 'pending';
        if (char !== '(') return 'invalid';
        state.phase = 'arguments';
        return 'pending';
    }

    if (state.phase === 'after-command') {
        if (/\s/.test(char)) return 'pending';
        state.phase = 'command';
        if (char === ';') return 'pending';
    }

    if (!state.operation) {
        if (/\s/.test(char)) return 'pending';
        if (char === '<' && state.hasCommand) {
            state.phase = 'closing';
            state.closingIndex = 1;
            return 'pending';
        }
    }
    state.operation += char;
    if (!MODEL_VISIBLE_TABLE_OPERATION_TYPES.some(operation => operation.startsWith(state.operation))) return 'invalid';
    if (MODEL_VISIBLE_TABLE_OPERATION_TYPES.includes(state.operation)) state.phase = 'open-parenthesis';
    return 'pending';
}

/** Invalid candidates relinquish their opener so later blocks remain independently recognizable. */
export function extractTableEditBlocks(text) {
    const blocks = [];
    let boundary = null;
    let start = 0;
    for (let index = 0; index < text.length; index++) {
        if (boundary) {
            const status = consumeTableEditBoundaryChar(boundary, text[index]);
            if (status === 'pending') continue;
            boundary = null;
            if (status === 'complete') {
                const end = index + 1;
                blocks.push({ start, end, content: text.slice(start + TABLE_EDIT_START.length, end - TABLE_EDIT_END.length) });
                continue;
            }
        }
        const candidateStart = index + 1 - TABLE_EDIT_START.length;
        if (candidateStart >= 0 && text.startsWith(TABLE_EDIT_START, candidateStart)) {
            start = candidateStart;
            boundary = createTableEditBoundaryState();
        }
    }
    return blocks;
}

export function parseInstructions(tagContents) {
    return tagContents.flatMap(content => new TableEditReader(content).read());
}

class TableEditReader {
    constructor(source) {
        this.source = source;
        this.index = 0;
    }

    fail(message) {
        throw Object.assign(new SyntaxError('tableEdit 指令语法错误（位置 ' + (this.index + 1) + '）：' + message), {
            code: 'TABLE_EDIT_SYNTAX_INVALID',
            offset: this.index,
        });
    }

    space() {
        while (this.index < this.source.length && /\s/.test(this.source[this.index])) this.index++;
    }

    take(token) {
        this.space();
        if (!this.source.startsWith(token, this.index)) return false;
        this.index += token.length;
        return true;
    }

    expect(token) {
        if (!this.take(token)) this.fail('应为 ' + token);
    }

    string() {
        this.space();
        const quote = this.source[this.index++];
        if (quote !== '"' && quote !== "'") this.fail('字符串必须使用引号');
        let value = '';
        while (this.index < this.source.length) {
            const char = this.source[this.index++];
            if (char === quote) return value;
            if (char.charCodeAt(0) < 32) this.fail('字符串中的换行和控制字符必须转义');
            if (char !== '\\') {
                value += char;
                continue;
            }
            const escape = this.source[this.index++];
            if (escape === 'u') {
                const hex = this.source.slice(this.index, this.index + 4);
                if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('无效 Unicode 转义');
                value += String.fromCharCode(Number.parseInt(hex, 16));
                this.index += 4;
            } else if (Object.hasOwn(ESCAPES, escape)) {
                value += ESCAPES[escape];
            } else {
                this.fail('无效字符串转义');
            }
        }
        this.fail('字符串缺少结束引号');
    }

    identifier() {
        this.space();
        const match = /^[A-Za-z][A-Za-z0-9_]*/.exec(this.source.slice(this.index));
        if (!match) this.fail('缺少有效标识符');
        this.index += match[0].length;
        return match[0];
    }

    scalar() {
        this.space();
        if (this.source[this.index] === '"' || this.source[this.index] === "'") return this.string();
        const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(this.source.slice(this.index));
        if (!match) this.fail('单元格值必须是字符串、数字、布尔值或 null');
        this.index += match[0].length;
        const value = JSON.parse(match[0]);
        if (typeof value === 'number' && !Number.isFinite(value)) this.fail('数字超出有限范围');
        return value;
    }

    data() {
        this.expect('{');
        const data = {};
        if (this.take('}')) return data;
        do {
            this.space();
            const char = this.source[this.index];
            const key = char === '"' || char === "'" ? this.string() : this.identifier();
            if (!COLUMN_KEY.test(key)) this.fail('列必须使用稳定列标识');
            if (Object.hasOwn(data, key)) this.fail('重复列标识：' + key);
            this.expect(':');
            data[key] = this.scalar();
            if (this.take('}')) return data;
            this.expect(',');
        } while (!this.take('}'));
        return data;
    }

    read() {
        const instructions = [];
        while (true) {
            this.space();
            if (this.index === this.source.length) break;
            const type = this.identifier();
            if (!MODEL_VISIBLE_TABLE_OPERATION_TYPES.includes(type)) this.fail('未知操作：' + type);
            this.expect('(');
            const instruction = { type };
            if (type !== 'insertRow') {
                instruction.name = this.string();
                if (!instruction.name.trim()) this.fail('人物名称不能为空');
                if (type === 'updateRowByName') this.expect(',');
            }
            if (type !== 'deleteRowByName') instruction.data = this.data();
            this.take(',');
            this.expect(')');
            this.take(';');
            instructions.push(instruction);
        }
        return instructions;
    }
}
