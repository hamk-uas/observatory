import { isRecord } from './document-fields.js';
import hints from './observatory-variable-hints.json';
import schema from './schemas/observatory/schema.json';
import type { STACLintFinding } from './stac-lint.js';
import { createTimeAxis, readTemporalMetadata, readVariableTemporalMetadata, sampleTime } from './temporal.js';

export const OBSERVATORY_SCHEMA_URI = schema.$id;
const CF_URI = 'https://stac-extensions.github.io/cf/v1.0.0/schema.json';
const TABLE_URI = 'https://stac-extensions.github.io/table/v1.2.0/schema.json';
const pointer = (value: string) => value.replaceAll('~', '~0').replaceAll('/', '~1');
const signature = (variable: Record<string, unknown>) => [variable.name, variable.title ?? '', variable.description ?? ''];
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

interface VariableHint {
    signature: string[];
    unit: string;
    add: Record<string, unknown>;
    candidate?: Record<string, unknown>;
    note: string;
    unitCheck: string;
}

interface HintContainer {
    kind: string;
    columns: VariableHint[];
}

interface Patch {
    op: 'add' | 'remove';
    path: string;
    value?: unknown;
}

const reviewed = new Map((hints.containers as HintContainer[]).map(container => [
    JSON.stringify([container.kind, container.columns.map(column => column.signature)]), container,
]));
const references = [
    { title: 'CF standard names v95 (audit source)', href: hints.cfSource },
    { title: 'CF standard-name modifiers', href: hints.modifierSource },
    { title: 'STAC CF Extension v1.0.0', href: 'https://github.com/stac-extensions/cf/blob/v1.0.0/README.md' },
];
const json = (value: unknown) => `\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;

export function observatoryDeclarationNote(): string {
    return `Observatory development schema: \`${OBSERVATORY_SCHEMA_URI}\`. This is a mutable work in progress, not a versioned release or an immutable production contract. Confirm the schema is deployed before adoption; record the source commit and retain a local snapshot for reproducible validation. For development adoption, append this URL to \`stac_extensions\`, preserving existing declarations.`;
}

