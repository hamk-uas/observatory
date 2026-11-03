import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { headingSlug, renderMarkdown, repositoryLink } from '../src/markdown';

const repositoryFile = (path: string) => readFileSync(resolve(import.meta.dirname, '../../..', path), 'utf8');

it('links repository files to GitHub and keeps anchors and absolute URLs', () => {
  expect(repositoryLink('packages/map-viewer/README.md')).toBe('https://github.com/hamk-uas/observatory/blob/main/packages/map-viewer/README.md');
  expect(repositoryLink('packages/data')).toBe('https://github.com/hamk-uas/observatory/tree/main/packages/data');
  expect(repositoryLink('docs/stac-conventions.md#two-catalogs')).toBe('https://github.com/hamk-uas/observatory/blob/main/docs/stac-conventions.md#two-catalogs');
  expect(repositoryLink('#backend-notes')).toBe('#backend-notes');
  expect(repositoryLink('https://example.org/x')).toBe('https://example.org/x');
});

it('resolves relative links against the linking document', () => {
  expect(repositoryLink('stac-conventions.md', 'docs/best-practices.md')).toBe('https://github.com/hamk-uas/observatory/blob/main/docs/stac-conventions.md');
  expect(repositoryLink('../README.md#usage', 'docs/best-practices.md')).toBe('https://github.com/hamk-uas/observatory/blob/main/README.md#usage');
  expect(repositoryLink('../packages/data/', 'docs/best-practices.md')).toBe('https://github.com/hamk-uas/observatory/tree/main/packages/data');
  expect(repositoryLink('./apps/lab', 'README.md')).toBe('https://github.com/hamk-uas/observatory/tree/main/apps/lab');
});

it('gives headings GitHub anchors so in-page links work', () => {
  const used = new Map<string, number>();
  expect(headingSlug('Serving data to web applications: guidance for data hosts', used)).toBe('serving-data-to-web-applications-guidance-for-data-hosts');
  expect(headingSlug('Backend notes', used)).toBe('backend-notes');
  expect(headingSlug('Backend notes', used)).toBe('backend-notes-1');
});

it('renders the repository README without raw HTML, with every in-page link resolving to a heading', () => {
  const { html } = renderMarkdown(repositoryFile('README.md'), 'README.md');
  const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]));
  const anchors = [...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  expect(anchors.length).toBeGreaterThan(0);
  for (const anchor of anchors) expect(ids).toContain(anchor);
  expect(html).not.toMatch(/<script|<iframe/i);
  expect(html).toContain('href="https://github.com/hamk-uas/observatory/');
});

it('renders the best practices page with links to existing README headings', () => {
  const readmeIds = new Set([...renderMarkdown(repositoryFile('README.md')).html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]));
  const { html } = renderMarkdown(repositoryFile('docs/best-practices.md'), 'docs/best-practices.md');
  expect(html).toMatch(/^<h1 id="[^"]+">/);
  expect(html).not.toMatch(/<script|<iframe/i);
  const readmeAnchors = [...html.matchAll(/href="https:\/\/github\.com\/hamk-uas\/observatory\/blob\/main\/README\.md#([^"]+)"/g)].map(match => match[1]);
  for (const anchor of readmeAnchors) expect(readmeIds).toContain(anchor);
});

it('highlights code blocks of registered languages with highlight.js, escaped, and leaves others plain', () => {
  const { html } = renderMarkdown([
    '```json', '{ "a": "<b>", "n": -1.5, "ok": true, }', '```', '', '```text', '"x": 1', '```', '', '```', '"y": 2', '```',
  ].join('\n'));
  expect(html).toContain('<pre><code class="language-json"><span class="hljs-punctuation">{</span> <span class="hljs-attr">&quot;a&quot;</span>');
  expect(html).toContain('<span class="hljs-string">&quot;&lt;b&gt;&quot;</span>');
  expect(html).toContain('<span class="hljs-number">-1.5</span>');
  expect(html).toMatch(/<span class="hljs-literal">(<span class="hljs-keyword">)?true/);
  expect(html).toContain('<pre><code class="language-text">&quot;x&quot;: 1');
  expect(html).toContain('<pre><code>&quot;y&quot;: 2');
  expect(renderMarkdown(repositoryFile('docs/best-practices.md')).html).toContain('<span class="hljs-attr">&quot;proj:code&quot;</span>');
  expect(renderMarkdown(repositoryFile('README.md')).html).toMatch(/<code class="language-ts">.*?<span class="hljs-keyword">/s);
});

