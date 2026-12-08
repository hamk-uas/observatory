import { get as getProjection } from 'ol/proj';
import type { NetCDFFrame } from './netcdf-source';
import { rasterLayout, rasterReadBudget, rasterVariableLabel } from './raster-tiles';

export const defaultMaxGeoTIFFBytes = rasterReadBudget;
const defaultExportConcurrency = 8;

const tiffShort = 3;
const tiffLong = 4;
const tiffAscii = 2;
const tiffDouble = 12;

const hostLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export interface GeoTIFFEncodeOptions {
  width: number;
  height: number;
  extent: readonly [number, number, number, number];
  pixelScale: readonly [number, number];
  projection?: string;
  units?: string;
  description?: string;
  time?: string;
}

export interface ExportFrameGeoTIFFOptions {
  name?: string;
  signal?: AbortSignal;
  maxBytes?: number;
  concurrency?: number;
}

function escapeXmlAscii(value: string): string {
  let out = '';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x26) out += '&amp;';
    else if (code === 0x3c) out += '&lt;';
    else if (code === 0x3e) out += '&gt;';
    else if (code === 0x22) out += '&quot;';
    else if (code === 0x27) out += '&apos;';
    else if (code < 0x20 || code > 0x7e) out += `&#x${code.toString(16)};`;
    else out += value[index]!;
  }
  return out;
}

function geoKeyDirectoryFor(projection = 'EPSG:4326'): number[] {
  if (projection === 'EPSG:4326' || projection === 'CRS:84' || projection === 'OGC:CRS84') {
    return [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326];
  }
  const match = /^EPSG:(\d+)$/.exec(projection);
  if (!match) throw new Error(`Unsupported GeoTIFF CRS: ${projection}`);
  const epsg = Number(match[1]);
  if (!Number.isSafeInteger(epsg) || epsg <= 0 || epsg > 65535) {
    throw new Error(`Unsupported GeoTIFF CRS: ${projection}`);
  }
  const geographic = epsg === 4326 || getProjection(projection)?.getUnits() === 'degrees';
  return geographic
    ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg]
    : [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg];
}

function gdalMetadataXml(options: Pick<GeoTIFFEncodeOptions, 'units' | 'description' | 'time'>): string | undefined {
  const items: string[] = [];
  if (options.units) items.push(`  <Item name="UNITTYPE" sample="0" role="unittype">${escapeXmlAscii(options.units)}</Item>`);
  if (options.description) items.push(`  <Item name="DESCRIPTION" sample="0" role="description">${escapeXmlAscii(options.description)}</Item>`);
  if (options.time) items.push(`  <Item name="TIME">${escapeXmlAscii(options.time)}</Item>`);
  return items.length ? `<GDALMetadata>\n${items.join('\n')}\n</GDALMetadata>` : undefined;
}

interface TiffEntry {
  tag: number;
  type: number;
  count: number;
  bytes: Uint8Array;
  align: number;
}

function shortBytes(values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index++) view.setUint16(index * 2, values[index]!, true);
  return bytes;
}

function longBytes(values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index++) view.setUint32(index * 4, values[index]!, true);
  return bytes;
}

function doubleBytes(values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index++) view.setFloat64(index * 8, values[index]!, true);
  return bytes;
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length + 1);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index) & 0x7f;
  bytes[text.length] = 0;
  return bytes;
}

const alignUp = (value: number, alignment: number) => (value + alignment - 1) & ~(alignment - 1);

/**
 * Encodes a north-up, west-to-east single-band Float64 raster into a little-endian GeoTIFF 1.1 ArrayBuffer
 * with IEEE NaN nodata (`GDAL_NODATA = "nan"`).
 */
