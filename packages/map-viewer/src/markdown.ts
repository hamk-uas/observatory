import MarkdownIt from 'markdown-it';

export interface MarkdownSource {
  text: string;
  baseHref?: string;
  /** When `'all'`, marks this description as applying to every series in a chart (e.g. shared semantic or service-level context). */
  scope?: 'all';
  /** Optional explicit heading for a chart-wide description (e.g. a CF standard name or semantic concept label). */
  label?: string;
}

export interface DescriptionItemTag {
  readonly id: string;
  readonly label: string;
  readonly color?: string;
}

export interface DescriptionItemInput extends DescriptionItemTag {
  readonly sources: readonly MarkdownSource[];
}

export interface LabeledDescriptionGroup {
  /** Subset of chart items this description applies to (1 item or a combined multi-item subset). */
  readonly items?: readonly DescriptionItemTag[];
  /** Heading when this description concerns all items in the chart (e.g. "All series"). */
  readonly heading?: string;
  readonly sources: readonly MarkdownSource[];
}

/**
 * Combines and deduplicates descriptions across chart items.
 *
 * - When the chart has a single item, or every item shares the exact same descriptions, returns unlabeled `flatSources`.
 * - When descriptions differ between chart items, deduplicates shared descriptions and labels each block with the
 *   specific item(s) it applies to, or with `allSeriesLabel` (plus optional qualifier) when it concerns all items.
 */
export function buildChartDescriptionGroups(
  items: readonly DescriptionItemInput[],
  sharedSources: readonly MarkdownSource[],
  allSeriesLabel: string,
): { readonly labeled: boolean; readonly flatSources: readonly MarkdownSource[]; readonly groups: readonly LabeledDescriptionGroup[] } {
  const entries = new Map<string, {
    source: MarkdownSource;
    itemIds: Set<string>;
    explicitAll: boolean;
    explicitLabel?: string;
  }>();

  const recordSource = (raw: MarkdownSource, itemId?: string) => {
    const text = raw.text.trim();
    if (!text) return;
    const key = renderMarkdown(text, raw.baseHref);
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        source: { text, ...(raw.baseHref ? { baseHref: raw.baseHref } : {}) },
        itemIds: new Set(),
        explicitAll: false,
      };
      entries.set(key, entry);
    }
    if (itemId === undefined || raw.scope === 'all') {
      entry.explicitAll = true;
      if (raw.label?.trim() && !entry.explicitLabel) entry.explicitLabel = raw.label.trim();
    } else {
      entry.itemIds.add(itemId);
    }
  };

  for (const raw of sharedSources) recordSource(raw);
  for (const item of items) {
    for (const raw of item.sources) recordSource(raw, item.id);
  }

  if (!entries.size) return { labeled: false, flatSources: [], groups: [] };

  const resolved = [...entries.values()].map(entry => ({
    ...entry,
    appliesToAll: entry.explicitAll || (items.length > 0 && entry.itemIds.size === items.length),
  }));

  const hasItemDifferences = items.length > 1 && resolved.some(entry => !entry.appliesToAll);
  if (!hasItemDifferences) {
    return {
      labeled: false,
      flatSources: resolved.map(entry => entry.source),
      groups: [],
    };
  }

  const grouped = new Map<string, { items?: DescriptionItemTag[]; heading?: string; sources: MarkdownSource[] }>();
  for (const entry of resolved) {
    if (entry.appliesToAll) {
      const targetKey = entry.explicitLabel ? `all:${entry.explicitLabel}` : 'all';
      let bucket = grouped.get(targetKey);
      if (!bucket) {
        const heading = entry.explicitLabel ? `${allSeriesLabel} (${entry.explicitLabel})` : allSeriesLabel;
        bucket = { heading, sources: [] };
        grouped.set(targetKey, bucket);
      }
      bucket.sources.push(entry.source);
    } else {
      const matchingItems = items.filter(item => entry.itemIds.has(item.id)).map(({ id, label, color }) => ({
        id,
        label,
        ...(color ? { color } : {}),
      }));
      const targetKey = `items:${matchingItems.map(item => item.id).join(',')}`;
      let bucket = grouped.get(targetKey);
      if (!bucket) {
        bucket = { items: matchingItems, sources: [] };
        grouped.set(targetKey, bucket);
      }
      bucket.sources.push(entry.source);
    }
  }

  return {
    labeled: true,
    flatSources: [],
    groups: [...grouped.values()],
  };
}

export function uniqueDescriptions(sources: readonly MarkdownSource[]): MarkdownSource[] {
  const seen = new Set<string>();
  return sources.flatMap(source => {
    const text = source.text.trim();
    if (!text) return [];
    const key = renderMarkdown(text, source.baseHref);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...source, text }];
  });
}

export function resolveHref(href: string, baseHref: unknown, image: boolean): string | undefined {
  try {
    const url = new URL(href, typeof baseHref === 'string' ? baseHref : undefined);
    return (image ? ['http:', 'https:'] : ['http:', 'https:', 'mailto:']).includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function createMarkdown() {
  const markdown = new MarkdownIt('commonmark', { html: false });
  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const href = resolveHref(String(token.attrGet('href') ?? ''), env?.baseHref, false);
    token.attrs = (token.attrs ?? []).filter(([name]) => name !== 'href');
    if (href) {
      token.attrSet('href', href);
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return renderer.renderToken(tokens, index, options);
  };
  const renderImage = markdown.renderer.rules.image!;
  markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const src = resolveHref(String(token.attrGet('src') ?? ''), env?.baseHref, true);
    if (!src) return markdown.utils.escapeHtml(token.content);
    token.attrSet('src', src);
    token.attrSet('loading', 'lazy');
    token.attrSet('referrerpolicy', 'no-referrer');
    return renderImage(tokens, index, options, env, renderer);
  };
  return markdown;
}

const markdown = createMarkdown();
// Rendering is pure; descriptions are re-rendered on many view updates, so keep recent results.
const rendered = new Map<string, string>();

export function renderMarkdown(text: string, baseHref?: string): string {
  const key = `${baseHref ?? ''}\n${text}`;
  let html = rendered.get(key);
  if (html === undefined) {
    html = markdown.render(text, { baseHref });
    if (rendered.size >= 256) rendered.delete(rendered.keys().next().value!);
  } else rendered.delete(key);
  rendered.set(key, html);
  return html;
}

export function markdownText(text: string): string {
  return markdown.parse(text, {}).flatMap(token => token.type === 'inline'
    ? [(token.children ?? []).map(child => ['softbreak', 'hardbreak'].includes(child.type) ? ' ' : child.content).join('')]
    : ['fence', 'code_block'].includes(token.type) ? [token.content] : []).join('\n');
}