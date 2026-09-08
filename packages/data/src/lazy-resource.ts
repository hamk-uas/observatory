export class LazyResource<T> {
    #promise?: Promise<T>;
    #loaded = false;

    constructor(private readonly loader: () => Promise<T>) {}

    get loaded() { return this.#loaded; }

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
}