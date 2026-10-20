export class LazyResource<T> {
    #promise?: Promise<T>;
    #loaded = false;

    constructor(private readonly loader: () => Promise<T>) {}

    get loaded() { return this.#loaded; }
    get loading() { return this.#promise !== undefined && !this.#loaded; }

    get(): Promise<T> {
        if (!this.#promise) {
            const current = Promise.resolve().then(this.loader).then(value => {
                if (this.#promise === current) this.#loaded = true;
                return value;
            }, error => {
                if (this.#promise === current) this.#promise = undefined;
                throw error;
            });
            this.#promise = current;
        }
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