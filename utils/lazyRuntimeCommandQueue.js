/**
 * Serializes commands that depend on a lazily imported runtime.
 *
 * Reset advances an epoch immediately: commands waiting for an import from an
 * older generation become no-ops when it resolves, while a new generation can
 * start its own chain without waiting for stale work. A failed command ends its
 * epoch; only reset starts a fresh generation, never an implicit retry.
 *
 * @module core/lazyRuntimeCommandQueue
 */

export function createLazyRuntimeCommandQueue({
    loadRuntime,
    onError = error => console.error('[MemoryTable] lazy runtime command failed:', error),
} = {}) {
    if (typeof loadRuntime !== 'function') {
        throw new TypeError('createLazyRuntimeCommandQueue requires loadRuntime');
    }

    let epoch = 0;
    let failed = false;
    let commandChain = Promise.resolve();
    const latestCommands = new Map();

    function reset() {
        epoch++;
        failed = false;
        for (const record of latestCommands.values()) record.resolve(undefined);
        latestCommands.clear();
        commandChain = Promise.resolve();
        return epoch;
    }

    function enqueue(command) {
        return appendCommand(command);
    }

    /**
     * Coalesces cumulative commands that share one semantic owner. While the
     * optional runtime is still loading, only the newest command for that key
     * is retained. All callers settle after that newest state is applied.
     */
    function enqueueLatest(key, command) {
        if (failed || typeof command !== 'function') return whenIdle();

        const commandEpoch = epoch;
        const existing = latestCommands.get(key);
        if (existing?.epoch === commandEpoch) {
            existing.command = command;
            existing.version++;
            return existing.completion;
        }

        let resolveCompletion;
        const completion = new Promise(resolve => { resolveCompletion = resolve; });
        const record = {
            epoch: commandEpoch,
            command,
            version: 1,
            scheduled: false,
            completion,
            resolve: resolveCompletion,
        };
        latestCommands.set(key, record);
        scheduleLatest(key, record);
        return completion;
    }

    function appendCommand(command) {
        if (failed || typeof command !== 'function') return commandChain;
        const commandEpoch = epoch;
        const run = commandChain
            .then(() => commandEpoch === epoch && !failed ? loadRuntime() : undefined)
            .then(runtime => {
                if (commandEpoch !== epoch || failed) return undefined;
                return command(runtime, {
                    epoch: commandEpoch,
                    isCurrent: () => commandEpoch === epoch,
                });
            });
        commandChain = run.catch(error => {
            if (commandEpoch === epoch && !failed) {
                failed = true;
                onError(error);
            }
        });
        return commandChain;
    }

    function scheduleLatest(key, record) {
        if (
            record.scheduled
            || record.epoch !== epoch
            || latestCommands.get(key) !== record
        ) {
            return;
        }

        record.scheduled = true;
        let started = false;
        const scheduled = appendCommand(async (runtime, context) => {
            started = true;
            record.scheduled = false;
            if (record.epoch !== epoch || latestCommands.get(key) !== record) return undefined;

            const version = record.version;
            const command = record.command;
            const result = await command(runtime, context);

            if (record.epoch !== epoch || latestCommands.get(key) !== record) {
                record.resolve(undefined);
            } else if (record.version !== version) {
                scheduleLatest(key, record);
            } else {
                latestCommands.delete(key);
                record.resolve(result);
            }

            return result;
        });

        void scheduled.then(() => {
            // Failure reporting settles before coalesced callers resume. This
            // covers both import failures and exceptions from a started command.
            if ((!started || failed) && record.epoch === epoch && latestCommands.get(key) === record) {
                record.scheduled = false;
                latestCommands.delete(key);
                record.resolve(undefined);
            }
        });
    }

    async function whenIdle() {
        while (true) {
            const observedChain = commandChain;
            const pendingLatest = [...latestCommands.values()].map(record => record.completion);
            await Promise.all([observedChain, ...pendingLatest]);
            if (observedChain === commandChain && latestCommands.size === 0) return;
        }
    }

    return Object.freeze({
        enqueue,
        enqueueLatest,
        reset,
        whenIdle,
        getEpoch: () => epoch,
    });
}
