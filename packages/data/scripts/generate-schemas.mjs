import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src/schemas/', import.meta.url));
const target = new URL('../src/schemas.ts', import.meta.url);
const files = [...globSync('**/*.json', { cwd: root })].map(path => path.replaceAll('\\', '/')).sort((left, right) => {
  const leftParts = left.replace(/\.json$/, '').split('/');
  const rightParts = right.replace(/\.json$/, '').split('/');
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const leftPart = leftParts[index] ?? '';
    const rightPart = rightParts[index] ?? '';
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
});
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
if (process.argv.includes('--check')) {
  console.log('Schema registry is', changed ? 'out of date' : 'up to date');
  if (changed) process.exitCode = 1;
} else if (changed) {
  writeFileSync(target, content);
}