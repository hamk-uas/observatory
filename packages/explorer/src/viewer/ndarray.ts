/** Loads the array module (h5wasm, geotiff, jax-js) once, on first use, keeping it out of the initial bundle. */
export function ndarray(): Promise<typeof import('@observatory/data/ndarray')> {
  return (module ??= import('@observatory/data/ndarray'));
}

let module: Promise<typeof import('@observatory/data/ndarray')> | undefined;
