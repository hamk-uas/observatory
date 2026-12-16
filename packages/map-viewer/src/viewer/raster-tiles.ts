import type DataTileSource from 'ol/source/DataTile';
import type TileLayer from 'ol/layer/Tile';
import type { FrameState } from 'ol/Map';
import TileQueue, { getTilePriority } from 'ol/TileQueue';
import TileState from 'ol/TileState';
import { getUid } from 'ol/util';
import { equivalent, get as getProjection, transform, transformExtent, type Projection, type ProjectionLike } from 'ol/proj';
import { calculateSourceExtentResolution } from 'ol/reproj';
import { getArea, getHeight, getIntersection, getWidth, isEmpty, type Extent } from 'ol/extent';
import TileGrid from 'ol/tilegrid/TileGrid';
import { createForProjection, extentFromProjection } from 'ol/tilegrid';
import { regularAxisStep } from '@observatory/data/utils';
import type { UncertaintyState } from '@observatory/data/uncertainty';
import { CpuFallbackDataTileSource, paintTileCanvas, rememberTilePixels } from './cpu-reproj';
import type { NetCDFFrame } from './netcdf-source';

export const rasterColors = { below: [0, 0, 200], centre: [220, 220, 220], above: [200, 0, 0], clipBelow: [0, 224, 224], clipAbove: [255, 214, 0] } as const;

/**
 * Spinal Tap in reverse: the interactive map is turned down from 11 to 10. CatalogMap draws a black overlay with this alpha
 * (23/255, about 1/11) over the map, leaving 232/255 (about 10/11) of every raster colour. Legends apply the same factor
 * (`dimmedColor`) to their gradient and caps, so they match the raster on the map exactly.
 */
export const mapDimming = 0x17 / 255;
export function dimmedColor(rgb: readonly number[]): number[] { return rgb.map(channel => Math.round(channel * (1 - mapDimming))); }

