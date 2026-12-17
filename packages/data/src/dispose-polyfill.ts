/**
 * Explicit Resource Management (`Symbol.dispose`, `Symbol.asyncDispose`, `SuppressedError`, `DisposableStack`,
 * `AsyncDisposableStack`) and `Float16Array` polyfill for Safari/WebKit, Firefox < 141, and Node 22.
 *
 * Must remain a zero-import leaf module so bundlers (tsup, Rollup, Vite) and ES module loaders evaluate it strictly
 * before dependencies such as `@hamk-uas/jax-js-nonconsuming`, `dlm-js`, and `h5wasm` define `[Symbol.dispose]` methods.
 *
 * @module
 */
const globals = globalThis as Record<string, unknown>;
const symbols = Symbol as unknown as Record<string, symbol | undefined>;

function ensureSymbol(name: 'dispose' | 'asyncDispose', registryKey: string): symbol {
  const existing = symbols[name];
  if (typeof existing === 'symbol') return existing;
  const created = Symbol.for(registryKey);
  try {
    Object.defineProperty(Symbol, name, {
      value: created,
      writable: false,
      enumerable: false,
      configurable: true,
    });
  } catch {
    symbols[name] = created;
  }
  return symbols[name] ?? created;
}

const disposeSymbol = ensureSymbol('dispose', 'Symbol.dispose');
const asyncDisposeSymbol = ensureSymbol('asyncDispose', 'Symbol.asyncDispose');

globals.Float16Array ??= class Float16Array {};

type SuppressedErrorCtor = new (error: unknown, suppressed: unknown, message?: string) => Error & {
  error: unknown;
  suppressed: unknown;
};

if (typeof globals.SuppressedError !== 'function') {
  class SuppressedErrorPolyfill extends Error {
    error: unknown;
    suppressed: unknown;
    constructor(error: unknown, suppressed: unknown, message = 'An error was suppressed during disposal.') {
      super(message);
      this.name = 'SuppressedError';
      this.error = error;
      this.suppressed = suppressed;
    }
  }
  globals.SuppressedError = SuppressedErrorPolyfill;
}

const makeSuppressed = (error: unknown, suppressed: unknown): Error =>
  new (globals.SuppressedError as SuppressedErrorCtor)(error, suppressed, 'An error was suppressed during disposal.');

class DisposableStackPolyfill {
  #disposers: Array<() => void> = [];
  #disposed = false;

  get disposed(): boolean {
    return this.#disposed;
  }

  use<T>(value: T): T {
    if (this.#disposed) throw new ReferenceError('DisposableStack is already disposed');
    if (value === null || value === undefined) return value;
    const method = (value as Record<symbol, unknown>)[disposeSymbol];
    if (typeof method !== 'function') throw new TypeError('Object is not disposable');
    this.#disposers.push(() => (method as () => void).call(value));
    return value;
  }

  adopt<T>(value: T, onDispose: (value: T) => void): T {
    if (this.#disposed) throw new ReferenceError('DisposableStack is already disposed');
    if (typeof onDispose !== 'function') throw new TypeError('onDispose must be a function');
    this.#disposers.push(() => onDispose(value));
    return value;
  }

  defer(onDispose: () => void): void {
    if (this.#disposed) throw new ReferenceError('DisposableStack is already disposed');
    if (typeof onDispose !== 'function') throw new TypeError('onDispose must be a function');
    this.#disposers.push(onDispose);
  }

  move(): DisposableStackPolyfill {
    if (this.#disposed) throw new ReferenceError('DisposableStack is already disposed');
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
    let hasError = false;
    let accumulatedError: unknown;
    for (let index = disposers.length - 1; index >= 0; index--) {
      try {
        disposers[index]!();
      } catch (err) {
        accumulatedError = hasError ? makeSuppressed(err, accumulatedError) : err;
        hasError = true;
      }
    }
    if (hasError) throw accumulatedError;
  }
}

(DisposableStackPolyfill.prototype as unknown as Record<symbol, () => void>)[disposeSymbol] =
  function (this: DisposableStackPolyfill): void {
    this.dispose();
  };

class AsyncDisposableStackPolyfill {
  #disposers: Array<() => void | PromiseLike<void>> = [];
  #disposed = false;

  get disposed(): boolean {
    return this.#disposed;
  }

  use<T>(value: T): T {
    if (this.#disposed) throw new ReferenceError('AsyncDisposableStack is already disposed');
    if (value === null || value === undefined) return value;
    const record = value as Record<symbol, unknown>;
    const asyncMethod = record[asyncDisposeSymbol];
    if (typeof asyncMethod === 'function') {
      this.#disposers.push(async () => { await (asyncMethod as () => unknown).call(value); });
      return value;
    }
    const syncMethod = record[disposeSymbol];
    if (typeof syncMethod === 'function') {
      this.#disposers.push(async () => { (syncMethod as () => void).call(value); });
      return value;
    }
    throw new TypeError('Object is not async disposable');
  }

  adopt<T>(value: T, onDisposeAsync: (value: T) => void | PromiseLike<void>): T {
    if (this.#disposed) throw new ReferenceError('AsyncDisposableStack is already disposed');
    if (typeof onDisposeAsync !== 'function') throw new TypeError('onDisposeAsync must be a function');
    this.#disposers.push(() => onDisposeAsync(value));
    return value;
  }

  defer(onDisposeAsync: () => void | PromiseLike<void>): void {
    if (this.#disposed) throw new ReferenceError('AsyncDisposableStack is already disposed');
    if (typeof onDisposeAsync !== 'function') throw new TypeError('onDisposeAsync must be a function');
    this.#disposers.push(onDisposeAsync);
  }

  move(): AsyncDisposableStackPolyfill {
    if (this.#disposed) throw new ReferenceError('AsyncDisposableStack is already disposed');
    const moved = new AsyncDisposableStackPolyfill();
    moved.#disposers = this.#disposers;
    this.#disposers = [];
    this.#disposed = true;
    return moved;
  }

  async disposeAsync(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const disposers = this.#disposers;
    this.#disposers = [];
    let hasError = false;
    let accumulatedError: unknown;
    for (let index = disposers.length - 1; index >= 0; index--) {
      try {
        await disposers[index]!();
      } catch (err) {
        accumulatedError = hasError ? makeSuppressed(err, accumulatedError) : err;
        hasError = true;
      }
    }
    if (hasError) throw accumulatedError;
  }
}

(AsyncDisposableStackPolyfill.prototype as unknown as Record<symbol, () => Promise<void>>)[asyncDisposeSymbol] =
  function (this: AsyncDisposableStackPolyfill): Promise<void> {
    return this.disposeAsync();
  };

globals.DisposableStack ??= DisposableStackPolyfill;
globals.AsyncDisposableStack ??= AsyncDisposableStackPolyfill;

export { disposeSymbol, asyncDisposeSymbol };
