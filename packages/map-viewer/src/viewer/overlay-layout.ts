import { computed, defineComponent, provide, type ComputedRef, type InjectionKey } from 'vue';

export const overlayRegions = ['top', 'left', 'charts', 'charts-right', 'right', 'bottom', 'below'] as const;
export const overlayAlignments = ['start', 'center', 'end'] as const;
export type OverlayRegion = typeof overlayRegions[number];
export type OverlayAlignment = typeof overlayAlignments[number];
export interface OverlayPlacement {
  region: OverlayRegion;
  alignment: OverlayAlignment;
}
export interface OverlayItem extends OverlayPlacement {
  id: string;
  label: string;
  kind?: 'control' | 'chart';
  /** Participates in layout without a drag handle or user-controlled placement. */
  fixed?: boolean;
  grow?: boolean;
  minWidth?: string;
  maxWidth?: string;
  maxHeight?: string;
  /** Lets the item shrink vertically down to this height; its group then shrinks, scrolls or goes side by side before the map grows. */
  minHeight?: string;
  order?: number;
}
export function resolveOverlayCrossAlignment(region: OverlayRegion): 'auto' | 'flex-start' | 'flex-end' {
  if (region === 'charts' || region === 'charts-right' || region === 'below') return 'auto';
  return region === 'top' || region === 'left' ? 'flex-start' : 'flex-end';
}

const controlRegions = overlayRegions.filter(region => region !== 'charts' && region !== 'charts-right' && region !== 'below');
const chartRegions: readonly OverlayRegion[] = ['charts', 'charts-right', 'below'];

export function allowedOverlayRegions(item: Pick<OverlayItem, 'kind'>): readonly OverlayRegion[] {
  return item.kind === 'chart' ? chartRegions : controlRegions;
}

export interface LayoutRect { left: number; top: number; width: number; height: number }
export function centeredGroupSpacing(column: LayoutRect, centerHeight: number, startHeight: number | undefined, endHeight: number | undefined, gap: number, centerY: number): [number, number] {
  const before = startHeight === undefined ? 0 : startHeight + gap;
  const after = endHeight === undefined ? 0 : endHeight + gap;
  const free = Math.max(0, column.height - before - centerHeight - after);
  const leading = Math.max(0, Math.min(free, centerY - column.top - before - centerHeight / 2));
  return [leading, free - leading];
}
/**
 * How far a chart column may extend up and down beyond the middle row: into the top and bottom rows wherever no
 * control there overlaps the column horizontally, keeping a gap from the controls that do and staying within the
 * board's content box.
 */
export function chartColumnExtension(column: Pick<LayoutRect, 'left' | 'width'>, middle: Pick<LayoutRect, 'top' | 'height'>,
  board: { top: number; bottom: number }, topControls: readonly LayoutRect[], bottomControls: readonly LayoutRect[], gap: number): [number, number] {
  return columnExtension([{ extents: [column], height: middle.height, align: 'center' }], middle, board, topControls, bottomControls, gap);
}
export interface ColumnGroup { extents: readonly Pick<LayoutRect, 'left' | 'width'>[]; height: number; align: 'start' | 'center' | 'end' }
/**
 * Like `chartColumnExtension` for a column of stacked groups (top to bottom). Only a top-aligned first group moves into
 * the top row and a bottom-aligned last group into the bottom row, so those are checked by their own items' extents;
 * the other groups must stay clear of the same rows given the outer group's height. Otherwise all items count.
 */
export function columnExtension(groups: readonly ColumnGroup[], middle: Pick<LayoutRect, 'top' | 'height'>,
  board: { top: number; bottom: number }, topControls: readonly LayoutRect[], bottomControls: readonly LayoutRect[], gap: number): [number, number] {
  const overlaps = (control: LayoutRect, extents: readonly Pick<LayoutRect, 'left' | 'width'>[]) => control.width > 0 && control.height > 0
    && extents.some(extent => control.left < extent.left + extent.width && control.left + control.width > extent.left);
  const upper = (extents: readonly Pick<LayoutRect, 'left' | 'width'>[]) => Math.max(board.top, ...topControls.filter(control => overlaps(control, extents)).map(control => control.top + control.height + gap));
  const lower = (extents: readonly Pick<LayoutRect, 'left' | 'width'>[]) => Math.min(board.bottom, ...bottomControls.filter(control => overlaps(control, extents)).map(control => control.top - gap));
  const bottom = middle.top + middle.height;
  const all = groups.flatMap(group => group.extents);
  const first = groups[0], last = groups.at(-1);
  let up = middle.top - upper(all), down = lower(all) - bottom;
  if (first && first.align === 'start') {
    const rest = groups.slice(1).flatMap(group => group.extents);
    up = Math.min(middle.top - upper(first.extents), rest.length ? middle.top - upper(rest) + first.height + gap : Infinity);
  }
  if (last && last.align === 'end') {
    const rest = groups.slice(0, -1).flatMap(group => group.extents);
    down = Math.min(lower(last.extents) - bottom, rest.length ? lower(rest) + last.height + gap - bottom : Infinity);
  }
  return [Math.max(0, up), Math.max(0, down)];
}
export interface OverlayNeighbor extends OverlayPlacement {
  id: string;
  bounds: LayoutRect;
}
export interface OverlayInsertion { id: string; after: boolean }

