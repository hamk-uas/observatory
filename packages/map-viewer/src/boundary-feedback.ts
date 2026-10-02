import { onBeforeUnmount, ref } from 'vue';
import type { TimeRange } from './time-range';

export function useBoundaryFeedback() {
  const pulses = ref<[number, number]>([0, 0]);
  let blocked = [false, false];
  let idle: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    clearTimeout(idle);
    blocked = [false, false];
  }
  function check(attempt: TimeRange, bounds: TimeRange) {
    const next = [Math.round(attempt[0]) < bounds[0], Math.round(attempt[1]) > bounds[1]];
    for (const index of [0, 1] as const) {
      if (next[index] && !blocked[index]) pulses.value[index]++;
    }
    blocked = next;
    // Wheel bursts and continued pressure should finish their two pulses, not restart each frame.
    clearTimeout(idle);
    idle = setTimeout(reset, 800);
  }
  onBeforeUnmount(() => clearTimeout(idle));
  return { pulses, check, reset };
}
