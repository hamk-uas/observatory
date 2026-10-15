import { afterEach, expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { registerVariableDisplayPreset, variableDisplayDefaults, variableDisplayPresets } from '../src/viewer/display-presets';
import { cubeMetadata, inspectNetCDFFeature } from '../src/viewer/netcdf-source';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';

const info: NetCDFInfo = {
  coords: [
    { name: 'time', dim: 'time', values: new Float64Array([0]), attrs: { units: 'days since 2021-07-01', calendar: 'proleptic_gregorian' } },
    { name: 'lat', dim: 'lat', values: new Float64Array([60, 61]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: new Float64Array([24, 25]), attrs: { units: 'degrees_E' } },
  ],
  variables: [{ name: 'xch4', dims: ['time', 'lat', 'lon'], shape: [1, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'ppbv' } }],
};
const xch4 = { id: 'xch4', standardName: 'dry_atmosphere_mole_fraction_of_methane', unit: 'ppbv', colorScale: 'sequential', colorRange: [1500, 2100] } as const;
const removals: (() => void)[] = [];
afterEach(() => { removals.splice(0).forEach(remove => remove()); });

function feature(definition: Record<string, unknown>) {
  const metadata = cubeMetadata(info);
  metadata['cube:variables'].xch4 = { ...metadata['cube:variables'].xch4, ...definition };
  return new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/f.json', properties: {}, assets: {
    data: { href: 'f.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2021-07-01T00:00:00Z', end_datetime: '2021-07-01T23:59:59Z', ...metadata },
  } }));
}
const inspect = (definition: Record<string, unknown>) => inspectNetCDFFeature(feature(definition), href => href,
  { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() }, vi.fn());

it('gives raster variables the display defaults of their CF standard name and unit, without STAC display fields', async () => {
  removals.push(registerVariableDisplayPreset(xch4));
  const source = await inspect({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' });
  expect(source.variables[0]!.metadata).toMatchObject({ 'viewer:color-scale': 'sequential', 'viewer:color-range': [1500, 2100] });
  // Another unit or quantity gets no preset: ranges are never converted or guessed.
  expect((await inspect({ 'cf:standard_name': xch4.standardName, unit: 'ppm' })).variables[0]!.metadata?.['viewer:color-range']).toBeUndefined();
  expect((await inspect({ 'cf:standard_name': 'air_temperature', unit: 'ppbv' })).variables[0]!.metadata?.['viewer:color-range']).toBeUndefined();
  // Display metadata a source supplies itself takes precedence.
  expect(variableDisplayDefaults({ 'cf:standard_name': xch4.standardName, unit: 'ppbv', 'viewer:color-range': [0, 1] })).toBeUndefined();
});

it('replaces presets by id, removes them, and rejects invalid ranges', async () => {
  removals.push(registerVariableDisplayPreset(xch4));
  const remove = registerVariableDisplayPreset({ ...xch4, colorRange: [1700, 2000] });
  expect(variableDisplayPresets()).toHaveLength(1);
  expect(variableDisplayDefaults({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' })).toEqual({ 'viewer:color-scale': 'sequential', 'viewer:color-range': [1700, 2000] });
  remove();
  expect(variableDisplayPresets()).toEqual([]);
  expect((await inspect({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' })).variables[0]!.metadata?.['viewer:color-range']).toBeUndefined();
  removals.push(registerVariableDisplayPreset({ ...xch4, id: 'divergent', colorScale: 'divergent', colorRange: [-1, 2] }));
  expect(() => variableDisplayDefaults({ 'cf:standard_name': xch4.standardName, unit: 'ppbv' })).toThrow('Invalid display preset divergent');
});
