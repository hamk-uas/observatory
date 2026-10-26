import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const observatorySource = new URL('../../../schemas/observatory/schema.json', import.meta.url);
const observatoryTarget = new URL('../src/schemas/observatory/schema.json', import.meta.url);
if (!existsSync(observatorySource)) {
  console.error('Observatory schema submodule is missing. Run: git submodule update --init --recursive');
  process.exit(1);
}
const normalize = text => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
const observatoryContent = normalize(readFileSync(observatorySource, 'utf8'));
JSON.parse(observatoryContent);
const observatoryChanged = !existsSync(observatoryTarget) || normalize(readFileSync(observatoryTarget, 'utf8')) !== observatoryContent;
if (process.argv.includes('--check')) {
  console.log('Observatory schema copy is', observatoryChanged ? 'out of date; run schemas:generate' : 'up to date');
  if (observatoryChanged) process.exitCode = 1;
} else if (observatoryChanged) {
  writeFileSync(observatoryTarget, observatoryContent);
}

const root = fileURLToPath(new URL('../src/schemas/', import.meta.url));
const target = new URL('../src/schemas.ts', import.meta.url);
const lazyTarget = new URL('../src/lazy-schemas.ts', import.meta.url);
// Schemas of metadata embedded in data assets are loaded only when an asset's metadata is read; registry.json and
// crosswalk.json beside them are data, not schemas.
const lazy = (path) => path.startsWith('embedded/') || path.startsWith('zarr-conventions/');
const all = [...globSync('**/*.json', { cwd: root })].map(path => path.replaceAll('\\', '/')).sort((left, right) => {
  const leftParts = left.replace(/\.json$/, '').split('/');
  const rightParts = right.replace(/\.json$/, '').split('/');
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const leftPart = leftParts[index] ?? '';
    const rightPart = rightParts[index] ?? '';
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
});
const files = all.filter(path => !lazy(path));
const lazyFiles = all.filter(path => lazy(path) && !/^embedded\/(registry|crosswalk)\.json$/.test(path));
const content = `/* This file is generated from vendored schema copies. */

${files.map((path, index) => `import schema${index} from './schemas/${path}';`).join('\n')}

type STACSchemaDocument = { $id: string };

const stacSchemaDocumentsList = [
${files.map((_, index) => `    schema${index},`).join('\n')}
] as const satisfies readonly STACSchemaDocument[];

export const stacSchemaDocuments = stacSchemaDocumentsList;

// stac-extensions schemas declare \`$id\` with a trailing empty fragment (\`...schema.json#\`),
// while documents reference them without it in \`stac_extensions\`.
const normalizeSchemaUri = (id: string): string => id.replace(/#$/, '');

export const stacSchemaEntries = stacSchemaDocumentsList.map((schema) => ({
    schema,
    uri: normalizeSchemaUri(schema.$id),
}));

export const stacSchemaIds = new Set<string>(
    stacSchemaEntries.map((entry) => entry.uri),
);
`;
const changed = readFileSync(target, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n') !== content;
const lazyContent = `/* This file is generated from vendored schema copies. */

/** Loaders of the schemas of metadata embedded in data assets, by \`$id\`; each is a separate chunk loaded on first use. */
export const lazySchemaLoaders: Readonly<Record<string, () => Promise<unknown>>> = {
${lazyFiles.map(path => {
  const id = JSON.parse(readFileSync(new URL(`../src/schemas/${path}`, import.meta.url), 'utf8')).$id.replace(/#$/, '');
  return `    '${id}': () => import('./schemas/${path}').then(module => module.default),`;
}).join('\n')}
};
`;
const lazyChanged = !existsSync(lazyTarget) || readFileSync(lazyTarget, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n') !== lazyContent;
if (process.argv.includes('--check')) {
  console.log('Schema registry is', changed || lazyChanged ? 'out of date' : 'up to date');
  if (changed || lazyChanged) process.exitCode = 1;
} else {
  if (changed) writeFileSync(target, content);
  if (lazyChanged) writeFileSync(lazyTarget, lazyContent);
}