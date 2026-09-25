import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import type uPlot from 'uplot';
import TimeSeriesChart from '../src/components/TimeSeriesChart.vue';

const plots = vi.hoisted(() => [] as uPlot[]);
vi.mock('uplot', () => ({ default: class {
  static tzDate(date: Date) { return date; }
  scales = { x: { min: 0, max: 1 } };
  cursor = { left: -10, idx: 0 };
  pending = false;
  constructor(readonly options: uPlot.Options) { plots.push(this as unknown as uPlot); }
  flush() { if (this.pending) { this.pending = false; this.options.hooks?.setScale?.forEach(hook => hook(this as unknown as uPlot, 'x')); } }
  batch(callback: (plot: unknown) => void) { callback(this); this.flush(); }
  setScale(_key: string, scale: { min: number; max: number }) { this.scales.x = scale; this.pending = true; queueMicrotask(() => this.flush()); }
  setCursor(cursor: { left: number }, fire = true) { this.cursor.left = cursor.left; if (fire) this.options.hooks?.setCursor?.forEach(hook => hook(this as unknown as uPlot)); }
  posToVal(position: number) { return this.scales.x.min + position; }
  valToPos(value: number) { return value - this.scales.x.min; }
  valToIdx() { return 0; }
  setData() {}
  setSize() {}
  destroy() {}
} }));
afterEach(() => { plots.length = 0; vi.unstubAllGlobals(); });

it('preserves the initial range through deferred scale hooks and synchronizes user zoom and cursors', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const initial = [Date.UTC(2020, 0, 1), Date.UTC(2020, 3, 1)] as const;
  const wrapper = mount(defineComponent({
    components: { TimeSeriesChart },
    setup() {
      return { range: ref(initial), bounds: initial, cursor: ref<number>(), chunks: [{ id: 'sample', start: initial[0], end: initial[1],
        time: new Float64Array([initial[0]]), values: new Map([['flux', new Float64Array([1])]]), related: new Map() }] };
    },
    template: '<TimeSeriesChart v-for="index in 2" :key="index" v-model:range="range" v-model:cursor-time="cursor" :bounds="bounds" :chunks="chunks" :variable="{ name: \'flux\' }" />',
  }));
  try {
    await flushPromises();
    expect(plots).toHaveLength(2);
    for (const chart of wrapper.findAll('.series-chart')) expect(chart.attributes('data-range-end')).toBe(String(initial[1]));
    plots[0]!.setScale('x', { min: initial[0] / 1000 + 86400, max: initial[1] / 1000 - 86400 });
    await flushPromises();
    expect(plots[1]!.scales.x!.min).toBe(initial[0] / 1000 + 86400);
    expect(plots[1]!.scales.x!.max).toBe(initial[1] / 1000 - 86400);
    plots[0]!.setCursor({ left: 100, top: 50 });
    await flushPromises();
    const charts = wrapper.findAll('.series-chart');
    expect(charts[0]!.attributes('data-cursor-time')).toBe(String(initial[0] + 86500000));
    expect(charts[1]!.attributes('data-cursor-time')).toBe(charts[0]!.attributes('data-cursor-time'));
  } finally { wrapper.unmount(); }
});