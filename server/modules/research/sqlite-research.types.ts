// Typed contracts for the legacy SQLite research store. The Database alias keeps
// the repository decoupled from the concrete node:sqlite driver, mirroring the
// postgres Database interface in memory.types.ts.
import type { DatabaseSync } from 'node:sqlite';

export type Database = DatabaseSync;

export interface Job {
  id: string;
  ownerId: string | null;
  kind: string;
  status: string;
  input: Record<string, unknown>;
  result: unknown;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  ownerId: string | null;
  title: string;
  context: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface Event {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  time: string;
}

export interface ResearchStats {
  conversations: number;
  analysis: number;
  backtests: number;
}
