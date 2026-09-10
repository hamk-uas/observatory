import { defaultDevice, init, numpy as np } from '@hamk-uas/jax-js-nonconsuming';
import type { NdBackendArray, NdDType, NdTypedArray } from './types.js';

let ready: Promise<void> | undefined;

/** Starts the jax-js wasm backend once and selects it as the default device. */
export function ensureArrayBackend(): Promise<void> {
    ready ??= (async () => {
        // jax-js 0.12 tests `instanceof Float16Array` unguarded; Node 22 and older browsers lack it.
        (globalThis as { Float16Array?: unknown }).Float16Array ??= class Float16Array {};
        const devices: string[] = await init();
        if (!devices.includes('wasm')) throw new Error('jax-js wasm backend is unavailable');
        defaultDevice('wasm');
    })();
    return ready;
}

/** Wraps a flat row-major typed array as a backend array of the given shape. */
export async function createBackendArray(buffer: NdTypedArray, shape: readonly number[], dtype: NdDType): Promise<NdBackendArray> {
    await ensureArrayBackend();
    const flat = np.array(buffer, { dtype: dtype === 'float64' ? np.float64 : np.float32 });
    try {
        return flat.reshape([...shape]) as NdBackendArray;
    } finally {
        flat.dispose();
    }
}