export function lintObservatoryMetadata(doc: Record<string, unknown>): STACLintFinding[] {
    const findings: STACLintFinding[] = [];
    const needed = new Set<string>();
    function add(path: string, message: string, recommendation: string, invalid = false): void {
        findings.push({ code: invalid ? 'variable-metadata-invalid' : 'variable-metadata', path, message, recommendation,
            severity: invalid ? 'warning' : 'hint', links: references });
    }
    function checkRelations(columns: Record<string, unknown>[], basePath: string): void {
        const counts = new Map<unknown, number>();
        for (const column of columns) counts.set(column.name, (counts.get(column.name) ?? 0) + 1);
        columns.forEach((column, index) => {
            const path = `${basePath}/${index}`;
            if (counts.get(column.name)! > 1) add(`${path}/name`, 'Duplicate column name makes relationships ambiguous.', 'Give columns unique names and update every obs:related reference.', true);
            if (Array.isArray(column['obs:related'])) {
                for (const [relatedIndex, relation] of column['obs:related'].entries()) {
                    if (!isRecord(relation)) continue;
                    if (relation.column === column.name || counts.get(relation.column) !== 1) {
                        add(`${path}/obs:related/${relatedIndex}/column`, 'Related column must identify one different column in this table.', 'Correct the target name; references cannot cross assets, tables or coordinate systems.', true);
                    }
                    if (relation.relation === 'confidence_interval_lower' || relation.relation === 'confidence_interval_upper') {
                        const opposite = relation.relation === 'confidence_interval_lower' ? 'confidence_interval_upper' : 'confidence_interval_lower';
                        if (!column['obs:related'].some(other => isRecord(other) && other.relation === opposite
                            && other.confidence_level === relation.confidence_level && other.uncertainty_type === relation.uncertainty_type)) {
                            add(`${path}/obs:related/${relatedIndex}`, 'Confidence interval has no matching opposite bound.', 'Publish both bounds with the same confidence_level and uncertainty_type, or document a one-sided statistic outside this paired-interval relationship.', true);
                        }
                    }
                }
            }
            if (Array.isArray(column['obs:categories'])) {
                const values = new Set<string>();
                const meanings = new Set<unknown>();
                for (const category of column['obs:categories']) {
                    if (!isRecord(category)) continue;
                    const value = JSON.stringify(category.value);
                    if (values.has(value) || meanings.has(category.meaning)) {
                        add(`${path}/obs:categories`, 'Category values and meanings must each be unique.', 'Keep one unambiguous meaning for every typed category value.', true);
                        break;
                    }
                    values.add(value);
                    meanings.add(category.meaning);
                }
            }
            const extent = column['obs:temporal_extent'];
            if (Array.isArray(extent) && typeof extent[0] === 'string' && typeof extent[1] === 'string'
                && Date.parse(extent[0]) > Date.parse(extent[1])) {
                add(`${path}/obs:temporal_extent`, 'Column temporal coverage ends before it starts.', 'Correct the interval bounds without inferring a missing timezone.', true);
            }
        });
    }
    function checkContainer(container: Record<string, unknown>, basePath: string): void {
        const dimensions = container['cube:dimensions'];
        if (isRecord(dimensions)) for (const [name, dimension] of Object.entries(dimensions)) {
            if (!isRecord(dimension) || dimension.type !== 'temporal' || !Object.keys(dimension).some(key => key.startsWith('obs:'))) continue;
            needed.add(OBSERVATORY_SCHEMA_URI);
            const path = `${basePath}/cube:dimensions/${pointer(name)}`;
            try {
                const temporal = readTemporalMetadata(container, name)!;
                if (temporal.step && temporal.origin !== undefined) {
                    const sampling = { step: temporal.step, origin: temporal.origin, toleranceMilliseconds: temporal.toleranceMilliseconds, timezoneOffsetMinutes: temporal.timezoneOffsetMinutes };
                    createTimeAxis([sampling.origin, sampleTime(sampling, 1)], { sampling, integration: temporal.integration });
                }
                if (temporal.boundsColumns && Array.isArray(container['table:columns'])) {
                    const names = container['table:columns'].filter(isRecord).map(column => column.name);
                    if (temporal.boundsColumns.some(column => !names.includes(column))) throw new Error('Integration bound columns must exist in table:columns');
                }
            } catch (error) {
                add(path, error instanceof Error ? error.message : String(error), 'Correct the UTC origin, cadence, nominal alignment or integration bounds. Do not infer bounds from STAC coverage or silently clamp impossible calendar dates.', true);
            }
        }
        for (const kind of ['table:columns', 'cube:variables']) {
            const raw = container[kind];
            if (!Array.isArray(raw) && !isRecord(raw)) continue;
            const entries = Object.entries(raw).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]));
            const columns: Record<string, unknown>[] = entries.map(([key, variable]) => ({ ...variable, name: variable.name ?? key }));
            const base = `${basePath}/${kind}`;
            const table = kind === 'table:columns';
            if (table && Array.isArray(raw)) checkRelations(columns, base);
            const match = reviewed.get(JSON.stringify([kind, columns.map(signature)]));
            const matchesUnit = (index: number) => {
                const column = columns[index];
                const hint = match?.columns[index];
                return column && hint && ((column.unit ?? '') === hint.unit || (hint.add.unit !== undefined && column.unit === hint.add.unit));
            };
            columns.forEach((column, index) => {
                const path = `${base}/${pointer(entries[index]![0])}`;
                if (Object.keys(column).some(key => key.startsWith('obs:'))) needed.add(OBSERVATORY_SCHEMA_URI);
                const timeDimensions = isRecord(dimensions) ? Object.entries(dimensions).filter(([, value]) => isRecord(value) && value.type === 'temporal')
                    .map(([name]) => name).filter(name => !Array.isArray(column.dimensions) || column.dimensions.includes(name)) : [];
                for (const name of timeDimensions.length ? timeDimensions : ['time']) {
                    try {
                        const defaults = timeDimensions.length ? readTemporalMetadata(container, name) : undefined;
                        const temporal = readVariableTemporalMetadata(column, name, defaults);
                        if (temporal.boundsColumns && table && temporal.boundsColumns.some(target => !columns.some(candidate => candidate.name === target))) throw new Error('Integration bound columns must exist in this table');
                        if (temporal.cellMethod && temporal.cellMethod !== 'point' && !temporal.integration && !temporal.boundsColumns) add(`${path}/cf:cell_methods`,
                            'Time-aggregated values require integration bounds, not just cadence or coverage.',
                            'Publish native CF coordinate bounds with the variable cell method, or obs:integration on this variable/column. Verify native bounds before adding redundant metadata.');
                    } catch (error) {
                        add(`${path}/obs:integration`, error instanceof Error ? error.message : String(error), 'Correct this variable temporal declaration, retaining shared coordinate cells and other variables.', true);
                    }
                }
                const hint = match?.columns[index];
                const patches: Patch[] = [];
                const notes: string[] = [];
                const keys = Object.keys(column);
                if (table && keys.some(key => key.startsWith('obs:') || key.startsWith('cf:'))) {
                    needed.add(OBSERVATORY_SCHEMA_URI);
                    needed.add(TABLE_URI);
                }
                if (keys.some(key => key.startsWith('cf:'))) needed.add(CF_URI);
                if (hint && matchesUnit(index)) {
                    for (const [key, proposed] of Object.entries(hint.add)) {
                        const value = key === 'obs:related' && Array.isArray(proposed)
                            ? proposed.filter(relation => isRecord(relation) && matchesUnit(columns.findIndex(target => target.name === relation.column))) : proposed;
                        if (Array.isArray(value) && value.length === 0) continue;
                        const existing = column[key];
                        if (equal(existing, value)) continue;
                        if (existing !== undefined && key !== 'unit') {
                            if (key === 'obs:related' && Array.isArray(existing) && Array.isArray(value)) {
                                for (const relation of value) {
                                    if (isRecord(relation) && !existing.some(other => isRecord(other) && other.column === relation.column && other.relation === relation.relation)) {
                                        patches.push({ op: 'add', path: `${path}/${key}/-`, value: relation });
                                    }
                                }
                            } else notes.push(`Existing \`${key}\` differs from the reviewed suggestion; preserve it until verified. Alternative only after provider confirmation:${json({ [key]: value })}`);
                        } else patches.push({ op: 'add', path: `${path}/${key}`, value });
                    }
                    if (hint.candidate && column['cf:standard_name'] === undefined) {
                        notes.push(`Provider confirmation required, NOT an unconditional patch. ${hint.note} Candidate fields after confirmation:${json(hint.candidate)}`);
                    }
                    if (patches.length || notes.length) {
                        notes.unshift(hint.unitCheck);
                        if (!hint.candidate && hint.note) notes.push(hint.note);
                    } else if (!column['cf:standard_name'] && !table && hint.note) notes.push(`${hint.unitCheck} ${hint.note}`);
                }
                if (table && column.temporal_extent !== undefined && column['obs:temporal_extent'] === undefined) {
                    const coverage = typeof column.temporal_extent === 'string' && /^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(column.temporal_extent)
                        ? column.temporal_extent.split('/') : undefined;
                    if (column.temporal_extent === null) {
                        patches.push({ op: 'remove', path: `${path}/temporal_extent` });
                        notes.push('Omit unknown column coverage; do not manufacture dates.');
                    } else if (coverage && coverage[0]! <= coverage[1]! && coverage.every(date => {
                        const timestamp = Date.parse(date);
                        return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
                    })) {
                        patches.push({ op: 'add', path: `${path}/obs:temporal_extent`, value: coverage },
                            { op: 'remove', path: `${path}/temporal_extent` });
                        notes.push('Preserve date precision: inclusive calendar dates, not invented UTC instants.');
                    } else notes.push('Review temporal_extent manually; use obs:temporal_extent as [start, end] with valid dates in chronological order, retaining known date precision or timestamp offsets.');
                }
                if (patches.some(patch => patch.path.includes('/obs:')) || (table && ((hint?.candidate && matchesUnit(index)) || patches.some(patch => patch.path.endsWith('/cf:standard_name'))))) {
                    needed.add(OBSERVATORY_SCHEMA_URI);
                    needed.add(TABLE_URI);
                }
                if (patches.some(patch => patch.path.endsWith('/cf:standard_name')) || (hint?.candidate && matchesUnit(index))) needed.add(CF_URI);
                if (patches.length || notes.length) add(path, `Reviewed metadata for column/variable \`${String(column.name)}\`.`,
                    `${notes.join('\n\n')}${patches.length ? `\n\nLiteral JSON Patch additions/removals; retain all other metadata:${json(patches)}` : ''}`);
            });
        }
    }
    if (doc.type === 'Collection') checkContainer(doc, '');
    if (doc.type === 'Feature' && isRecord(doc.properties)) {
        checkContainer(doc.properties, '/properties');
        if (Object.keys(doc.properties).some(key => key.startsWith('in_situ:'))) needed.add(OBSERVATORY_SCHEMA_URI);
    }
    for (const group of ['assets', 'item_assets']) {
        if (!isRecord(doc[group])) continue;
        for (const [key, asset] of Object.entries(doc[group])) if (isRecord(asset)) checkContainer(asset, `/${group}/${pointer(key)}`);
    }
    if (isRecord(doc.assets)) {
        const incomplete = Object.entries(doc.assets).filter(([, asset]) => {
            if (!isRecord(asset) || typeof asset.type !== 'string' || !/^text\/csv(?:;|$)/i.test(asset.type)) return false;
            const dimensions = asset['cube:dimensions'];
            return !isRecord(dimensions) || !Object.values(dimensions).some(dimension => isRecord(dimension) && dimension.type === 'temporal'
                && Array.isArray(dimension.extent) && typeof dimension.extent[0] === 'string'
                && (typeof dimension.step === 'string' || dimension.step === null));
        });
        const first = incomplete[0];
        if (first && isRecord(first[1])) {
            const [key, asset] = first;
            const start = asset.start_datetime;
            const knownHalfHourly = doc.id === 'Hyytiala_2_flux';
            const candidate = knownHalfHourly && typeof start === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(start)
                && Number.isFinite(Date.parse(start)) && asset['cube:dimensions'] === undefined
                ? ` Conditional example for this half-hourly source, only after confirming that asset coverage starts at the first sample and compact TIMESTAMP_START values use UTC. Replace the open upper bound with the last sample-start coordinate when known:${json({
                    'cube:dimensions': { time: { type: 'temporal', extent: [start, null], step: 'PT30M',
                        description: 'Sample interval starts in UTC, decoded from TIMESTAMP_START (yyyyMMddHHmm). TIMESTAMP_END marks the exclusive end of each half-hour interval.' } },
                })}` : '';
            findings.push({ code: 'sampling-metadata', severity: 'hint', path: `/assets/${pointer(key)}`,
                message: `${incomplete.length} CSV asset(s) lack an explicit sampling start or period.`,
                recommendation: 'Describe the time grid for each asset with `cube:dimensions`: a temporal dimension whose `extent` contains the first and last sample coordinates and whose `step` is the sampling period as an ISO 8601 duration (for verified half-hourly data, `PT30M`). Use `step: null` for genuinely irregular sampling, not merely missing rows. Declare `https://stac-extensions.github.io/datacube/v2.3.0/schema.json` when adopting these fields, or retain an already applicable Datacube declaration. Preserve existing dimensions. '
                    + 'Confirm the source timestamp column, encoding, timezone, and whether timestamps label interval starts or ends; record these in the dimension description and supply the same explicit decoder settings. Do not derive cadence from monthly filenames. The viewer assumes UTC with a warning when no timezone is specified; this fallback does not establish the source timezone. Asset `start_datetime`/`end_datetime` describe coverage, not necessarily first/last sample coordinates. An inclusive month-end at 23:59:59 is not a half-hour sample. For a declared regular grid, missing timestamps become NaN for measurements and companions; failed files remain errors. Declare Table column roles and `obs:related` quality/processing companions separately, using the Observatory extension only for its supported fields. Confirm actual CSV headers against inherited column metadata before loading.' + candidate,
                links: [{ title: 'Datacube temporal dimensions', href: 'https://github.com/stac-extensions/datacube/blob/v2.3.0/README.md#temporal-dimension-object' }],
            });
        }
    }
    const declarations = Array.isArray(doc.stac_extensions) ? doc.stac_extensions : [];
    const missing = [...needed].filter(uri => !declarations.some(value => typeof value === 'string' && value.replace(/#$/, '') === uri))
        .filter(uri => uri !== TABLE_URI || !declarations.some(value => typeof value === 'string' && /^https:\/\/stac-extensions\.github\.io\/table\//.test(value)));
    if (missing.length) {
        const patches: Patch[] = Array.isArray(doc.stac_extensions)
            ? missing.map(value => ({ op: 'add', path: '/stac_extensions/-', value }))
            : [{ op: 'add', path: '/stac_extensions', value: missing }];
        add('/stac_extensions', 'Declare the extensions governing the suggested metadata.',
            `${needed.has(OBSERVATORY_SCHEMA_URI) ? observatoryDeclarationNote()
                : `CF already supports \`cube:variables\`; Observatory is not required for that placement alone. If also adopting Observatory-supported \`table:columns\` or \`in_situ:*\` metadata, declare the following extension as well. ${observatoryDeclarationNote()}`}\n\nCF v1.0.0 does not traverse table:columns; Observatory adds that placement. CF candidates remain conditional. Append only the extensions for metadata actually adopted:${json(patches)}`);
    }
    return findings;
}