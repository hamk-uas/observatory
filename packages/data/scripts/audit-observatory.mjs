import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { XMLParser } from 'fast-xml-parser';
import './generate-schemas.mjs';

const root = new URL('../../../', import.meta.url);
// `--name <catalog>` audits the STAC mirror temp/<catalog>-stac/ into docs/audits/<catalog>-stac/.
const nameArgument = process.argv.indexOf('--name');
const catalogName = nameArgument > 0 && process.argv[nameArgument + 1] ? process.argv[nameArgument + 1] : 'catalog';
const xml = readFileSync(new URL('temp/cf-standard-name-table-v95.xml', root), 'utf8');
const vocabulary = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false }).parse(xml).standard_name_table;
assert.equal(Number(vocabulary.version_number), 95);
const names = new Map(vocabulary.entry.map(entry => [entry.id, entry]));
const used = new Map();
const containers = new Map();
const inventory = new Map();
const cfSource = 'https://raw.githubusercontent.com/cf-convention/vocabularies/refs/heads/main/docs/cf-standard-names/version/95/cf-standard-name-table.xml';
const modifierSource = 'https://cfconventions.org/Data/cf-conventions/cf-conventions-1.7/build/apc.html';
const modifiers = { detection_minimum: 'u', number_of_observations: '1', standard_error: 'u', status_flag: null };
const escape = value => value.replaceAll('~', '~0').replaceAll('/', '~1');
const signature = variable => [variable.name, variable.title ?? '', variable.description ?? ''];
const asciiUnit = value => value.normalize('NFKC').replaceAll('\u03bc', 'u').replaceAll('\u2212', '-').replaceAll('\u00b0C', 'degree_Celsius').replaceAll('\u00b0', 'degree');

