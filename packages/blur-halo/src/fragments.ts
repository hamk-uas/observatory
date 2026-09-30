/** Viewport-relative rectangle, as returned by `getBoundingClientRect`. */
export interface Box { left: number; top: number; right: number; bottom: number }

/** A rendered piece of the source element that the mask mirrors. */
export type HaloFragment = { box: Box; clip?: Box } & (
  | { kind: 'text'; text: string; style: CSSStyleDeclaration; align?: 'start' | 'middle' | 'end' }
  | { kind: 'circle' }
  | { kind: 'rect'; radius: number; clipPath?: string }
  | { kind: 'svg'; node: SVGSVGElement; transform: string }
);

/**
 * Elements carrying this attribute (with any value) are left out of the mask and their mutations
 * are ignored. The halo's own layers use it; set `data-blur-halo="ignore"` to exclude a subtree.
 */
export const HALO_ATTRIBUTE = 'data-blur-halo';

/** Marks each halo's source, so an enclosing halo leaves that subtree to the nested one. */
export const HALO_SOURCE_ATTRIBUTE = 'data-blur-halo-source';

export const toBox = (rect: DOMRect): Box => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
export const union = (first: Box, second: Box): Box => ({
  left: Math.min(first.left, second.left), top: Math.min(first.top, second.top),
  right: Math.max(first.right, second.right), bottom: Math.max(first.bottom, second.bottom),
});
/** Only used for overflow clips, which are always nested within their ancestor clip. */
const intersect = (first: Box, second: Box): Box => ({
  left: Math.max(first.left, second.left), top: Math.max(first.top, second.top),
  right: Math.min(first.right, second.right), bottom: Math.min(first.bottom, second.bottom),
});
const hasColor = (color: string) => color !== '' && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)';
const paints = (style: CSSStyleDeclaration) =>
  hasColor(style.backgroundColor) || (style.backgroundImage !== '' && style.backgroundImage !== 'none')
  || parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderBottomWidth) > 0;
const clips = (overflow: string) => ['auto', 'scroll', 'hidden', 'clip'].includes(overflow);
/** Glass surfaces blur their own backdrop, so their content needs no halo. */
const ownsBackdrop = (style: CSSStyleDeclaration) => [style.backdropFilter, style.getPropertyValue('-webkit-backdrop-filter')].some(filter => filter !== '' && filter !== 'none');
/** Excludes closed `<details>` content, `content-visibility: hidden` and fully transparent subtrees. */
const rendered = (element: Element) => element.checkVisibility?.({ opacityProperty: true }) ?? true;
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'number']);
export const isTextInput = (node: Node): node is HTMLInputElement => node instanceof HTMLInputElement && TEXT_INPUTS.has(node.type);
/** Basic shapes resolve against the shape's own box, so the value carries over to the mask rect unchanged. */
const shapeClip = (style: CSSStyleDeclaration) => style.clipPath && style.clipPath !== 'none' ? style.clipPath : undefined;

function collectText(node: Text, clip: Box | undefined, out: HaloFragment[]) {
  const parent = node.parentElement;
  if (!parent || !node.data.trim()) return;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== 'function') return;
  const style = getComputedStyle(parent);
  let current: { box: Box; text: string } | undefined;
  for (let index = 0; index < node.data.length; index++) {
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (current && Math.abs(rect.top - current.box.top) < 1) {
      current.text += node.data[index];
      current.box = union(current.box, toBox(rect));
    } else {
      if (current) out.push({ kind: 'text', ...current, style, clip });
      current = { box: toBox(rect), text: node.data[index]! };
    }
  }
  if (current) out.push({ kind: 'text', ...current, style, clip });
}

