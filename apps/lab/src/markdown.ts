import hljs from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import bash from 'highlight.js/lib/languages/bash';
import http from 'highlight.js/lib/languages/http';
import json from 'highlight.js/lib/languages/json';
import typescript from 'highlight.js/lib/languages/typescript';
import MarkdownIt from 'markdown-it';

/**
 * highlight.js's bash, plus command names (`title.function`) and options (`attr`): bash marks only keywords, builtins,
 * strings, variables and comments, so command lines such as `pnpm install` would stay plain. A command name starts a
 * line that does not continue the previous one, or follows `|`, `;`, `&` or `$(`.
 */
const shell: LanguageFn = api => {
  const language = bash(api);
  const keywords = /(?!(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|function|select|in)(?![\w./@:+-]))/;
  const command = new RegExp(String.raw`(?<=(?:^|[|;&]|\$\()[ \t]*)(?<!\\\n[ \t]*)` + keywords.source + String.raw`[\w./~][\w./@:+-]*(?=[ \t]|$)`);
  return {
    ...language,
    contains: [
      { scope: 'title.function', match: command, relevance: 0 },
      { scope: 'attr', match: /(?<=[ \t])--?\w[\w-]*/, relevance: 0 },
      ...language.contains,
    ],
  };
};

// Only the languages of the rendered repository documents; a fence in any other language stays plain text.
hljs.registerLanguage('bash', shell);
hljs.registerLanguage('http', http);
hljs.registerLanguage('json', json);
hljs.registerLanguage('typescript', typescript);
hljs.registerAliases(['jsonc'], { languageName: 'json' });