export function encodeGeoTIFF(values: Float64Array, options: GeoTIFFEncodeOptions): ArrayBuffer {
  const { width, height, extent, pixelScale } = options;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('GeoTIFF requires positive integer dimensions');
  }
  if (values.length !== width * height) {
    throw new Error(`GeoTIFF value count (${values.length}) does not match dimensions (${width} × ${height})`);
  }
  const [scaleX, scaleY] = pixelScale;
  if (!Number.isFinite(scaleX) || scaleX <= 0 || !Number.isFinite(scaleY) || scaleY <= 0) {
    throw new Error('GeoTIFF requires positive finite pixel scales');
  }
  const geoKeys = geoKeyDirectoryFor(options.projection);
  const metadataXml = gdalMetadataXml(options);
  const pixelBytes = values.byteLength;

  // Placeholder StripOffsets entry; its value is patched once the out-of-line tag region size is known.
  const entries: TiffEntry[] = [
    { tag: 256, type: tiffLong, count: 1, bytes: longBytes([width]), align: 4 },
    { tag: 257, type: tiffLong, count: 1, bytes: longBytes([height]), align: 4 },
    { tag: 258, type: tiffShort, count: 1, bytes: shortBytes([64]), align: 2 },
    { tag: 259, type: tiffShort, count: 1, bytes: shortBytes([1]), align: 2 },
    { tag: 262, type: tiffShort, count: 1, bytes: shortBytes([1]), align: 2 },
    { tag: 273, type: tiffLong, count: 1, bytes: longBytes([0]), align: 4 },
    { tag: 277, type: tiffShort, count: 1, bytes: shortBytes([1]), align: 2 },
    { tag: 278, type: tiffLong, count: 1, bytes: longBytes([height]), align: 4 },
    { tag: 279, type: tiffLong, count: 1, bytes: longBytes([pixelBytes]), align: 4 },
    { tag: 284, type: tiffShort, count: 1, bytes: shortBytes([1]), align: 2 },
    { tag: 305, type: tiffAscii, count: 'Observatory'.length + 1, bytes: asciiBytes('Observatory'), align: 2 },
    { tag: 339, type: tiffShort, count: 1, bytes: shortBytes([3]), align: 2 },
    { tag: 33550, type: tiffDouble, count: 3, bytes: doubleBytes([scaleX, scaleY, 0]), align: 8 },
    { tag: 33922, type: tiffDouble, count: 6, bytes: doubleBytes([0, 0, 0, extent[0], extent[3], 0]), align: 8 },
    { tag: 34735, type: tiffShort, count: geoKeys.length, bytes: shortBytes(geoKeys), align: 2 },
    ...(metadataXml ? [{ tag: 42112, type: tiffAscii, count: metadataXml.length + 1, bytes: asciiBytes(metadataXml), align: 2 }] : []),
    { tag: 42113, type: tiffAscii, count: 4, bytes: asciiBytes('nan'), align: 2 },
  ];

  const ifdOffset = 8;
  const ifdSize = 2 + entries.length * 12 + 4;
  let cursor = ifdOffset + ifdSize;
  const valueOffsets = new Map<number, number>();
  for (const entry of entries) {
    if (entry.bytes.byteLength > 4) {
      cursor = alignUp(cursor, entry.align);
      valueOffsets.set(entry.tag, cursor);
      cursor += entry.bytes.byteLength;
    }
  }
  const pixelDataOffset = alignUp(cursor, 8);
  const totalBytes = pixelDataOffset + pixelBytes;
  if (totalBytes > 0xffffffff) throw new Error('Raster exceeds the 4 GiB classic GeoTIFF file size limit');

  const stripEntry = entries.find(entry => entry.tag === 273)!;
  stripEntry.bytes = longBytes([pixelDataOffset]);

  const buffer = new ArrayBuffer(totalBytes);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // TIFF header: little-endian ('II'), version 42, first IFD at byte 8.
  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  view.setUint16(pos, entries.length, true);
  pos += 2;
  for (const entry of entries) {
    view.setUint16(pos, entry.tag, true);
    view.setUint16(pos + 2, entry.type, true);
    view.setUint32(pos + 4, entry.count, true);
    if (entry.bytes.byteLength <= 4) {
      bytes.set(entry.bytes, pos + 8);
    } else {
      const offset = valueOffsets.get(entry.tag)!;
      view.setUint32(pos + 8, offset, true);
      bytes.set(entry.bytes, offset);
    }
    pos += 12;
  }
  view.setUint32(pos, 0, true);

  if (hostLittleEndian) {
    bytes.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength), pixelDataOffset);
  } else {
    for (let index = 0; index < values.length; index++) {
      view.setFloat64(pixelDataOffset + index * 8, values[index]!, true);
    }
  }
  return buffer;
}

export function frameInstant(frame: NetCDFFrame): number | undefined {
  if (frame.times.length) return frame.times[frame.timeIndex];
  return Number.isFinite(frame.asset.start) ? frame.asset.start : undefined;
}

