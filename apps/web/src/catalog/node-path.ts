export interface LinkSegment {
  href: string;
  occurrence: number;
}

export type NodePath = { kind: 'links'; segments: LinkSegment[] } | { kind: 'ids'; ids: string[] };

export function encodeNodePath(segments: readonly LinkSegment[]): string {
  return segments.length ? JSON.stringify(segments) : '';
}

export function parseNodePath(value: unknown): NodePath {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !raw) return { kind: 'links', segments: [] };
  if (raw.startsWith('[')) {
    try {
      const segments: unknown = JSON.parse(raw);
      if (Array.isArray(segments) && segments.every(segment => segment && typeof segment.href === 'string'
        && Number.isInteger(segment.occurrence) && segment.occurrence >= 0)) {
        return { kind: 'links', segments };
      }
    } catch {}
    return { kind: 'links', segments: [] };
  }
  return { kind: 'ids', ids: raw.split('/').filter(Boolean).map(segment => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  }) };
}