it('marks shell command names and options, but not keywords, builtins or continued lines', () => {
  const { html } = renderMarkdown(['```sh', 'pnpm --filter x build | grep -v y \\', '  -i z', 'if true; then echo "a"; fi', '```'].join('\n'));
  expect(html).toContain('<span class="hljs-title function_">pnpm</span> <span class="hljs-attr">--filter</span> x build | '
    + '<span class="hljs-title function_">grep</span> <span class="hljs-attr">-v</span> y \\\n  <span class="hljs-attr">-i</span> z');
  expect(html).toContain('<span class="hljs-keyword">if</span> <span class="hljs-literal">true</span>; <span class="hljs-keyword">then</span> <span class="hljs-built_in">echo</span>');
});

it('outlines sections without the document title, nested by level and limited in depth', () => {
  const { html, outline } = renderMarkdown([
    '# Title', 'Intro', '# Part `one`', '## Section', '### Detail', '#### Too deep', '## Section', '# Part two', '### Skipped level',
  ].join('\n\n'));
  const shape = (items: typeof outline): unknown => items.map(item => [item.id, item.text, shape(item.children)]);
  expect(shape(outline)).toEqual([
    ['part-one', 'Part one', [['section', 'Section', [['detail', 'Detail', []]]], ['section-1', 'Section', []]]],
    ['part-two', 'Part two', [['skipped-level', 'Skipped level', []]]],
  ]);
  for (const id of ['part-one', 'section', 'detail', 'section-1', 'part-two', 'skipped-level']) expect(html).toContain(` id="${id}"`);
});

it('keeps a leading section heading that is not a level-1 title', () => {
  const { outline } = renderMarkdown('## First\n\n## Second');
  expect(outline.map(item => item.id)).toEqual(['first', 'second']);
});

it('marks list items whose text starts with a section number, in any emphasis and in loose lists', () => {
  const marked = (markdown: string) => [...renderMarkdown(markdown).html.matchAll(/<li( class="md-numbered")?>/g)].map(match => Boolean(match[1]));
  expect(marked([
    '- **1. Title**\\', '  detail', '- 2.1\\. Escaped', '- *1.2.3.* Emphasized', '- **2.1.**', '- **Bold** without number',
    '- 2.1 no final dot', '- 2024 was a year', '- See 1. later', '- `1.` code first', '- Version 3.14.',
  ].join('\n'))).toEqual([true, true, true, true, false, false, false, false, false, false]);
  expect(marked('- **1. Loose**\n\n- other')).toEqual([true, false]);
  expect(marked('- Line one\n  2. on the next line')).toEqual([false]);
});

it('turns a bullet item that is a one-item numbered list into a numbered bullet item', () => {
  const { html } = renderMarkdown([
    '- 1. All data\\', '   🟢 Pro', '- 2. Each producer', '   - 2.1. Root catalog', '- 3) Parenthesis', '- 4. a', '  5. b',
  ].join('\n'));
  expect(html).toContain('<li class="md-numbered">1. All data<br />\n🟢 Pro</li>');
  expect(html).toContain('<li class="md-numbered">2. Each producer\n<ul>\n<li class="md-numbered">2.1. Root catalog</li>');
  expect(html).toContain('<li>3) Parenthesis</li>');
  // Several numbers make a real nested numbered list, left as it is.
  expect(html).toContain('<li>\n<ol start="4">\n<li>a</li>\n<li>b</li>\n</ol>\n</li>');
});