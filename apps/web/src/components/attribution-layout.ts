export function observeAttributionLayout(element: HTMLElement): () => void {
  const list = element.querySelector('ul');
  if (!list) return () => {};
  let queued = false;
  let disposed = false;
  let previousKey = '';

  function measure() {
    if (disposed) return;
    const expanded = !element.classList.contains('ol-collapsed');
    const style = getComputedStyle(element);
    const textStyle = getComputedStyle(list!);
    const key = JSON.stringify([element.clientWidth, element.className, list!.textContent, textStyle.font,
      style.getPropertyValue('--credit-inline'), style.getPropertyValue('--credit-block')]);
    if (key === previousKey) return;
    previousKey = key;
    element.style.removeProperty('--credit-min-height');
    if (!expanded) return;
    const range = document.createRange();
    range.selectNodeContents(list!);
    for (let attempt = 0; attempt < 8; attempt++) {
      const bounds = list!.getBoundingClientRect();
      const textBottom = Math.max(bounds.top, ...Array.from(range.getClientRects()).map(rect => rect.bottom));
      const overflow = textBottom - (bounds.bottom - parseFloat(textStyle.paddingBottom));
      if (overflow <= 0.5) break;
      element.style.setProperty('--credit-min-height', `${element.getBoundingClientRect().height + overflow + 1}px`);
    }
  }

  function schedule() {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => { queued = false; measure(); });
  }

  const resizeObserver = new ResizeObserver(schedule);
  resizeObserver.observe(element);
  const mutationObserver = new MutationObserver(records => {
    if (records.some(record => record.target === element || list!.contains(record.target)
      || [...record.addedNodes, ...record.removedNodes].some(node => node.contains(element)))) schedule();
  });
  mutationObserver.observe(element.closest('.overlay-layout') ?? element.parentElement ?? element, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'],
  });
  void document.fonts?.ready.then(schedule);
  schedule();
  return () => {
    disposed = true;
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    element.style.removeProperty('--credit-min-height');
  };
}