function lab(rgb: readonly number[]) {
  const linear = rgb.map(value => value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  const red = linear[0]!; const green = linear[1]!; const blue = linear[2]!;
  const long = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const medium = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const short = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return [0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short, 1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short, 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short];
}
const centre = lab(rasterColors.centre);
const below = lab(rasterColors.below);
const above = lab(rasterColors.above);
export function rasterColor(value: number): number[] {
  const end = value < 0 ? below : above;
  const weight = Math.min(1, Math.abs(value));
  const lightness = centre[0]! + (end[0]! - centre[0]!) * weight;
  const axisA = centre[1]! + (end[1]! - centre[1]!) * weight;
  const axisB = centre[2]! + (end[2]! - centre[2]!) * weight;
  const rgb = (chroma: number) => {
    const long = (lightness + (0.3963377774 * axisA + 0.2158037573 * axisB) * chroma) ** 3;
    const medium = (lightness - (0.1055613458 * axisA + 0.0638541728 * axisB) * chroma) ** 3;
    const short = (lightness - (0.0894841775 * axisA + 1.291485548 * axisB) * chroma) ** 3;
    return [4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short, -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short, -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short];
  };
  let low = 0; let high = 1;
  if (rgb(1).every(channel => channel >= -1e-4 && channel <= 1.0001)) low = 1;
  else for (let index = 0; index < 24; index++) { const mid = (low + high) / 2; if (rgb(mid).every(channel => channel >= -1e-4 && channel <= 1.0001)) low = mid; else high = mid; }
  return rgb(low).map(channel => Math.round(Math.max(0, Math.min(1, channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055)) * 255));
}
const palette = Array.from({ length: 1025 }, (_, index) => rasterColor(index / 512 - 1));

const sequentialStops = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
export function sequentialRasterColor(value: number): number[] {
  const position = Math.max(0, Math.min(1, value)) * (sequentialStops.length - 1);
  const index = Math.min(sequentialStops.length - 2, Math.floor(position));
  return sequentialStops[index]!.map((channel, axis) => Math.round(channel + (sequentialStops[index + 1]![axis]! - channel) * (position - index)));
}
const sequentialPalette = Array.from({ length: 1025 }, (_, index) => sequentialRasterColor(index / 1024));

/**
 * Reprojected views use 512 px target tiles. OpenLayers reprojects each target tile with its own GPU upload, render and
 * read-back plus a read of the source canvas, so larger target tiles cut that fixed per-tile cost (about four times fewer
 * tiles; reprojection CPU per newly shown hourly frame 205–521 → 76–85 ms with the program cache in
 * patches/ol@10.10.0.patch). Values are unchanged; source-cell edges may land one pixel differently (0.13 % of pixels in
 * an hourly Finland view), as both grids triangulate within OpenLayers' half-pixel reprojection tolerance.
 */
const reprojectedTileSize = 512;

/**
 * Decoded bytes of storage chunks a view may read for one raster layer. A view needing more (a zoomed-out view of a fine
 * raster without coarser overviews, which could mean millions of tiles) skips the layer until the user zooms in.
 */
export const rasterReadBudget = 512 * 2 ** 20;

class RasterTileSource extends CpuFallbackDataTileSource {
  readonly #targetGrids = new Map<string, TileGrid>();
  #readBytes: number[] = [];
  configureTileSizes(sizes: [number, number][]) { this.setTileSizes(sizes); }
  /** Decoded storage bytes one tile read costs at each zoom level of the tile grid. */
  configureReadBytes(bytes: number[]) { this.#readBytes = bytes; }
  /**
   * Estimated decoded storage bytes for the tiles covering `extent` of a view in `projection` at `resolution`
   * (view units per pixel). `Infinity` when the view cannot be mapped to the raster's grid.
   */
  viewReadBytes(extent: Extent, projection: ProjectionLike, resolution: number): number {
    const own = this.getProjection(); const grid = this.getTileGrid(); const target = getProjection(projection);
    const rasterExtent = grid?.getExtent();
    if (!own || !grid || !target || !rasterExtent) return Infinity;
    let sourceExtent: Extent; let sourceResolution = resolution;
    if (equivalent(own, target)) sourceExtent = getIntersection(extent, rasterExtent);
    else {
      let inView = transformExtent(rasterExtent, own, target, 8);
      const targetExtent = target.getExtent();
      if (targetExtent) inView = getIntersection(inView, targetExtent);
      const visible = getIntersection(extent, inView);
      if (isEmpty(visible)) return 0;
      sourceExtent = getIntersection(transformExtent(visible, target, own, 8), rasterExtent);
      // Source units per view pixel, from the areas the visible part of the raster covers in both projections.
      sourceResolution = Math.sqrt(getArea(sourceExtent) / getArea(visible)) * resolution;
    }
    if (isEmpty(sourceExtent)) return 0;
    if (!sourceExtent.every(Number.isFinite) || !Number.isFinite(sourceResolution) || sourceResolution <= 0) return Infinity;
    const z = grid.getZForResolution(sourceResolution, this.zDirection);
    const range = grid.getTileRangeForExtentAndZ(sourceExtent, z);
    return (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1) * (this.#readBytes[z] ?? Infinity);
  }
  override getTileGridForProjection(projection: Projection): TileGrid {
    const own = this.getProjection();
    if (!own || equivalent(own, projection)) return super.getTileGridForProjection(projection);
    const code = projection.getCode();
    let grid = this.#targetGrids.get(code);
    if (!grid) {
      // Like OpenLayers' default, other projections stop at the zoom where target cells match the finest source cells.
      const extent = extentFromProjection(projection);
      const finest = this.getTileGrid()!.getResolutions().at(-1)! * (own.getMetersPerUnit() || 1) / (projection.getMetersPerUnit() || 1);
      const maxZoom = code === 'EPSG:3067' ? undefined
        : Math.max(0, Math.ceil(Math.log2(Math.max(getWidth(extent), getHeight(extent)) / reprojectedTileSize / finest)) + 1);
      grid = createForProjection(projection, maxZoom, reprojectedTileSize);
      this.#targetGrids.set(code, grid);
    }
    return grid;
  }
}

export interface RasterDisplay { id: string; frame: NetCDFFrame; maximum: number; minimum?: number; sourceTitle?: string }

export interface LegendScaleDisplay {
  readonly id?: string;
  readonly title: string;
  readonly note?: string;
  readonly units?: string;
  readonly maximum: number;
  readonly minimum?: number;
}

/** Maps a finite data value to `[r, g, b]` (`0..255`) using the viewer's divergent or sequential color scale and clipping endpoints. */
export function rasterScaleColor(value: number, maximum: number, minimum?: number): readonly number[] | undefined {
  if (!Number.isFinite(value) || !Number.isFinite(maximum) || (minimum === undefined ? maximum <= 0 : !Number.isFinite(minimum) || minimum >= maximum)) {
    return undefined;
  }
  return minimum !== undefined
    ? sequentialPalette[Math.round(Math.max(0, Math.min(1, (value - minimum) / (maximum - minimum))) * 1024)]!
    : value <= -maximum
      ? rasterColors.clipBelow
      : value >= maximum
        ? rasterColors.clipAbove
        : palette[Math.round((value / maximum + 1) * 512)]!;
}

const overviewFrames = new WeakMap<NetCDFFrame, Map<number, NetCDFFrame>>();

export function rasterOverviewFrame(frame: NetCDFFrame, level: number): NetCDFFrame {
  if (!level) return frame;
  let byLevel = overviewFrames.get(frame);
  if (!byLevel) overviewFrames.set(frame, byLevel = new Map());
  const cached = byLevel.get(level);
  if (cached) return cached;
  const info = frame.info.overviews?.[level - 1];
  const variable = info?.variables.find(value => value.name === frame.variable.name);
  if (!info || !variable) throw new Error(`Unknown raster overview: ${level}`);
  const mergedAttrs = {
    ...frame.variable.attrs,
    ...variable.attrs,
    ...(frame.variable.attrs['viewer:color-scale'] !== undefined ? { 'viewer:color-scale': frame.variable.attrs['viewer:color-scale'] } : {}),
    ...(frame.variable.attrs['viewer:color-range'] !== undefined ? { 'viewer:color-range': frame.variable.attrs['viewer:color-range'] } : {}),
  };
  const overviewUncertaintyChunk = frame.uncertaintyChunkAtLevel
    ? (indices: readonly number[], signal: AbortSignal, preloadedData?: Parameters<NonNullable<NetCDFFrame['uncertaintyChunk']>>[2]) =>
        frame.uncertaintyChunkAtLevel!(level, indices, signal, preloadedData)
    : undefined;
  const created: NetCDFFrame = {
    ...frame,
    info,
    variable: { ...variable, attrs: mergedAttrs },
    uncertaintyChunk: overviewUncertaintyChunk,
    client: { ...frame.client, chunk: (href, name, indices) => frame.client.chunk(href, name, indices, level) },
  };
  byLevel.set(level, created);
  return created;
}

interface PyramidGridCache {
  readonly count: number;
  readonly sourceGrid: TileGrid;
  readonly targetGrids: Map<string, TileGrid>;
}
const pyramidGrids = new WeakMap<NetCDFFrame['info'], PyramidGridCache>();

function getPyramidGridCache(frame: NetCDFFrame): PyramidGridCache | undefined {
  const count = frame.info.overviews?.length ?? 0;
  if (!count) return undefined;
  let entry = pyramidGrids.get(frame.info);
  if (!entry) {
    const levels = Array.from({ length: 1 + count }, (_, level) => {
      const ov = rasterOverviewFrame(frame, level);
      const layout = rasterLayout(ov);
      const resolution = Math.min(Math.abs(layout.dx), Math.abs(layout.dy));
      const gridSize = [layout.tileWidth * Math.abs(layout.dx) / resolution, layout.tileHeight * Math.abs(layout.dy) / resolution];
      return { layout, resolution, gridSize };
    }).reverse();
    const baseLayout = rasterLayout(frame);
    const sourceGrid = new TileGrid({
      extent: baseLayout.extent,
      origins: levels.map(({ layout }) => [layout.extent[0]! - layout.padLeft * Math.abs(layout.dx), layout.extent[3]! + layout.padTop * Math.abs(layout.dy)]),
      resolutions: levels.map(l => l.resolution),
      tileSizes: levels.map(l => l.gridSize),
    });
    entry = { count, sourceGrid, targetGrids: new Map() };
    pyramidGrids.set(frame.info, entry);
  }
  return entry;
}

/**
 * Overview level (`0` = finest .. `overviews.length` = coarsest) rendered by OpenLayers at `mapCoordinate` for a view
 * in `viewProjection` at `viewResolution`, matching both native-CRS and reprojected (`ReprojDataTile` / `CpuReprojDataTile`) tiles.
 */
export function rasterOverviewLevelForView(
  frame: NetCDFFrame,
  mapCoordinate: readonly number[],
  viewProjection: ProjectionLike,
  viewResolution: number,
): number {
  const pyramid = getPyramidGridCache(frame);
  if (!pyramid || !Number.isFinite(viewResolution) || viewResolution <= 0) return 0;
  const own = getProjection(frame.info.projection ?? 'EPSG:4326');
  const target = getProjection(viewProjection);
  if (!own || !target) return 0;
  if (equivalent(own, target)) {
    const z = pyramid.sourceGrid.getZForResolution(viewResolution, 0);
    return Math.max(0, Math.min(pyramid.count, pyramid.count - z));
  }
  const code = target.getCode();
  let targetGrid = pyramid.targetGrids.get(code);
  if (!targetGrid) {
    const extent = extentFromProjection(target);
    const finest = pyramid.sourceGrid.getResolutions().at(-1)! * (own.getMetersPerUnit() || 1) / (target.getMetersPerUnit() || 1);
    const maxZoom = code === 'EPSG:3067' ? undefined
      : Math.max(0, Math.ceil(Math.log2(Math.max(getWidth(extent), getHeight(extent)) / reprojectedTileSize / finest)) + 1);
    targetGrid = createForProjection(target, maxZoom, reprojectedTileSize);
    pyramid.targetGrids.set(code, targetGrid);
  }
  const targetZ = targetGrid.getZForResolution(viewResolution, 0);
  const tileCoord = targetGrid.getTileCoordForCoordAndZ([mapCoordinate[0]!, mapCoordinate[1]!], targetZ);
  let tileExtent = targetGrid.getTileCoordExtent(tileCoord);
  const projExtent = target.getExtent();
  if (projExtent) tileExtent = getIntersection(tileExtent, projExtent);
  if (isEmpty(tileExtent)) return 0;
  const sourceRes = calculateSourceExtentResolution(own, target, tileExtent, targetGrid.getResolution(targetZ));
  if (!Number.isFinite(sourceRes) || sourceRes <= 0) return 0;
  const z = pyramid.sourceGrid.getZForResolution(sourceRes, 0);
  return Math.max(0, Math.min(pyramid.count, pyramid.count - z));
}

export function rasterVariableLabel(frame: NetCDFFrame): string {
  const variables = frame.asset.metadata['cube:variables'];
  const definition = variables && typeof variables === 'object' && !Array.isArray(variables) ? (variables as Record<string, unknown>)[frame.variable.name] : undefined;
  const metadata = definition && typeof definition === 'object' ? definition as Record<string, unknown> : {};
  const label = [frame.variable.attrs.long_name, frame.variable.attrs.description, metadata.description, metadata.title]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  return label?.trim() ?? frame.variable.name;
}

export function createRasterTileQueue(render: () => void) {
  let frame: FrameState | null = null;
  let disposed = false;
  const queue = new TileQueue((tile, sourceKey, center, resolution) => frame ? getTilePriority(frame, tile, sourceKey, center, resolution) : Infinity, () => { if (!disposed) render(); });
  return {
    update(frameState: FrameState, layers: readonly TileLayer<DataTileSource>[]) {
      if (disposed) return;
      frame = frameState;
      queue.reprioritize();
      for (const layer of layers) {
        const source = layer.getSource();
        if (!source) continue;
        const sourceKey = getUid(source);
        const wanted = frameState.wantedTiles[sourceKey];
        if (!wanted) continue;
        const grid = source.getTileGridForProjection(frameState.viewState.projection);
        for (const tile of layer.getRenderer()?.getTileCache().getValues() ?? []) {
          if (tile.getState() !== TileState.IDLE || !wanted[tile.getKey()] || queue.isKeyQueued(tile.getKey())) continue;
          queue.enqueue([tile, sourceKey, grid.getTileCoordCenter(tile.tileCoord), grid.getResolution(tile.tileCoord[0])]);
        }
      }
      queue.loadMoreTiles(4, 4);
    },
    dispose() { disposed = true; queue.clear(); frame = null; },
  };
}

// Tiles and probes ask for the layout of the same coordinates repeatedly; a long axis (a UTM zone has millions of rows) is
// checked for regularity once.
const regularSteps = new WeakMap<Float64Array, number>();
function regular(values: Float64Array, name: string) {
  const known = regularSteps.get(values);
  if (known !== undefined) return known;
  const step = regularAxisStep(values, name, 'irregular coordinates cannot be rendered as a regular raster');
  regularSteps.set(values, step);
  return step;
}

export function rasterLayout(frame: NetCDFFrame) {
  const { variable, info, axes } = frame;
  const longitude = info.coords.find(coord => coord.dim === variable.dims[axes.x])!.values;
  const latitude = info.coords.find(coord => coord.dim === variable.dims[axes.y])!.values;
  const dx = longitude.length === 1 && Number.isFinite(longitude[0]) && info.gridStep?.[0] ? info.gridStep[0] : regular(longitude, 'longitude');
  const dy = latitude.length === 1 && Number.isFinite(latitude[0]) && info.gridStep?.[1] ? info.gridStep[1] : regular(latitude, 'latitude');
  const width = longitude.length; const height = latitude.length;
  const tileWidth = variable.chunks[axes.x]!; const tileHeight = variable.chunks[axes.y]!;
  const columns = Math.ceil(width / tileWidth); const rows = Math.ceil(height / tileHeight);
  const padLeft = dx < 0 ? columns * tileWidth - width : 0;
  const padTop = dy > 0 ? rows * tileHeight - height : 0;
  const extent = [Math.min(longitude[0]!, longitude.at(-1)!) - Math.abs(dx) / 2, Math.min(latitude[0]!, latitude.at(-1)!) - Math.abs(dy) / 2,
    Math.max(longitude[0]!, longitude.at(-1)!) + Math.abs(dx) / 2, Math.max(latitude[0]!, latitude.at(-1)!) + Math.abs(dy) / 2];
  return { extent, dx, dy, width, height, tileWidth, tileHeight, columns, rows, padLeft, padTop };
}

export function createRasterProbe(frame: NetCDFFrame) {
  const { extent, dx, dy, width, height } = rasterLayout(frame);
  const { variable, axes } = frame;
  let chunkKey = '';
  let pending: ReturnType<typeof frame.client.chunk> | undefined;
  return async (coordinate: readonly number[]): Promise<number | undefined> => {
    if (frame.info.projection && frame.info.projection !== 'EPSG:4326') coordinate = transform([...coordinate], 'EPSG:4326', frame.info.projection);
    const [longitude, latitude] = coordinate;
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)
      || longitude! < extent[0]! || longitude! >= extent[2]! || latitude! < extent[1]! || latitude! >= extent[3]!) return;
    const column = Math.floor((longitude! - extent[0]!) / Math.abs(dx));
    const row = Math.floor((latitude! - extent[1]!) / Math.abs(dy));
    const cell = variable.dims.map((_, axis) => axis === axes.x ? (dx > 0 ? column : width - 1 - column)
      : axis === axes.y ? (dy > 0 ? row : height - 1 - row) : axis === axes.time ? frame.timeIndex : 0);
    const indices = cell.map((value, axis) => Math.floor(value / variable.chunks[axis]!));
    const key = indices.join(',');
    if (!pending || chunkKey !== key) {
      chunkKey = key;
      pending = frame.client.chunk(frame.asset.href, variable.name, indices);
    }
    const request = pending;
    try {
      const chunk = await request;
      let offset = 0;
      for (let axis = 0; axis < cell.length; axis++) offset = offset * chunk.shape[axis]! + cell[axis]! - chunk.origin[axis]!;
      const value = chunk.values[offset];
      return Number.isFinite(value) ? value : undefined;
    } catch (error) {
      if (pending === request) pending = undefined;
      throw error;
    }
  };
}

export interface RasterUncertaintySample {
  uncertainty: number;
  components?: Readonly<Record<string, number>>;
}

export function createRasterUncertaintyProbe(frame: NetCDFFrame): ((coordinate: readonly number[]) => Promise<RasterUncertaintySample | undefined>) | undefined {
  if (!frame.uncertaintyChunk) return undefined;
  const { extent, dx, dy, width, height } = rasterLayout(frame);
  const { variable, axes, uncertaintyChunk } = frame;
  let chunkKey = '';
  let pending: Promise<[Awaited<ReturnType<typeof frame.client.chunk>>, UncertaintyState | undefined]> | undefined;
  return async (coordinate: readonly number[]): Promise<RasterUncertaintySample | undefined> => {
    if (frame.info.projection && frame.info.projection !== 'EPSG:4326') coordinate = transform([...coordinate], 'EPSG:4326', frame.info.projection);
    const [longitude, latitude] = coordinate;
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)
      || longitude! < extent[0]! || longitude! >= extent[2]! || latitude! < extent[1]! || latitude! >= extent[3]!) return;
    const column = Math.floor((longitude! - extent[0]!) / Math.abs(dx));
    const row = Math.floor((latitude! - extent[1]!) / Math.abs(dy));
    const cell = variable.dims.map((_, axis) => axis === axes.x ? (dx > 0 ? column : width - 1 - column)
      : axis === axes.y ? (dy > 0 ? row : height - 1 - row) : axis === axes.time ? frame.timeIndex : 0);
    const indices = cell.map((value, axis) => Math.floor(value / variable.chunks[axis]!));
    const key = indices.join(',');
    if (!pending || chunkKey !== key) {
      chunkKey = key;
      const controller = new AbortController();
      pending = Promise.all([
        frame.client.chunk(frame.asset.href, variable.name, indices),
        uncertaintyChunk(indices, controller.signal),
      ]);
    }
    const request = pending;
    try {
      const [chunk, uncState] = await request;
      if (!uncState || uncState.characterisation !== 'characterised' || !uncState.slots.length) return;
      let offset = 0;
      for (let axis = 0; axis < cell.length; axis++) offset = offset * chunk.shape[axis]! + cell[axis]! - chunk.origin[axis]!;
      const value = chunk.values[offset];
      if (value === undefined || !Number.isFinite(value)) return;
      let sumSq = 0;
      const components = uncState.slots.length > 1 ? ({} as Record<string, number>) : undefined;
      for (const slot of uncState.slots) {
        const u = slot.values[offset];
        if (u === undefined || !Number.isFinite(u)) return;
        const absU = Math.abs(u);
        sumSq += absU * absU;
        if (components) components[slot.name] = absU;
      }
      return { uncertainty: Math.sqrt(sumSq), ...(components ? { components } : {}) };
    } catch (error) {
      if (pending === request) pending = undefined;
      throw error;
    }
  };
}