export function findOverlayInsertion(neighbors: OverlayNeighbor[], x: number, y: number): OverlayInsertion | undefined {
  let nearest: OverlayNeighbor | undefined;
  let distance = 12 ** 2;
  for (const neighbor of neighbors) {
    const bounds = neighbor.bounds;
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    const horizontalGap = Math.max(bounds.left - x, 0, x - bounds.left - bounds.width);
    const verticalGap = Math.max(bounds.top - y, 0, y - bounds.top - bounds.height);
    const nextDistance = horizontalGap ** 2 + verticalGap ** 2;
    if (nextDistance <= distance) { nearest = neighbor; distance = nextDistance; }
  }
  if (!nearest) return undefined;
  const horizontal = nearest.region === 'top' || nearest.region === 'bottom';
  return { id: nearest.id, after: horizontal
    ? x >= nearest.bounds.left + nearest.bounds.width / 2
    : y >= nearest.bounds.top + nearest.bounds.height / 2 };
}

export function reorderOverlayIds(ids: string[], movingId: string, insertion: OverlayInsertion): string[] {
  if (movingId === insertion.id || !ids.includes(movingId) || !ids.includes(insertion.id)) return ids;
  const reordered = ids.filter(id => id !== movingId);
  reordered.splice(reordered.indexOf(insertion.id) + (insertion.after ? 1 : 0), 0, movingId);
  return reordered;
}

export interface OverlayItemHandleContext {
  readonly draggable: ComputedRef<boolean>;
  readonly moving: ComputedRef<boolean>;
}
export const overlayItemHandleKey: InjectionKey<OverlayItemHandleContext> =
  Symbol.for('@observatory/map-viewer/overlay-item-handle') as InjectionKey<OverlayItemHandleContext>;

export const OverlayItemProvider = defineComponent({
  name: 'OverlayItemProvider',
  props: {
    draggable: { type: Boolean, required: true },
    moving: { type: Boolean, required: true },
  },
  setup(props, { slots }) {
    provide(overlayItemHandleKey, {
      draggable: computed(() => props.draggable),
      moving: computed(() => props.moving),
    });
    return () => slots.default?.();
  },
});

export interface OverlayLabels {
  move: string;
  keyboard: string;
  resetLayout?: string;
  regions: Record<OverlayRegion, string>;
  alignments: Record<OverlayAlignment, string>;
}
export const defaultOverlayLabels: OverlayLabels = {
  move: 'Move',
  keyboard: 'Enter or Space starts and confirms a move. Up and Down choose a region; Left and Right choose alignment. Home and End choose start and end. Escape cancels.',
  resetLayout: 'Reset layout',
  regions: { top: 'Top', left: 'Left', charts: 'Left charts', 'charts-right': 'Right charts', right: 'Right', bottom: 'Bottom', below: 'Below map' },
  alignments: { start: 'Start', center: 'Center', end: 'End' },
};

export function roiPadding(map: LayoutRect, roi: LayoutRect): number[] | undefined {
  if (map.width <= 0 || map.height <= 0 || roi.width <= 0 || roi.height <= 0) return undefined;
  const left = Math.max(0, Math.min(map.width - 1, roi.left - map.left));
  const top = Math.max(0, Math.min(map.height - 1, roi.top - map.top));
  const right = Math.max(0, Math.min(map.width - left - 1, map.left + map.width - roi.left - roi.width));
  const bottom = Math.max(0, Math.min(map.height - top - 1, map.top + map.height - roi.top - roi.height));
  const width = map.width - left - right;
  const height = map.height - top - bottom;
  const largestFraction = Math.max(width / map.width, height / map.height);
  if (largestFraction < 0.5) {
    const scale = 0.5 / largestFraction;
    const fitWidth = width * scale;
    const fitHeight = height * scale;
    const fitLeft = Math.max(0, Math.min(map.width - fitWidth, left + (width - fitWidth) / 2));
    const fitTop = Math.max(0, Math.min(map.height - fitHeight, top + (height - fitHeight) / 2));
    return [fitTop, map.width - fitLeft - fitWidth, map.height - fitTop - fitHeight, fitLeft];
  }
  return [top, right, bottom, left];
}

export function dropAlignment(region: OverlayRegion, bounds: LayoutRect, x: number, y: number): OverlayAlignment {
  const horizontal = region === 'top' || region === 'bottom';
  const fraction = horizontal ? (x - bounds.left) / bounds.width : (y - bounds.top) / bounds.height;
  return fraction < 1 / 3 ? 'start' : fraction > 2 / 3 ? 'end' : 'center';
}

export function samePadding(first: number[] | undefined, second: number[] | undefined): boolean {
  return first === second || !!first && !!second && first.every((value, index) => Math.abs(value - second[index]!) < 0.5);
}