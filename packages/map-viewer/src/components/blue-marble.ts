import TileWMS from 'ol/source/TileWMS';
import type ImageTile from 'ol/ImageTile';
import TileState from 'ol/TileState';
import TileGrid from 'ol/tilegrid/TileGrid';

export const finlandTileGrid = new TileGrid({
  origin: [-548576, 8388608],
  resolutions: Array.from({ length: 21 }, (_, zoom) => 8192 / 2 ** zoom),
});

const tiles = new Map<string, Promise<Blob>>();
const sizes = new Map<string, number>();
const maxTiles = 96;
const maxBytes = 24 * 1024 * 1024;
let bytes = 0;

export function blueMarbleTile(url: string): Promise<Blob> {
  const existing = tiles.get(url);
  if (existing) {
    tiles.delete(url);
    tiles.set(url, existing);
    return existing;
  }
  const pending = fetch(url, { credentials: 'omit' }).then(async response => {
    if (!response.ok) throw new Error(`Blue Marble: ${response.status}`);
    const blob = await response.blob();
    if (tiles.get(url) === pending) {
      sizes.set(url, blob.size);
      bytes += blob.size;
      trim();
    }
    return blob;
  }).catch(error => {
    if (tiles.get(url) === pending) tiles.delete(url);
    throw error;
  });
  tiles.set(url, pending);
  trim();
  return pending;
}

function trim() {
  while (tiles.size > maxTiles || bytes > maxBytes) {
    const oldest = tiles.keys().next().value;
    if (oldest === undefined) break;
    tiles.delete(oldest);
    bytes -= sizes.get(oldest) ?? 0;
    sizes.delete(oldest);
  }
}

export function createBlueMarbleSource() {
  const source = new TileWMS({
    attributions: 'Blue Marble Next Generation courtesy NASA GIBS/ESDIS/Earth Observatory',
    params: { FORMAT: 'image/jpeg', LAYERS: 'BlueMarble_NextGeneration', TILED: true, VERSION: '1.3.0' },
    projection: 'EPSG:4326',
    url: 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi',
    tileLoadFunction: (tile, url) => {
      void blueMarbleTile(url).then(blob => {
        const image = (tile as ImageTile).getImage() as HTMLImageElement;
        const objectUrl = URL.createObjectURL(blob);
        const release = () => {
          URL.revokeObjectURL(objectUrl);
          image.removeEventListener('load', release);
          image.removeEventListener('error', release);
        };
        image.addEventListener('load', release);
        image.addEventListener('error', release);
        image.src = objectUrl;
      }).catch(() => tile.setState(TileState.ERROR));
    },
  });
  return source;
}