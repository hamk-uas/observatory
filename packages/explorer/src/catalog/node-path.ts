export function encodeNodePath(ids: readonly string[]): string {
  return ids.map(id => encodeURIComponent(id).replaceAll('.', '%2E')).join('.');
}

export function parseNodePath(value: unknown): string[] {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !raw) return [];
  return raw.split('.').filter(Boolean).map(segment => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
}

/**
 * True when a STAC document URL names `id` by file (`id.json`) or directory (`id/collection.json`).
 * It only guesses which link to try first; callers must still confirm the loaded document's ID.
 */
export function hrefNamesId(href: string, id: string): boolean {
  let segments: string[];
  try { segments = new URL(href).pathname.split('/').filter(Boolean).map(segment => decodeURIComponent(segment)); } catch { return false; }
  const last = segments.at(-1)?.replace(/\.json$/i, '');
  return (last === 'catalog' || last === 'collection' ? segments.at(-2) : last) === id;
}