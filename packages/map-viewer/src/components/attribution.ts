import { mountBlurHalo } from '@observatory/blur-halo';

export function mountAttribution(element: HTMLElement) {
  element.classList.add('map-control');
  const halo = mountBlurHalo(element);
  let signature = '';
  let disposed = false;
  const ancestors: HTMLElement[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) ancestors.push(parent);
  function measure() {
    if (disposed) return;
    const text = element.querySelector('ul');
    if (!text || element.classList.contains('ol-collapsed')) {
      signature = '';
      element.style.removeProperty('--credit-min-height');
      return;
    }
    const style = getComputedStyle(element);
    const textStyle = getComputedStyle(text);
    const next = [element.getBoundingClientRect().width, text.textContent, textStyle.font, textStyle.lineHeight,
      style.getPropertyValue('--credit-inline'), style.getPropertyValue('--credit-block')].join('|');
    if (signature === next) return;
    signature = next;
    element.style.removeProperty('--credit-min-height');
    const padding = parseFloat(textStyle.paddingBottom) + parseFloat(style.borderBottomWidth);
    const range = document.createRange();
    range.selectNodeContents(text);
    for (let attempt = 0; attempt < 12; attempt++) {
      const bounds = element.getBoundingClientRect();
      const bottom = Math.max(bounds.top, ...Array.from(range.getClientRects(), rect => rect.bottom));
      const height = Math.ceil(bottom - bounds.top + padding);
      if (height <= bounds.height) break;
      element.style.setProperty('--credit-min-height', `${height}px`);
    }
  }
  const mutations = new MutationObserver(measure);
  mutations.observe(element, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  for (const ancestor of ancestors) mutations.observe(ancestor, { attributes: true, attributeFilter: ['class', 'style'] });
  const resize = new ResizeObserver(measure);
  resize.observe(element);
  const fontsChanged = () => { signature = ''; measure(); };
  document.fonts?.addEventListener('loadingdone', fontsChanged);
  void document.fonts?.ready.then(fontsChanged);
  measure();
  return { destroy() {
    disposed = true;
    mutations.disconnect();
    resize.disconnect();
    document.fonts?.removeEventListener('loadingdone', fontsChanged);
    halo.destroy();
    element.style.removeProperty('--credit-min-height');
  } };
}