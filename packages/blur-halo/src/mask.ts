import type { Box, HaloFragment } from './fragments';

export const SVG_NS = 'http://www.w3.org/2000/svg';

function createShape(fragment: HaloFragment, origin: Box): SVGElement {
  const x = fragment.box.left - origin.left;
  const y = fragment.box.top - origin.top;
  const width = fragment.box.right - fragment.box.left;
  const height = fragment.box.bottom - fragment.box.top;
  switch (fragment.kind) {
    case 'text': {
      const text = document.createElementNS(SVG_NS, 'text');
      const { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing, fontVariantNumeric } = fragment.style;
      if (fragment.align) {
        // Input values: anchored within the content box and vertically centered like the native field.
        text.setAttribute('x', String(fragment.align === 'middle' ? x + width / 2 : fragment.align === 'end' ? x + width : x));
        text.setAttribute('y', String(y + height / 2));
        text.setAttribute('text-anchor', fragment.align);
        text.setAttribute('dominant-baseline', 'central');
      } else {
        text.setAttribute('x', String(x));
        text.setAttribute('y', String(y));
        text.setAttribute('dominant-baseline', 'text-before-edge');
      }
      text.setAttribute('style', `font: ${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}; letter-spacing: ${letterSpacing}; font-variant-numeric: ${fontVariantNumeric}; white-space: pre`);
      text.textContent = fragment.text;
      return text;
    }
    case 'circle': {
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', String(x + width / 2));
      circle.setAttribute('cy', String(y + height / 2));
      circle.setAttribute('r', String(Math.min(width, height) / 2));
      return circle;
    }
    case 'rect': {
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', String(x));
      rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(width));
      rect.setAttribute('height', String(height));
      rect.setAttribute('rx', String(fragment.radius));
      if (fragment.clipPath) rect.style.clipPath = fragment.clipPath;
      return rect;
    }
    case 'svg': {
      const clone = fragment.node.cloneNode(true) as SVGSVGElement;
      for (const attribute of ['class', 'style', 'aria-hidden']) clone.removeAttribute(attribute);
      clone.setAttribute('x', String(x));
      clone.setAttribute('y', String(y));
      clone.setAttribute('width', String(width));
      clone.setAttribute('height', String(height));
      const { transform } = fragment;
      if (!transform || transform === 'none') return clone;
      const wrapper = document.createElementNS(SVG_NS, 'g');
      const cx = x + width / 2;
      const cy = y + height / 2;
      wrapper.setAttribute('transform', `translate(${cx} ${cy}) ${transform} translate(${-cx} ${-cy})`);
      wrapper.append(clone);
      return wrapper;
    }
  }
}

/** Replaces the children of `group` with shapes for `fragments`, positioned relative to `origin`. */
export function renderHaloMask(fragments: HaloFragment[], origin: Box, group: SVGGElement, idPrefix: string) {
  // Built detached and swapped in at once, so the live mask is invalidated only once.
  const content = document.createDocumentFragment();
  const clipGroups = new Map<string, SVGGElement>();
  for (const fragment of fragments) {
    let parent: SVGElement | DocumentFragment = content;
    if (fragment.clip) {
      const key = `${fragment.clip.left},${fragment.clip.top},${fragment.clip.right},${fragment.clip.bottom}`;
      let clipped = clipGroups.get(key);
      if (!clipped) {
        const id = `${idPrefix}-clip-${clipGroups.size}`;
        const clipPath = document.createElementNS(SVG_NS, 'clipPath');
        clipPath.id = id;
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(fragment.clip.left - origin.left));
        rect.setAttribute('y', String(fragment.clip.top - origin.top));
        rect.setAttribute('width', String(fragment.clip.right - fragment.clip.left));
        rect.setAttribute('height', String(fragment.clip.bottom - fragment.clip.top));
        clipPath.append(rect);
        clipped = document.createElementNS(SVG_NS, 'g');
        clipped.setAttribute('clip-path', `url(#${id})`);
        content.append(clipPath, clipped);
        clipGroups.set(key, clipped);
      }
      parent = clipped;
    }
    parent.append(createShape(fragment, origin));
  }
  group.replaceChildren(content);
}

/** Describes the mask `fragments` produce relative to `origin`; equal keys render identical masks. */
export function haloMaskKey(fragments: HaloFragment[], origin: Box): string {
  const round = (value: number) => Math.round(value * 100) / 100;
  const relative = (box: Box) => `${round(box.left - origin.left)},${round(box.top - origin.top)},${round(box.right - origin.left)},${round(box.bottom - origin.top)}`;
  return fragments.map(fragment => {
    const base = `${fragment.kind} ${relative(fragment.box)} ${fragment.clip ? relative(fragment.clip) : ''}`;
    switch (fragment.kind) {
      case 'text': {
        const { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing, fontVariantNumeric } = fragment.style;
        return `${base} ${fragment.align ?? ''} ${fontStyle} ${fontWeight} ${fontSize} ${fontFamily} ${letterSpacing} ${fontVariantNumeric}\u0000${fragment.text}`;
      }
      case 'rect': return `${base} ${fragment.radius} ${fragment.clipPath ?? ''}`;
      case 'svg': return `${base} ${fragment.transform}\u0000${fragment.node.outerHTML}`;
      case 'circle': return base;
    }
  }).join('\n');
}