function review(variable, kind) {
  const { name, description = '', unit = '' } = variable;
  const add = {};
  const result = { signature: signature(variable), unit, add, note: '', unitCheck: 'No CF unit equivalence asserted.' };
  const table = kind === 'table:columns';
  if (table) add['obs:role'] = /^(TIMESTAMP|SamplingStart|SamplingEnd|Id)$/.test(name) ? 'coordinate'
    : /flag|standard deviation|standard error|uncertainty|number of points|gapfilling method/i.test(description) ? 'ancillary'
      : /^(licor_|.*_lag$|err_packet$|eta$|theta$|beta$)/.test(name) ? 'diagnostic' : 'measurement';
  function cf(standardName, canonicalUnit, unitCheck, normalizedUnit, condition) {
    const base = standardName.split(' ')[0];
    const modifier = standardName.split(' ')[1];
    const entry = names.get(base);
    assert(entry, `Missing CF v95 entry: ${base}`);
    assert(!modifier || modifier in modifiers, `Invalid modifier: ${modifier}`);
    assert.equal(entry.canonical_units, canonicalUnit, base);
    used.set(base, { name: base, canonicalUnit, description: entry.description });
    result.unitCheck = unitCheck;
    if (normalizedUnit && normalizedUnit !== unit) add.unit = normalizedUnit;
    if (condition) {
      result.candidate = { 'cf:standard_name': standardName };
      result.note = condition;
    } else add['cf:standard_name'] = standardName;
  }
  const normalized = asciiUnit(unit);
  const gasNames = { co2: 'carbon_dioxide', ch4: 'methane', co: 'carbon_monoxide', n2o: 'nitrous_oxide' };
  if (gasNames[name] && /dry air mole fraction/.test(description)) {
    const scale = /ppm/.test(unit) ? 'ppm' : /ppb/.test(unit) ? 'ppb' : undefined;
    if (scale) cf(`mole_fraction_of_${gasNames[name]}_in_dry_air`, '1', `${scale} is dimensionless: multiply by ${scale === 'ppm' ? '1e-6' : '1e-9'} for canonical 1. Preserve scaled values.`, scale);
  } else if ((name === 'AT' && description === 'air temperature') || (name === 'av_t' && /air temperature/.test(description))) {
    cf('air_temperature', 'K', 'degree_Celsius is convertible to K: add 273.15 for absolute temperature; no offset for differences. Keep values unchanged when cleaning the unit label.', 'degree_Celsius');
  } else if (name === 'AP' && description === 'air pressure') {
    cf('air_pressure', 'Pa', 'hPa is convertible to Pa: multiply by 100.', 'hPa');
  } else if (name === 'RH' && description === 'relative humidity') {
    cf('relative_humidity', '1', '% is dimensionless: multiply by 0.01 for canonical 1.', '%');
  } else if ((name === 'WS' || /^U(_460)?$/.test(name)) && /wind speed/i.test(description)) {
    cf('wind_speed', 'm s-1', 'm/s and m s-1 are identical units.', 'm s-1');
  } else if (/^(WD|wind_dir(_460)?)$/.test(name) && /wind direction/i.test(description)) {
    cf('wind_from_direction', 'degree', 'Degrees match canonical degree; direction convention is not established by units.', 'degree', 'Confirm direction FROM true north (not direction TO or a local reference) before adding this CF name.');
  } else if (/^MO_length(_460)?$/.test(name)) {
    cf('atmosphere_obukhov_length', 'm', 'm matches canonical m; negative values are allowed.');
  } else if (/^u_star(_460)?$/.test(name)) {
    cf('magnitude_of_surface_friction_velocity_in_air', 'm s-1', 'm s-1 matches; confirm magnitude and surface-layer interpretation.', 'm s-1', 'Confirm this friction velocity is the surface friction-velocity magnitude.');
  } else if (/^(H|LE)(_460|_gapf)?$/.test(name) && /heat flux/.test(description)) {
    cf(name.startsWith('H') ? 'surface_upward_sensible_heat_flux' : 'surface_upward_latent_heat_flux', 'W m-2', 'W m-2 matches canonical W m-2.', 'W m-2', 'Confirm upward-positive surface flux and whether storage correction is part of this quantity. If downward-positive, use the corresponding surface_downward name instead.');
  } else if (/^(F_c(_460)?|NEE|CO2_flux_net)$/.test(name)) {
    cf('surface_upward_mole_flux_of_carbon_dioxide', 'mol m-2 s-1', `${normalized.startsWith('umol') ? 'umol = 1e-6 mol' : 'mol matches mol'}; sign and flux components require confirmation.`, normalized, 'Confirm upward-positive net CO2 exchange at the surface, including the stated storage/processing convention. Do not infer the sign from NEE alone.');
  } else if (/^(E(_460)?|ET_gapf)$/.test(name)) {
    cf('water_evapotranspiration_flux', 'kg m-2 s-1', 'INCOMPATIBLE as written: mmol m-2 s-1 is amount flux, CF requires mass flux. Converting H2O values requires multiplication by approximately 18.01528e-6 kg/mmol, not a unit-label edit.', undefined, 'Only after actual H2O molar-to-mass data conversion and confirming evapotranspiration semantics. No CF field or unit replacement is recommended for the existing values.');
  } else if (name === 'GPP') {
    cf('gross_primary_productivity_of_biomass_expressed_as_carbon', 'kg m-2 s-1', 'INCOMPATIBLE as written: umol CO2 is not kg C. Multiply values by the verified carbon molar mass (approximately 12.0107e-9 kg C/umol) before using mass-based CF metadata.', undefined, 'Requires actual data conversion to carbon mass per area per time and confirmation of the productivity sign convention.');
  } else if (name === 'av_c') {
    cf('mole_fraction_of_carbon_dioxide_in_air', '1', 'ppm = 1e-6; source says concentration, but units indicate mole fraction.', 'ppm', 'Confirm wet-air versus dry-air basis. Use mole_fraction_of_carbon_dioxide_in_dry_air instead if dry-air corrected.');
  } else if (name === 'av_h') {
    cf('mole_fraction_of_water_vapor_in_air', '1', 'mmol mol-1 = 1e-3, dimensionless.', 'mmol mol-1', 'Confirm denominator is total air, not dry-air mixing ratio.');
  } else if (name === 'av_CPC') {
    cf('number_concentration_of_ambient_aerosol_particles_in_air', 'm-3', '10^3 cm-3 = 1e9 m-3. Preserve that scale.', undefined, 'Confirm ambient (not dried or standard-condition) concentration and particle-size definition; current CPC metadata does not establish them.');
  } else if (name.startsWith('CH4_column_volume_mixing_ratio_dry_air')) {
    const error = name.endsWith('_uncertainty');
    cf(`dry_atmosphere_mole_fraction_of_methane${error ? ' standard_error' : ''}`, '1', 'ppbv is a volume fraction, dimensionless with scale 1e-9; its mole-fraction equivalence assumes the gas-mixture convention.', undefined, error ? 'Confirm absolute one-standard-error uncertainty (systematic and statistical), not interval width, retrieval spread or relative error. Confirm any multiplier.' : 'Confirm column volume fraction is the dry-column mole fraction, not a partial-layer or wet-air quantity.');
  } else if (/^(CO_column_number_density|tropospheric_NO2_column_number_density)/.test(name)) {
    const no2 = name.startsWith('tropospheric');
    cf(`${no2 ? 'troposphere_mole_content_of_nitrogen_dioxide' : 'atmosphere_mole_content_of_carbon_monoxide'}${name.endsWith('_uncertainty') ? ' standard_error' : ''}`, 'mol m-2', `${unit}: if E/P mean exa/peta molecules, factors to mol m-2 are 1e22/6.02214076e23 and 1e19/6.02214076e23 respectively. This requires conversion of values. NO2 value and uncertainty labels differ by 1000 (P versus E); verify against data before use.`, undefined, 'Provider review required: nonstandard E/P unit notation, column boundaries, conversion of molecule counts to moles, and (for uncertainty) standard-error interpretation.');
  } else if (name.startsWith('solar_induced_fluorescence')) {
    cf(`toa_outgoing_radiance_per_unit_wavelength_due_to_solar_induced_fluorescence${name.endsWith('_uncertainty') ? ' standard_error' : ''}`, 'W m-2 sr-1 m-1', 'mW m-2 sr-1 nm-1 = 1e6 W m-2 sr-1 m-1; dimensionally compatible, retain the spectral unit scale.', undefined, 'Confirm top-of-atmosphere outgoing spectral radiance, wavelength and viewing direction; for uncertainty also confirm absolute standard error and multiplier.');
  }
  if (/^std_|^Stdev$|-Stdev$|_std$/.test(name)) {
    result.note = 'Statistical spread, not measurement uncertainty: do not use the standard_error modifier. CF standard_deviation is a cell method requiring the actual sample/aggregation axis. Confirm units if absent or labelled a.u.; do not infer them from a companion.';
    if (['std_u', 'std_v'].includes(name)) result.note += ' Rotated fluctuations must not be paired automatically with unrotated av_u/av_v.';
    if (name === 'std_c') result.note += ' This describes concentration, not uncertainty of F_c.';
  }
  if (/Flag$|^Qc_/.test(name)) result.note = 'Flag codes need published meanings; do not invent good/bad rankings or bit masks. CF status_flag describes quality OR other status, not necessarily quality.';
  if (/NbPoints$/.test(name)) {
    add.unit = '1';
    result.unitCheck = 'Count is dimensionless (1). The current unit label is a column name, not a unit.';
  }
  if (/^(TIMESTAMP|SamplingStart|SamplingEnd)$/.test(name)) {
    result.note = 'ISO/UTC labels describe timestamps, not physical units. Preserve the timestamp encoding and UTC statement in description; no numeric CF time unit is inferred.';
  }
  if (/^(predicted_flux|mip_|estimated_prediction|lateral_flux)/.test(name)) {
    result.note = 'No title/description in this snapshot. Confirm geographic aggregation, flux sign, ensemble/statistic meaning and interval confidence level. A total MtCO2/day rate is not a per-area CF flux; do not infer error bars from std/min/max/upper/lower names.';
    result.unitCheck = 'MtCO2/day is a CO2 mass rate (approximately 1e9/86400 kg/s), not mol m-2 s-1 or kg m-2 s-1. Spatial support is missing.';
  }
  if (/^(MeasUnc|WeightedStdErr)$/.test(name)) result.note = 'Radiocarbon uncertainty: verify isotope reference, normalization, physical unit and uncertainty multiplier. WeightedStdErr states standard error but its unit label does not; MeasUnc does not establish standard error. No generic CO2 name is appropriate.';
  if (!result.note && !add['cf:standard_name']) result.note = 'No justified CF assignment from the reviewed metadata. Preserve the source quantity and unit; provider confirmation or a more specific vocabulary is needed. This does not claim that CF has no possible name.';
  return result;
}

