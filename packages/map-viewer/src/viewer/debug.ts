import type Map from 'ol/Map';
import type TileLayer from 'ol/layer/Tile';
import { toLonLat } from 'ol/proj';

/** Raster layer facts that CatalogMap shares with the debug handle. */
export interface DebugRaster { label: string; layer: TileLayer; readBytes: () => number | undefined }

/** One map in `globalThis.__observatoryDebug.maps`. */
export interface DebugMap {
  map: Map;
  /** View and raster state: projection, centre (longitude/latitude), zoom, size and each raster's visibility and estimated reads. */
  state(): {
    projection: string; center?: number[]; zoom?: number; resolution?: number; size?: number[];
    rasters: { label: string; visible: boolean; readBytes?: number }[];
  };
}

/**
 * Development aid: with a Vite dev server, live interactive maps are listed in `globalThis.__observatoryDebug.maps`, for
 * browser automation and the console, e.g. `__observatoryDebug.maps[0].state()` or
 * `__observatoryDebug.maps[0].map.getView().setZoom(12)`. Other builds register nothing.
 */
export function registerDebugMap(map: Map, rasters: () => readonly DebugRaster[]): () => void {
  if (!(import.meta as { env?: { DEV?: boolean } }).env?.DEV) return () => {};
  const debug = ((globalThis as { __observatoryDebug?: { maps: DebugMap[] } }).__observatoryDebug ??= { maps: [] });
  const entry: DebugMap = {
    map,
    state() {
      const view = map.getView(); const center = view.getCenter();
      return {
        projection: view.getProjection().getCode(),
        center: center && toLonLat(center, view.getProjection()),
        zoom: view.getZoom(), resolution: view.getResolution(), size: map.getSize(),
        rasters: rasters().map(raster => ({ label: raster.label, visible: raster.layer.getVisible(), readBytes: raster.readBytes() })),
      };
    },
  };
  debug.maps.push(entry);
  return () => { debug.maps = debug.maps.filter(candidate => candidate !== entry); };
}
