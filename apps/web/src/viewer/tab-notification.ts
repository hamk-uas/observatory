export function createTabNotification() {
  const original = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  const normal = original?.href ?? `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"/>')}`;
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.type = 'image/svg+xml';
  const dot = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="11" fill="#16855c" stroke="white" stroke-width="3"/></svg>')}`;
  const reset = () => { icon.href = normal; icon.type = original?.type ?? 'image/svg+xml'; delete icon.dataset.viewerNotification; };
  const clear = () => { if (document.visibilityState === 'visible' && document.hasFocus()) reset(); };
  document.addEventListener('visibilitychange', clear);
  window.addEventListener('focus', clear);
  return {
    notify() {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) {
        icon.href = dot;
        icon.type = 'image/svg+xml';
        icon.dataset.viewerNotification = '';
        document.head.append(icon);
      }
    },
    dispose() {
      reset();
      icon.remove();
      document.removeEventListener('visibilitychange', clear);
      window.removeEventListener('focus', clear);
    },
  };
}