function reviewContainer(kind, variables, file, path) {
  const columns = variables.map(variable => review(variable, kind));
  const indexOf = name => variables.findIndex(variable => variable.name === name);
  function relate(parent, target, relation) {
    const parentIndex = indexOf(parent);
    const targetIndex = indexOf(target);
    if (parentIndex < 0 || targetIndex < 0 || kind !== 'table:columns') return;
    (columns[parentIndex].add['obs:related'] ??= []).push({ column: target, relation });
  }
  if (file.includes('/smear-data/')) {
    for (const parent of ['H', 'LE', 'F_c', 'tau', 'F_CPC']) {
      const target = `Qc_${parent}`;
      relate(parent, target, 'quality_flag');
      const index = indexOf(target);
      if (index >= 0) columns[index].add['obs:categories'] = ['good', 'mediocre', 'bad'].map((meaning, value) => ({ value, meaning }));
    }
    for (const [parent, target] of [['NEE', 'Qc_gapf_NEE'], ['H_gapf', 'Qc_gapf_H'], ['ET_gapf', 'Qc_gapf_ET']]) {
      relate(parent, target, 'processing_flag');
      const index = indexOf(target);
      if (index >= 0) {
        columns[index].add['obs:categories'] = ['measured_flux_with_storage_change', 'nonlinear_regressions', 'mean_diurnal_variability'].map((meaning, value) => ({ value, meaning }));
        columns[index].note = 'These codes describe gapfilling methods, not a quality ranking.';
      }
    }
    for (const [parent, target] of [['av_t', 'std_t'], ['av_c', 'std_c'], ['av_h', 'std_h'], ['av_CPC', 'std_CPC'], ['licor_t_av', 'licor_t_std'], ['licor_p_av', 'licor_p_std']]) relate(parent, target, 'standard_deviation');
  }
  if (file.includes('/fmi-icos-stac/')) {
    for (const parent of ['AT', 'RH', 'WS', 'WD', 'AP']) {
      for (const [suffix, relation] of [['Stdev', 'standard_deviation'], ['NbPoints', 'number_of_observations'], ['Flag', 'quality_flag']]) {
        relate(parent, `${parent}-${suffix}`, relation);
        const parentIndex = indexOf(parent);
        const targetIndex = indexOf(`${parent}-${suffix}`);
        const standardName = columns[parentIndex]?.add['cf:standard_name'];
        if (targetIndex >= 0 && standardName && suffix === 'NbPoints') columns[targetIndex].add['cf:standard_name'] = `${standardName} number_of_observations`;
      }
    }
    const gases = variables.filter(variable => /^(co2|ch4|co|n2o|h2|sf6|o2|14[Cc]|delta18o_co2|delta13c_co2)$/.test(variable.name));
    if (gases.length === 1) {
      const parent = gases[0].name;
      relate(parent, 'Flag', 'quality_flag');
      relate(parent, 'NbPoints', 'number_of_observations');
      const spread = indexOf('Stdev');
      if (spread >= 0 && /standard deviation of gas mole fraction/.test(variables[spread].description)) relate(parent, 'Stdev', 'standard_deviation');
      const standardName = columns[indexOf(parent)].add['cf:standard_name'];
      if (standardName && indexOf('NbPoints') >= 0) columns[indexOf('NbPoints')].add['cf:standard_name'] = `${standardName} number_of_observations`;
    }
  }
  if (file.includes('/lu_15/')) {
    const categories = {
      Prod_cl: [[1, 'unproductive'], [2, 'productive_young_stand'], [3, 'low_productivity'], [4, 'medium_productivity'], [5, 'productive']],
      Maintype: [[1, 'mineral_soil_forest'], [2, 'spruce_mire'], [3, 'pine_mire'], [4, 'open_mire']],
      Fer_Maati: [[14, 'herb_rich'], [33, 'vaccinium_myrtillus'], [56, 'vaccinium_vitis_idaea'], [72, 'dwarf_shrub'], [92, 'cladina'], [120, 'organic_soil_agricultural_field'], [130, 'abandoned_field_on_peat_soil'], [140, 'mineral_soil']],
    };
    for (const [name, values] of Object.entries(categories)) {
      const index = indexOf(name);
      if (index >= 0) columns[index].add['obs:categories'] = values.map(([value, meaning]) => ({ value, meaning }));
    }
    const unitChecks = {
      'm/ha': 'Ditch length per land area: 1 m/ha = 1e-4 m-1, not a distance.',
      'm2/ha': 'Area per land area: 1 m2/ha = 1e-4, dimensionless; not a plain area.',
      'm3/ha': 'Stand volume per land area: 1 m3/ha = 1e-4 m; dimensional equivalence to length does NOT mean tree height.',
      cm: 'Centimetres: 1 cm = 0.01 m. Breast-height diameter is not tree height.',
      dm: 'Decimetres: 1 dm = 0.1 m. This H is dominant tree height, not sensible heat flux.',
      years: 'Tree age in years; calendar/year-length convention needs definition before a seconds conversion.',
      'degree Celsius days': 'Accumulated temperature excess above a 5 degree Celsius threshold, integrated over days. Not absolute air_temperature; no 273.15 offset applies to the excess.',
      m: 'Metres, a length; preserve the segment-perimeter meaning.',
      m2: 'Square metres, an area; preserve the segment-area meaning.',
    };
    for (const column of columns) if (unitChecks[column.unit]) column.unitCheck = unitChecks[column.unit];
  }
  const identity = JSON.stringify([kind, variables.map(signature)]);
  containers.set(identity, { kind, columns });
  for (const [index, variable] of variables.entries()) {
    const key = JSON.stringify([...signature(variable), variable.unit ?? '']);
    const entry = inventory.get(key) ?? { ...variable, review: columns[index], occurrences: [] };
    entry.occurrences.push({ file, path: `${path}/${index}` });
    inventory.set(key, entry);
  }
}

