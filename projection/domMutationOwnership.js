/**
 * MemoryTable synchronous DOM mutation transaction boundary.
 *
 * The observer-owned controller drains the exact MutationRecords produced by
 * one synchronous write. Transactions must never cross a Promise/await boundary.
 *
 * @module core/domMutationOwnership
 */

let mutationTransactionController = null;

export function configureDomMutationTransactionController(controller = null) {
    if (
        controller
        && typeof controller.begin === 'function'
        && typeof controller.end === 'function'
    ) {
        mutationTransactionController = controller;
    } else {
        mutationTransactionController = null;
    }
}

export function withMemoryTableOwnedDomMutation(root, callback) {
    if (typeof callback !== 'function') return undefined;

    const controller = mutationTransactionController;
    const token = controller?.begin(root) ?? null;

    try {
        const result = callback();
        if (result && typeof result.then === 'function') {
            throw new TypeError('MemoryTable DOM mutation transaction must be synchronous');
        }
        return result;
    } finally {
        controller?.end(token);
    }
}