export async function rasterTilePixels(frame: NetCDFFrame, tileX: number, tileY: number, maximum: number, minimum?: number) {
  if (!Number.isFinite(maximum) || (minimum === undefined ? maximum <= 0 : !Number.isFinite(minimum) || minimum >= maximum)) throw new Error('Invalid raster color range: minimum must be less than maximum');
  const layout = rasterLayout(frame);
  const { variable, axes } = frame;
  const { tileWidth, tileHeight, dx, dy, columns, rows, padLeft, padTop, width, height } = layout;
  if (tileX < 0 || tileY < 0 || tileX >= columns || tileY >= rows) return new Uint8ClampedArray(tileWidth * tileHeight * 4);
  const indices = variable.dims.map((_, axis) => axis === axes.x ? (dx > 0 ? tileX : columns - 1 - tileX) : axis === axes.y ? (dy < 0 ? tileY : rows - 1 - tileY) : axis === axes.time ? Math.floor(frame.timeIndex / variable.chunks[axis]!) : 0);
  const chunk = await frame.client.chunk(frame.asset.href, variable.name, indices);
  const strides = chunk.shape.map((_, axis) => chunk.shape.slice(axis + 1).reduce((size, length) => size * length, 1));
  const data = new Uint8ClampedArray(tileWidth * tileHeight * 4);
  for (let row = 0; row < tileHeight; row++) for (let column = 0; column < tileWidth; column++) {
    const imageX = tileX * tileWidth + column - padLeft; const imageY = tileY * tileHeight + row - padTop;
    if (imageX < 0 || imageX >= width || imageY < 0 || imageY >= height) continue;
    const sourceX = dx > 0 ? imageX : width - 1 - imageX;
    const sourceY = dy < 0 ? imageY : height - 1 - imageY;
    const offset = (sourceX - chunk.origin[axes.x]!) * strides[axes.x]! + (sourceY - chunk.origin[axes.y]!) * strides[axes.y]!
      + (axes.time < 0 ? 0 : (frame.timeIndex - chunk.origin[axes.time]!) * strides[axes.time]!);
    const value = chunk.values[offset]!;
    const color = rasterScaleColor(value, maximum, minimum);
    if (!color) continue;
    const pixel = (row * tileWidth + column) * 4;
    data[pixel] = color[0]!; data[pixel + 1] = color[1]!; data[pixel + 2] = color[2]!; data[pixel + 3] = 255;
  }
  return data;
}