let documents = 0;
const mirror = new URL(`temp/${catalogName}-stac/`, root);
function visit(node, file, path = '') {
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) {
    const childPath = `${path}/${escape(key)}`;
    if (['table:columns', 'cube:variables'].includes(key)) {
      const variables = Object.entries(value).map(([name, variable]) => ({ ...variable, name: variable.name ?? name }));
      reviewContainer(key, variables, file, childPath);
    } else visit(value, file, childPath);
  }
}
for (const file of readdirSync(mirror, { recursive: true }).filter(file => file.endsWith('.json')).sort()) {
  documents++;
  visit(JSON.parse(readFileSync(new URL(file.replaceAll('\\', '/'), mirror), 'utf8')), file.replaceAll('\\', '/'));
}
const source = { cfVersion: 95, cfSource, modifierSource, sha256: createHash('sha256').update(xml).digest('hex') };
const output = new URL(`docs/audits/${catalogName}-stac/`, root);
mkdirSync(output, { recursive: true });
writeFileSync(new URL('../src/observatory-variable-hints.json', import.meta.url), `${JSON.stringify({ ...source, containers: [...containers.values()] }, null, 2)}\n`);
writeFileSync(new URL('variable-audit.json', output), `${JSON.stringify({ ...source, documents, distinctVariables: inventory.size, modifiers, vocabulary: [...used.values()], variables: [...inventory.values()] }, null, 2)}\n`);
const cell = value => String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
const rows = [...inventory.values()].map(entry => `| ${cell(entry.name)} | ${cell(entry.title || entry.description)} | ${cell(entry.unit)} | ${cell(entry.review.add['cf:standard_name'] ?? (entry.review.candidate ? `REVIEW: ${entry.review.candidate['cf:standard_name']}` : 'Withheld'))} | ${cell(entry.review.unitCheck)} ${cell(entry.review.note)} | ${entry.occurrences.length} |`);
writeFileSync(new URL('variable-audit.md', output), `# ${catalogName} variable audit\n\n${documents} mirrored documents; ${inventory.size} distinct name/title/description/unit signatures. Sources: [CF v95](${cfSource}) and [CF 1.7 modifiers](${modifierSource}). XML SHA-256: ${source.sha256}.\n\nThis is a metadata audit, not a check of CSV/NetCDF values. REVIEW candidates must not be applied until their stated conditions are resolved. Compatible scaled units do not require changing values; quantity conversions do. No upstream documents were modified. Exact occurrence paths and reviewed CF definitions are in variable-audit.json. No full CF vocabulary is shipped to the browser.\n\n| Variable | Source title/description | Source unit | CF assignment | Unit check and qualifications | Occurrences |\n| --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`);
console.log(JSON.stringify({ documents, distinctVariables: inventory.size, containers: containers.size, cfEntries: used.size }));

