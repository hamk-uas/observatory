import MarkdownIt from 'markdown-it';

/** Where repository-relative links of the README open: the files on GitHub. */
export const repositoryHref = 'https://github.com/hamk-uas/observatory';

/** GitHub's heading anchor: lower case, punctuation removed, spaces as hyphens (duplicates get -1, -2, …). */
export function headingSlug(text: string, used: Map<string, number>): string {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count ? `${base}-${count}` : base;
}

/** Links to repository files (not anchors or absolute URLs) open on GitHub: directories in `tree/`, files in `blob/`. */
export function repositoryLink(href: string, branch = 'main'): string {
  if (/^([a-z][a-z\d+.-]*:|#|\/\/)/i.test(href)) return href;
  const [path, hash] = href.split('#') as [string, string | undefined];
  const clean = path.replace(/^\.\//, '');
  const directory = clean.endsWith('/') || !/\.[\w-]+$/.test(clean.split('/').at(-1) ?? '');
  return `${repositoryHref}/${directory ? 'tree' : 'blob'}/${branch}/${clean.replace(/\/$/, '')}${hash ? `#${hash}` : ''}`;
}

/** Renders the README as HTML (raw HTML disabled) with GitHub heading ids and repository links. */
export function renderReadme(markdown: string): string {
  const md = new MarkdownIt('commonmark', { html: false, linkify: false }).enable('table');
  const used = new Map<string, number>();
  md.core.ruler.push('github_ids', state => {
    state.tokens.forEach((token, index) => {
      if (token.type !== 'heading_open') return;
      const inline = state.tokens[index + 1];
      token.attrSet('id', headingSlug(inline?.children?.map(child => child.content).join('') ?? '', used));
    });
  });
  const link = md.renderer.rules.link_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
  md.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const token = tokens[index]!;
    const href = String(token.attrGet('href') ?? '');
    const resolved = repositoryLink(href);
    token.attrSet('href', resolved);
    if (resolved !== href || /^https?:/.test(href)) { token.attrSet('target', '_blank'); token.attrSet('rel', 'noopener noreferrer'); }
    return link(tokens, index, options, env, self);
  };
  return md.render(markdown);
}