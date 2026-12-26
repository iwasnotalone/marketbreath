// Shared types and the well-formed-text guard for the native memory/recall domain.
export type MemoryDocument = { text: string; updatedAt: string | null };
export type RecallKind = 'preference' | 'episode';
export type RecallItem = { id: string; kind: RecallKind; text: string; updatedAt: string; expiresAt: string };
export type RecallSnapshot = { enabled: boolean; items: RecallItem[] };
export type RecallTask = { owner_id: string; id: string; input: { question?: string; symbol?: string } };

export interface Database {
  query<Row = Record<string, unknown>>(sql: string, args: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

// Mirror of String.prototype.isWellFormed (ES2024) so the ES2022 server target
// still typechecks: reject unpaired UTF-16 surrogates that would corrupt
// PostgreSQL text columns.
export function isWellFormed(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}