export function createRasterTileSource(display: RasterDisplay, onError: (message: string) => void) {
  const levels = Array.from({ length: 1 + (display.frame.info.overviews?.length ?? 0) }, (_, level) => {
    const frame = rasterOverviewFrame(display.frame, level);
    const layout = rasterLayout(frame);
    const resolution = Math.min(Math.abs(layout.dx), Math.abs(layout.dy));
    const gridSize = [layout.tileWidth * Math.abs(layout.dx) / resolution, layout.tileHeight * Math.abs(layout.dy) / resolution];
    const tileSize: [number, number] = [Math.round(gridSize[0]!), Math.round(gridSize[1]!)];
    return { frame, layout, resolution, gridSize, tileSize };
  }).reverse();
  const layout = rasterLayout(display.frame);
  const projection = display.frame.info.projection ?? 'EPSG:4326';
  const source = new RasterTileSource({ projection, interpolate: false, transition: 0, wrapX: false, onError,
    tileSize: levels[0]!.tileSize,
    tileGrid: new TileGrid({ extent: layout.extent,
      origins: levels.map(({ layout }) => [layout.extent[0]! - layout.padLeft * Math.abs(layout.dx), layout.extent[3]! + layout.padTop * Math.abs(layout.dy)]),
      resolutions: levels.map(level => level.resolution), tileSizes: levels.map(level => level.gridSize) }),
    loader: async (zoom, tileX, tileY) => {
      try {
        const { frame, layout, tileSize } = levels[zoom]!;
        const pixels = await rasterTilePixels(frame, tileX, tileY, display.maximum, display.minimum);
        const canvas = paintTileCanvas(pixels, layout.tileWidth, layout.tileHeight);
        if (tileSize[0] === canvas.width && tileSize[1] === canvas.height) return canvas;
        const scaled = document.createElement('canvas'); scaled.width = tileSize[0]; scaled.height = tileSize[1];
        const target = scaled.getContext('2d');
        if (!target) throw new Error('Canvas rendering is unavailable');
        target.imageSmoothingEnabled = false;
        target.drawImage(canvas, 0, 0, scaled.width, scaled.height);
        return rememberTilePixels(scaled, pixels, layout.tileWidth, layout.tileHeight);
      } catch (error) { onError(error instanceof Error ? error.message : String(error)); throw error; }
    },
  });
  source.configureTileSizes(levels.map(level => level.tileSize));
  source.configureReadBytes(levels.map(({ frame: { variable } }) => variable.readBytes ?? variable.chunks.reduce((size, length) => size * length, 4)));
  return source;
}