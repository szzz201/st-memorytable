/** Yield between semantic work units; callers publish only the completed result. */
export class SupersededTaskError extends Error {
    constructor() { super('处理所属上下文已改变'); this.name = 'SupersededTaskError'; }
}

export async function runCooperatively(iterator, {
    isCurrent = () => true, budgetMs = 8,
    now = () => performance.now(), yieldTask = () => new Promise(resolve => setTimeout(resolve, 0)),
} = {}) {
    let deadline = now() + budgetMs;
    if (!isCurrent()) throw new SupersededTaskError();
    while (true) {
        const step = iterator.next();
        if (step.done) {
            if (!isCurrent()) throw new SupersededTaskError();
            return step.value;
        }
        if (now() >= deadline) {
            await yieldTask();
            if (!isCurrent()) throw new SupersededTaskError();
            deadline = now() + budgetMs;
        }
    }
}
