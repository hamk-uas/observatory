import { afterEach, expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { variableDisplayDefaults, type VariableDisplayPreset } from '../src/viewer/display-presets';
import { cubeMetadata, inspectNetCDFFeature } from '../src/viewer/netcdf-source';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import { createViewerContext } from '../src/viewer/context';

const info: NetCDFInfo = {
  coords: [
    { name: 'time', dim: 'time', values: new Float64Array([0]), attrs: { units: 'days since 2021-07-01', calendar: 'proleptic_gregorian' } },
    { name: 'lat', dim: 'lat', values: new Float64Array([60, 61]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: new Float64Array([24, 25]), attrs: { units: 'degrees_E' } },
  ],
  variables: [{ name: 'xch4', dims: ['time', 'lat', 'lon'], shape: [1, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'ppbv' } }],
};
const xch4 = { id: 'xch4', standardName: 'dry_atmosphere_mole_fraction_of_methane', unit: 'ppbv', colorScale: 'sequential', colorRange: [1500, 2100] } as const;
afterEach(() => { vi.restoreAllMocks(); });

function feature(definition: Record<string, unknown>) {
  const metadata = cubeMetadata(info);
  metadata['cube:variables'].xch4 = { ...metadata['cube:variables'].xch4, ...definition };
  return new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/f.json', properties: {}, assets: {
    data: { href: 'f.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2021-07-01T00:00:00Z', end_datetime: '2021-07-01T23:59:59Z', ...metadata },
  } }));
}
const inspect = (definition: Record<string, unknown>, presets: readonly VariableDisplayPreset[] = [xch4]) => inspectNetCDFFeature(feature(definition), href => href,
  { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() }, vi.fn(), createViewerContext({ displayPresets: presets }).sourceAdapters);

it('gives raster variables the display defaults of their CF standard name and unit, without STAC display fields', async () => {
  const source = await inspect({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' });
  expect(source.variables[0]!.metadata).toMatchObject({ 'viewer:color-scale': 'sequential', 'viewer:color-range': [1500, 2100] });
  // Another unit or quantity gets no preset: ranges are never converted or guessed.
  expect((await inspect({ 'cf:standard_name': xch4.standardName, unit: 'ppm' })).variables[0]!.metadata?.['viewer:color-range']).toBeUndefined();
  expect((await inspect({ 'cf:standard_name': 'air_temperature', unit: 'ppbv' })).variables[0]!.metadata?.['viewer:color-range']).toBeUndefined();
  // Display metadata a source supplies itself takes precedence.
  expect(variableDisplayDefaults({ 'cf:standard_name': xch4.standardName, unit: 'ppbv', 'viewer:color-range': [0, 1] }, [xch4])).toBeUndefined();
});

it('applies only the presets of a viewer context and rejects duplicate ids and invalid ranges', async () => {
  const narrow = { ...xch4, colorRange: [1700, 2000] } as const;
  expect(variableDisplayDefaults({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' }, [narrow])).toEqual({ 'viewer:color-scale': 'sequential', 'viewer:color-range': [1700, 2000] });
  expect((await inspect({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' }, [])).variables[0]!.metadata?.['viewer:color-range']).toBeUndefined();
  expect(createViewerContext().sourceAdapters).toEqual([]);
  expect(createViewerContext({ displayPresets: [xch4] }).sourceAdapters.map(adapter => adapter.name)).toEqual(['observatory:variable-display-presets']);
  expect(() => createViewerContext({ displayPresets: [xch4, narrow] })).toThrow('Duplicate display preset');
  expect(() => createViewerContext({ displayPresets: [{ ...xch4, id: 'divergent', colorScale: 'divergent', colorRange: [-1, 2] }] })).toThrow('Invalid display preset divergent');
});