/** highlight.js HTML of a code block in a registered language (or alias, such as `sh` and `ts`), otherwise `''`. */
export function highlightCode(code: string, language: string): string {
  return language && hljs.getLanguage(language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : '';
}

/** Where repository-relative links of the rendered Markdown documents open: the files on GitHub. */
export const repositoryHref = 'https://github.com/hamk-uas/observatory';

/** GitHub's heading anchor: lower case, punctuation removed, spaces as hyphens (duplicates get -1, -2, …). */
export function headingSlug(text: string, used: Map<string, number>): string {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count ? `${base}-${count}` : base;
}

/**
 * Links to repository files (not anchors or absolute URLs) open on GitHub: directories in `tree/`, files in `blob/`.
 * Relative links resolve against `documentPath`, the repository path of the linking document.
 */
export function repositoryLink(href: string, documentPath = 'README.md', branch = 'main'): string {
  if (/^([a-z][a-z\d+.-]*:|#|\/\/)/i.test(href)) return href;
  const [path, hash] = href.split('#') as [string, string | undefined];
  const resolved = new URL(path, `https://repository.invalid/${documentPath}`).pathname.replace(/^\/|\/$/g, '');
  const directory = path.endsWith('/') || !/\.[\w-]+$/.test(resolved.split('/').at(-1) ?? '');
  return `${repositoryHref}/${directory ? 'tree' : 'blob'}/${branch}/${resolved}${hash ? `#${hash}` : ''}`;
}

/** A heading of a rendered document and the headings nested under it. */
export interface MarkdownHeading { level: number; id: string; text: string; children: MarkdownHeading[] }

export interface RenderedMarkdown {
  html: string;
  /** Section outline down to `maxOutlineLevel`, without a leading level-1 document title. */
  outline: MarkdownHeading[];
}

/** Nests headings by level; a heading that skips levels nests under the nearest shallower one. */
export function headingOutline(headings: readonly Omit<MarkdownHeading, 'children'>[]): MarkdownHeading[] {
  const roots: MarkdownHeading[] = [];
  const stack: MarkdownHeading[] = [];
  for (const heading of headings) {
    const node = { ...heading, children: [] };
    while (stack.length && stack.at(-1)!.level >= node.level) stack.pop();
    (stack.at(-1)?.children ?? roots).push(node);
    stack.push(node);
  }
  return roots;
}

/** Section-numbered text such as `1. `, `2.1. ` or `1.2.3. `: dot-terminated numbers followed by a space or the end. */
export const sectionNumberPattern = /^\s*(?:\d+\.)+(?=\s|$)/;

/**
 * Renders a repository Markdown document as HTML (raw HTML disabled) with GitHub heading ids and repository links,
 * plus its section outline. A bullet item that is a one-item numbered list (`- 1. Text`) becomes a bullet item whose
 * text starts with the number (`1. Text`). List items whose rendered text starts with a section number
 * (`sectionNumberPattern`, in any emphasis) get the class `md-numbered`. Code blocks are highlighted by `highlightCode`.
 */
export function renderMarkdown(markdown: string, documentPath = 'README.md', maxOutlineLevel = 3): RenderedMarkdown {
  const md = new MarkdownIt('commonmark', { html: false, linkify: false, highlight: highlightCode }).enable('table');
  const used = new Map<string, number>();
  const headings: Omit<MarkdownHeading, 'children'>[] = [];
  md.core.ruler.push('github_ids', state => {
    state.tokens.forEach((token, index) => {
      if (token.type !== 'heading_open') return;
      const text = state.tokens[index + 1]?.children?.map(child => child.content).join('').trim() ?? '';
      const id = headingSlug(text, used);
      token.attrSet('id', id);
      headings.push({ level: Number(token.tag.slice(1)), id, text });
    });
  });
  md.core.ruler.push('numbered_bullet_items', state => {
    const tokens = state.tokens;
    for (let index = tokens.length - 1; index >= 0; index--) {
      const bullet = tokens[index]!;
      const list = tokens[index + 1];
      if (bullet.type !== 'list_item_open' || !'-*+'.includes(bullet.markup) || list?.type !== 'ordered_list_open') continue;
      const close = tokens.findIndex((token, at) => at > index + 1 && token.type === 'ordered_list_close' && token.level === list.level);
      const items = tokens.slice(index + 2, close).filter(token => token.type === 'list_item_open' && token.level === list.level + 1);
      const item = tokens[index + 2]!;
      const inline = tokens[index + 4];
      if (items.length !== 1 || tokens[index + 3]?.type !== 'paragraph_open' || inline?.type !== 'inline') continue;
      const number = new state.Token('text', '', 0);
      number.content = `${item.info}${item.markup} `;
      inline.children?.unshift(number);
      inline.content = number.content + inline.content;
      // Unwrap the item's blocks into the bullet item: drop the list and item open/close tokens, last first.
      tokens.splice(close - 1, 2);
      tokens.splice(index + 1, 2);
    }
  });
  md.core.ruler.push('numbered_items', state => {
    state.tokens.forEach((token, index) => {
      if (token.type !== 'list_item_open' || state.tokens[index + 1]?.type !== 'paragraph_open') return;
      const children = state.tokens[index + 2]?.children ?? [];
      const lineEnd = children.findIndex(child => child.type === 'softbreak' || child.type === 'hardbreak');
      // Only text counts towards the number; a code span stands in as a non-matching character.
      const firstLine = children.slice(0, lineEnd < 0 ? undefined : lineEnd)
        .map(child => child.type === 'text' ? child.content : child.type === 'code_inline' ? '`' : '').join('');
      if (sectionNumberPattern.test(firstLine)) token.attrJoin('class', 'md-numbered');
    });
  });
  const link = md.renderer.rules.link_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
  md.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const token = tokens[index]!;
    const href = String(token.attrGet('href') ?? '');
    const resolved = repositoryLink(href, documentPath);
    token.attrSet('href', resolved);
    if (resolved !== href || /^https?:/.test(href)) { token.attrSet('target', '_blank'); token.attrSet('rel', 'noopener noreferrer'); }
    return link(tokens, index, options, env, self);
  };
  const html = md.render(markdown);
  const sections = headings[0]?.level === 1 ? headings.slice(1) : headings;
  return { html, outline: headingOutline(sections.filter(heading => heading.level <= maxOutlineLevel)) };
}