if (process.argv.includes('--check-hints')) {
  const { default: Ajv } = await import('ajv');
  const { default: addFormats } = await import('ajv-formats');
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const schema = JSON.parse(readFileSync(new URL('../src/schemas/observatory/schema.json', import.meta.url), 'utf8'));
  const cfSchema = JSON.parse(readFileSync(new URL('../src/schemas/stac-extensions/cf/v1.0.0/schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(cfSchema);
  const validate = ajv.compile(schema);
  const handoff = [];
  let patchCount = 0;
  const getPatches = findings => findings.flatMap(finding => [...finding.recommendation.matchAll(/```json\n([\s\S]*?)\n```/g)]
    .flatMap(match => { const value = JSON.parse(match[1]); return Array.isArray(value) ? value : []; }));
  for (const file of readdirSync(mirror, { recursive: true }).filter(file => file.endsWith('.json')).sort()) {
    const path = file.replaceAll('\\', '/');
    const doc = JSON.parse(readFileSync(new URL(path, mirror), 'utf8'));
    const findings = lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata');
    if (!findings.length) continue;
    const patches = getPatches(findings);
    handoff.push({ file: path, patches, findings });
    for (const patch of patches) {
      const parts = patch.path.slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'));
      const key = parts.pop();
      const target = parts.reduce((value, part) => value[part], doc);
      if (patch.op === 'remove') delete target[key];
      else if (key === '-') target.push(patch.value);
      else target[key] = patch.value;
    }
    patchCount += patches.length;
    if (doc.stac_extensions?.includes(schema.$id)) assert(validate(doc), `${file}: ${JSON.stringify(validate.errors)}`);
    assert.equal(getPatches(lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata')).length, 0, `${file}: repeated patches`);
  }
  writeFileSync(new URL('scan-hints.json', output), `${JSON.stringify({ warning: 'Observatory uses a mutable development schema, not a versioned release. Verify deployment before adoption and retain a commit-pinned snapshot. Conditional candidates are not patches. No input document was modified.', documents: handoff }, null, 2)}\n`);
  console.log(JSON.stringify({ documentsWithHints: handoff.length, unconditionalPatches: patchCount, checks: 'Schema-valid; patch-idempotent; no input changes.' }));
}