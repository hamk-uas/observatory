import MarkdownIt from 'markdown-it';
import { createPatch } from 'diff';
import jsonPatch, { type Operation } from 'fast-json-patch';
import type { STACLintFinding } from '@observatory/data/metadata';

const markdown = new MarkdownIt('commonmark', { html: false });
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const serialize = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function previewFinding(finding: STACLintFinding, document: Record<string, unknown>): STACLintFinding {
  if (!finding.recommendation) return finding;
  const lines = finding.recommendation.split('\n');
  const fences = markdown.parse(finding.recommendation, {}).filter(token => token.type === 'fence' && token.info.trim() === 'json' && token.map);
  let changed = false;
  for (const fence of fences.reverse()) {
    try {
      const suggested: unknown = JSON.parse(fence.content);
      const path = finding.path === '/' ? '' : finding.path;
      let before = jsonPatch.getValueByPointer(document, path);
      let after: unknown;
      if (Array.isArray(suggested) && suggested.length && suggested.every(operation => record(operation)
        && ['add', 'remove', 'replace'].includes(String(operation.op)) && typeof operation.path === 'string'
        && (operation.path === path || operation.path.startsWith(`${path}/`)))) {
        const result = jsonPatch.applyPatch(structuredClone(document), suggested as Operation[], true, true).newDocument;
        after = jsonPatch.getValueByPointer(result, path);
      } else if (record(suggested) && record(before)) {
        after = { ...before, ...suggested };
      } else continue;
      if (!record(before) || !record(after)) {
        const key = path.split('/').at(-1)?.replaceAll('~1', '/').replaceAll('~0', '~') || 'document';
        before = before === undefined ? {} : { [key]: before };
        after = after === undefined ? {} : { [key]: after };
      }
      const diff = createPatch(path || '/', serialize(before), serialize(after), '', '', { context: 3 });
      const hunkStart = diff.indexOf('@@');
      if (hunkStart < 0) continue;
      const [start, end] = fence.map!;
      lines.splice(start, end - start, `\`${path || '/'}\`\n\n\`\`\`diff\n${diff.slice(hunkStart).trimEnd()}\n\`\`\``);
      changed = true;
    } catch {
      continue;
    }
  }
  return changed ? { ...finding, recommendation: lines.join('\n')
    .replace('Literal JSON Patch additions/removals; retain all other metadata:', 'Suggested changes; retain all other metadata:') } : finding;
}