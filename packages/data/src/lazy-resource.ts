export class LazyResource<T> {
    #promise?: Promise<T>;
    #loaded = false;

    constructor(private readonly loader: () => Promise<T>) {}

    get loaded() { return this.#loaded; }
    get loading() { return this.#promise !== undefined && !this.#loaded; }

    get(): Promise<T> {
        this.#promise ??= Promise.resolve().then(this.loader).then(value => {
            this.#loaded = true;
            return value;
        }, error => {
            this.#promise = undefined;
            throw error;
        });
        return this.#promise;
    }

    /** Forgets the cached value so the next `get()` reloads; returns the pending or settled promise, if any. */
    reset(): Promise<T> | undefined {
        const promise = this.#promise;
        this.#promise = undefined;
        this.#loaded = false;
        return promise;
    }
}