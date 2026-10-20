import { fromUrl, type GeoTIFFImage } from 'geotiff';
import { cfValueType, normalizeGeoTIFFNoData } from '@observatory/data/ndarray';
import type { NetCDFInfo } from './netcdf-client';

/**
 * Tiled, north-up, single-band GeoTIFFs. Full-file fallback is deliberately disabled. `missing` adds declared missing
 * values to the native nodata; like CF `missing_value` and GDAL nodata they are stored (packed) values, compared before
 * `SCALE`/`OFFSET` are applied.
 */
export async function openCOGRaster(href: string, missing: readonly number[] = []) {
  const controller = new AbortController();
  const options = { allowFullFile: false, blockSize: 65536, cacheSize: 128 };
  const tiff = await fromUrl(href, options, controller.signal);
  try {
    const base = await tiff.getImage();
    const keys = base.getGeoKeys();
    const epsg: unknown = keys?.ProjectedCSTypeGeoKey ?? keys?.GeographicTypeGeoKey;
    if (epsg !== 3067 && epsg !== 4326) throw new Error(`Unsupported GeoTIFF CRS: EPSG:${String(epsg)}`);
    const projection = `EPSG:${epsg}`;
    const [x, y] = base.getOrigin();
    const [dx, dy] = base.getResolution();
    if (![x, y, dx, dy].every(Number.isFinite) || dx! <= 0 || dy! >= 0 || base.getFileDirectory().hasTag('ModelTransformation')) {
      throw new Error('GeoTIFF requires a north-up, unrotated grid');
    }
    const metadata = await base.getGDALMetadata(0);
    const packing = (values: Record<string, unknown> | null | undefined, inherited = { scale: 1, offset: 0 }) => {
      const scale = values?.SCALE === undefined ? inherited.scale : Number(values.SCALE);
      const offset = values?.OFFSET === undefined ? inherited.offset : Number(values.OFFSET);
      if (!Number.isFinite(scale) || !Number.isFinite(offset)) throw new Error('Invalid GeoTIFF scale or offset');
      return { scale, offset };
    };
    const basePacking = packing(metadata);
    const images: GeoTIFFImage[] = [];
    // GDAL writes SCALE/OFFSET on the full-resolution image; an overview declaring its own takes precedence.
    const packings: { scale: number; offset: number }[] = [];
    const levels: NetCDFInfo[] = [];
    const count = await tiff.getImageCount();
    for (let index = 0; index < count; index++) {
      const image = await tiff.getImage(index);
      const subfile = Number(image.getFileDirectory().getValue('NewSubfileType') ?? 0);
      if (subfile & 4) throw new Error('GeoTIFF internal masks are not supported');
      if (index > 0 && !(subfile & 1)) throw new Error('GeoTIFF contains non-overview images');
      if (!image.isTiled || image.getSamplesPerPixel() !== 1) throw new Error('GeoTIFF requires one tiled data band');
      const width = image.getWidth(), height = image.getHeight();
      const stepX = dx! * base.getWidth() / width, stepY = dy! * base.getHeight() / height;
      if (index && (width >= images[index - 1]!.getWidth() || height >= images[index - 1]!.getHeight())) throw new Error('Invalid GeoTIFF overview order');
      const coords = [
        { name: 'x', dim: 'x', values: Float64Array.from({ length: width }, (_, i) => x! + (i + 0.5) * stepX), attrs: { axis: 'X', units: epsg === 4326 ? 'degrees_east' : 'm' } },
        { name: 'y', dim: 'y', values: Float64Array.from({ length: height }, (_, i) => y! + (i + 0.5) * stepY), attrs: { axis: 'Y', units: epsg === 4326 ? 'degrees_north' : 'm' } },
      ];
      levels.push({ projection, coords, variables: [{ name: 'band_1', dims: ['y', 'x'], shape: [height, width],
        chunks: [image.getTileHeight(), image.getTileWidth()], nativeChunks: true,
        attrs: { ...(typeof metadata?.UNITTYPE === 'string' ? { units: metadata.UNITTYPE } : {}),
          ...(typeof metadata?.DESCRIPTION === 'string' ? { long_name: metadata.DESCRIPTION } : {}) } }] });
      images.push(image);
      packings.push(index ? packing(await image.getGDALMetadata(0), basePacking) : basePacking);
    }
    const info: NetCDFInfo = { ...levels[0]!, overviews: levels.slice(1) };
    return {
      info,
      dispose() { controller.abort(); },
      async readChunk(name: string, indices: readonly number[], level = 0) {
        const image = images[level];
        if (name !== 'band_1' || !image || indices.length !== 2 || indices.some(i => !Number.isSafeInteger(i) || i < 0)) throw new Error('Invalid GeoTIFF tile request');
        const row = indices[0]! * image.getTileHeight(), column = indices[1]! * image.getTileWidth();
        if (row >= image.getHeight() || column >= image.getWidth()) throw new Error('GeoTIFF tile outside raster');
        const width = Math.min(image.getTileWidth(), image.getWidth() - column), height = Math.min(image.getTileHeight(), image.getHeight() - row);
        const raw = await image.readRasters({ window: [column, row, column + width, row + height], samples: [0], interleave: true, signal: controller.signal });
        const isFloat32 = raw instanceof Float32Array;
        const rawNodata = image.getGDALNoData() ?? base.getGDALNoData();
        const nodata = rawNodata !== null && rawNodata !== undefined ? normalizeGeoTIFFNoData(rawNodata, isFloat32) : undefined;
        const missingSentinels = missing.map(sentinel => normalizeGeoTIFFNoData(sentinel, isFloat32));
        const { scale, offset } = packings[level]!;
        // Unscaled float32 and small-integer tiles stay float32; scaled values are computed in float64.
        const decode = (value: number) => value === nodata || missingSentinels.includes(value) ? NaN : value * scale + offset;
        const values = scale === 1 && offset === 0 && cfValueType(raw as unknown as ArrayLike<number>, {}) === 'float32' ? Float32Array.from(raw as unknown as ArrayLike<number>, decode) : Float64Array.from(raw as unknown as ArrayLike<number>, decode);
        return { values, shape: [height, width], origin: [row, column] };
      },
    };
  } catch (error) { controller.abort(); throw error; }
}
