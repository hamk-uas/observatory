export function encodeNodePath(ids: readonly string[]): string {
  return ids.map(encodeURIComponent).join('/');
}

export function parseNodePath(value: unknown): string[] {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !raw) return [];
  return raw.split('/').filter(Boolean).map(segment => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
}