export function geoTIFFFilename(name: string, frame: NetCDFFrame, annual = false): string {
  const base = name.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'computed-raster';
  const instant = frameInstant(frame);
  if (instant === undefined || !Number.isFinite(instant)) return `${base}.tif`;
  const stamp = annual ? String(new Date(instant).getUTCFullYear())
    : instant % 86400000 === 0 ? new Date(instant).toISOString().slice(0, 10)
      : new Date(instant).toISOString().replace(/:/g, '-').replace(/\.\d{3}Z$/, 'Z');
  return `${base}_${stamp}.tif`;
}

/**
 * Reads the currently selected time slice (`frame.timeIndex`) of a raster frame chunk-by-chunk with bounded
 * concurrency and encodes it as a north-up Float64 GeoTIFF.
 */
export async function exportFrameGeoTIFF(frame: NetCDFFrame, options: ExportFrameGeoTIFFOptions = {}): Promise<ArrayBuffer> {
  const layout = rasterLayout(frame);
  const { extent, dx, dy, width, height, columns, rows } = layout;
  const maxBytes = options.maxBytes ?? defaultMaxGeoTIFFBytes;
  const pixelBytes = width * height * Float64Array.BYTES_PER_ELEMENT;
  if (pixelBytes > maxBytes) {
    throw new Error(`Raster is too large to export as GeoTIFF (${width} × ${height} pixels).`);
  }

  const { variable, axes } = frame;
  const values = new Float64Array(width * height).fill(NaN);
  const timeChunk = axes.time < 0 ? 0 : Math.floor(frame.timeIndex / variable.chunks[axes.time]!);
  const tasks: [number, number][] = [];
  for (let chunkY = 0; chunkY < rows; chunkY++) {
    for (let chunkX = 0; chunkX < columns; chunkX++) tasks.push([chunkX, chunkY]);
  }

  const concurrency = Math.max(1, Math.min(options.concurrency ?? defaultExportConcurrency, tasks.length || 1));
  let nextTask = 0;
  const worker = async () => {
    while (nextTask < tasks.length) {
      options.signal?.throwIfAborted();
      const [chunkX, chunkY] = tasks[nextTask++]!;
      const indices = variable.dims.map((_, axis) => axis === axes.x ? chunkX : axis === axes.y ? chunkY : axis === axes.time ? timeChunk : 0);
      const chunk = await frame.client.chunk(frame.asset.href, variable.name, indices);
      options.signal?.throwIfAborted();
      const strides = chunk.shape.map((_, axis) => chunk.shape.slice(axis + 1).reduce((size, length) => size * length, 1));
      const timeOffset = axes.time < 0 ? 0 : (frame.timeIndex - chunk.origin[axes.time]!) * strides[axes.time]!;
      const xStart = chunk.origin[axes.x]!, xLen = chunk.shape[axes.x]!;
      const yStart = chunk.origin[axes.y]!, yLen = chunk.shape[axes.y]!;
      for (let ly = 0; ly < yLen; ly++) {
        const sourceY = yStart + ly;
        if (sourceY < 0 || sourceY >= height) continue;
        const imageY = dy < 0 ? sourceY : height - 1 - sourceY;
        const rowBase = imageY * width;
        const yOffset = timeOffset + ly * strides[axes.y]!;
        for (let lx = 0; lx < xLen; lx++) {
          const sourceX = xStart + lx;
          if (sourceX < 0 || sourceX >= width) continue;
          const imageX = dx > 0 ? sourceX : width - 1 - sourceX;
          const raw = chunk.values[yOffset + lx * strides[axes.x]!]!;
          values[rowBase + imageX] = Number.isFinite(raw) ? raw : NaN;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const instant = frameInstant(frame);
  const units = typeof variable.attrs.units === 'string' && variable.attrs.units.trim() ? variable.attrs.units.trim() : undefined;
  const description = options.name?.trim() || rasterVariableLabel(frame);
  return encodeGeoTIFF(values, {
    width,
    height,
    extent: extent as [number, number, number, number],
    pixelScale: [Math.abs(dx), Math.abs(dy)],
    projection: frame.info.projection,
    units,
    description,
    time: instant !== undefined && Number.isFinite(instant) ? new Date(instant).toISOString() : undefined,
  });
}