/** Single-line input values are not text nodes; mirror them inside the content box. */
function collectInputText(node: HTMLInputElement, style: CSSStyleDeclaration, box: Box, clip: Box | undefined, out: HaloFragment[]) {
  if (!node.value || style.visibility === 'hidden') return;
  const inset = (side: 'Left' | 'Right' | 'Top' | 'Bottom') => parseFloat(style[`border${side}Width`]) + parseFloat(style[`padding${side}`]) || 0;
  const content = { left: box.left + inset('Left'), top: box.top + inset('Top'), right: box.right - inset('Right'), bottom: box.bottom - inset('Bottom') };
  const align = style.textAlign === 'center' ? 'middle' : ['right', 'end'].includes(style.textAlign) ? 'end' : 'start';
  out.push({ kind: 'text', text: node.value, style, align, box: content, clip: clip ? intersect(clip, content) : content });
}

/**
 * Walks the rendered DOM below `node`: text runs and text-input values become `text` fragments,
 * radio and checkbox inputs `circle`s, elements with a background or horizontal border `rect`s
 * (including absolutely positioned `::before`/`::after`), and inline SVGs are kept for cloning.
 * Glass surfaces (`backdrop-filter`), invisible content and other halos' sources are skipped.
 */
export function collectHaloFragments(node: Node, clip: Box | undefined, out: HaloFragment[], root: Node = node) {
  if (node.nodeType === Node.TEXT_NODE) {
    collectText(node as Text, clip, out);
    return;
  }
  if (!(node instanceof Element) || node.hasAttribute(HALO_ATTRIBUTE)) return;
  if (node !== root && node.hasAttribute(HALO_SOURCE_ATTRIBUTE)) return;
  const style = getComputedStyle(node);
  if (style.display === 'contents') {
    for (const child of Array.from(node.childNodes)) collectHaloFragments(child, clip, out, root);
    return;
  }
  if (node.getClientRects().length === 0 || !rendered(node) || ownsBackdrop(style)) return;
  const box = toBox(node.getBoundingClientRect());
  if (node instanceof SVGSVGElement) {
    // Read while measuring: reading computed style after mask writes would force a style recalculation per SVG.
    out.push({ kind: 'svg', node, box, clip, transform: style.transform });
    return;
  }
  if (node instanceof HTMLInputElement && (node.type === 'radio' || node.type === 'checkbox')) {
    out.push({ kind: 'circle', box, clip });
    return;
  }
  if (isTextInput(node)) collectInputText(node, style, box, clip, out);
  if (style.visibility === 'hidden') return;
  if (paints(style)) out.push({ kind: 'rect', box, radius: parseFloat(style.borderTopLeftRadius) || 0, clipPath: shapeClip(style), clip });
  for (const pseudo of ['::before', '::after']) {
    const pseudoStyle = getComputedStyle(node, pseudo);
    if (pseudoStyle.content === 'none' || pseudoStyle.position !== 'absolute' || !paints(pseudoStyle)) continue;
    // Absolutely positioned pseudo-elements resolve against the element's padding box.
    const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(pseudoStyle.left);
    const top = box.top + parseFloat(style.borderTopWidth) + parseFloat(pseudoStyle.top);
    const width = parseFloat(pseudoStyle.width) + parseFloat(pseudoStyle.borderLeftWidth) + parseFloat(pseudoStyle.borderRightWidth);
    const height = parseFloat(pseudoStyle.height) + parseFloat(pseudoStyle.borderTopWidth) + parseFloat(pseudoStyle.borderBottomWidth);
    if ([left, top, width, height].some(Number.isNaN) || !width || !height) continue;
    out.push({ kind: 'rect', box: { left, top, right: left + width, bottom: top + height }, radius: parseFloat(pseudoStyle.borderTopLeftRadius) || 0, clipPath: shapeClip(pseudoStyle), clip });
  }
  const childClip = clips(style.overflowX) || clips(style.overflowY) ? (clip ? intersect(clip, box) : box) : clip;
  for (const child of Array.from(node.childNodes)) collectHaloFragments(child, childClip, out, root);
}
