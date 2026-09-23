export const overlayRegions = ['top', 'left', 'charts', 'right', 'bottom'] as const;
export const overlayAlignments = ['start', 'center', 'end'] as const;
export type OverlayRegion = typeof overlayRegions[number];
export type OverlayAlignment = typeof overlayAlignments[number];
export interface OverlayPlacement {
  region: OverlayRegion;
  alignment: OverlayAlignment;
}
export interface OverlayCrossAlignment {
  top?: 'top' | 'center' | 'bottom';
  bottom?: 'top' | 'center' | 'bottom';
  left?: 'left' | 'center' | 'right';
  right?: 'left' | 'center' | 'right';
}
export interface OverlayItem extends OverlayPlacement {
  id: string;
  label: string;
  kind?: 'control' | 'chart';
  grow?: boolean;
  crossAlignment?: OverlayCrossAlignment;
}
export function resolveOverlayCrossAlignment(item: OverlayItem, region: OverlayRegion): 'auto' | 'flex-start' | 'center' | 'flex-end' {
  if (region === 'charts') return 'auto';
  const alignment = item.crossAlignment?.[region];
  if (!alignment) return 'auto';
  if (alignment === 'center') return 'center';
  return alignment === 'top' || alignment === 'left' ? 'flex-start' : 'flex-end';
}

const controlRegions = overlayRegions.filter(region => region !== 'charts');
const chartRegions: readonly OverlayRegion[] = ['charts'];

export function allowedOverlayRegions(item: Pick<OverlayItem, 'kind'>): readonly OverlayRegion[] {
  return item.kind === 'chart' ? chartRegions : controlRegions;
}

export interface LayoutRect { left: number; top: number; width: number; height: number }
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

export interface OverlayLabels {
  move: string;
  keyboard: string;
  regions: Record<OverlayRegion, string>;
  alignments: Record<OverlayAlignment, string>;
}
export const defaultOverlayLabels: OverlayLabels = {
  move: 'Move',
  keyboard: 'Enter or Space starts and confirms a move. Up and Down choose a region; Left and Right choose alignment. Home and End choose start and end. Escape cancels.',
  regions: { top: 'Top', left: 'Left', charts: 'Charts', right: 'Right', bottom: 'Bottom' },
  alignments: { start: 'Start', center: 'Center', end: 'End' },
};

export function roiPadding(map: LayoutRect, roi: LayoutRect): number[] | undefined {
  if (map.width <= 0 || map.height <= 0 || roi.width <= 0 || roi.height <= 0) return undefined;
  const left = Math.max(0, Math.min(map.width - 1, roi.left - map.left));
  const top = Math.max(0, Math.min(map.height - 1, roi.top - map.top));
  const right = Math.max(0, Math.min(map.width - left - 1, map.left + map.width - roi.left - roi.width));
  const bottom = Math.max(0, Math.min(map.height - top - 1, map.top + map.height - roi.top - roi.height));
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