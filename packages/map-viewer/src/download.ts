/**
 * Saves generated client-side data as a file download rather than opening it inline in the browser tab.
 *
 * Uses `application/octet-stream` so browsers (notably Safari/WebKit, Firefox with inline text/CSV handlers, and
 * embedded WebViews) treat the `blob:` URL as an attachment instead of rendering `text/csv` or JSON inline, attaches
 * the hidden `<a download>` to `document.body` before clicking, and defers `URL.revokeObjectURL` so out-of-process
 * download streams can start after async export work completes.
 */
export function triggerBlobDownload(parts: BlobPart[], filename: string, type = 'application/octet-stream'): void {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body?.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    const timer = setTimeout(() => URL.revokeObjectURL(url), 60_000);
    (timer as unknown as { unref?: () => void }).unref?.();
  }
}
