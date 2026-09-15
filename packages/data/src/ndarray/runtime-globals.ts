// jax-js looks these up when its modules evaluate, so this must be imported before it.
// Firefox < 141 has no Symbol.dispose/DisposableStack, and Node 22 has no Float16Array.
const globals = globalThis as Record<string, unknown>;
const symbols = Symbol as unknown as Record<string, symbol | undefined>;

symbols.dispose ??= Symbol.for('Symbol.dispose');
symbols.asyncDispose ??= Symbol.for('Symbol.asyncDispose');
globals.Float16Array ??= class Float16Array {};

class DisposableStackPolyfill {
    #disposers: Array<() => void> = [];
    #disposed = false;

    get disposed(): boolean {
        return this.#disposed;
    }

    use<T>(value: T): T {
        if (value === null || value === undefined) return value;
        const dispose = (value as Record<symbol, unknown>)[symbols.dispose!];
        if (typeof dispose !== 'function') throw new TypeError('Object is not disposable');
        this.#disposers.push(() => (dispose as () => void).call(value));
        return value;
    }

    adopt<T>(value: T, onDispose: (value: T) => void): T {
        this.#disposers.push(() => onDispose(value));
        return value;
    }

    defer(onDispose: () => void): void {
        this.#disposers.push(onDispose);
    }

    move(): DisposableStackPolyfill {
        const moved = new DisposableStackPolyfill();
        moved.#disposers = this.#disposers;
        this.#disposers = [];
        this.#disposed = true;
        return moved;
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        const disposers = this.#disposers;
        this.#disposers = [];
        // Dispose in reverse order, and keep going if one throws.
        let failure: { error: unknown } | undefined;
        for (let index = disposers.length - 1; index >= 0; index--) {
            try {
                disposers[index]!();
            } catch (error) {
                failure = { error };
            }
        }
        if (failure) throw failure.error;
    }
}

// Assigned through the polyfilled symbol: the package's TS lib predates Symbol.dispose.
(DisposableStackPolyfill.prototype as unknown as Record<symbol, () => void>)[symbols.dispose!] =
    function (this: DisposableStackPolyfill): void {
        this.dispose();
    };

globals.DisposableStack ??= DisposableStackPolyfill;
