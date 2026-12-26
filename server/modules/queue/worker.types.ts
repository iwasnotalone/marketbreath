import type {queues} from '../../platform/config.mjs';

export type Kind = keyof typeof queues;
export interface Delivery { content: Buffer }
export interface Connection {
  once(event: 'close', listener: () => void): void;
  close(): Promise<unknown>;
}
export interface Channel extends Connection {
  prefetch(count: number): Promise<unknown>;
  consume(queue: string, handler: (message: Delivery | null) => void, options: {noAck: false}): Promise<unknown>;
  ack(message: Delivery): void;
  nack(message: Delivery, multiple: false, requeue: false): void;
}
export interface Task {
  id: string;
  kind: Kind;
  status: string;
  owner_id: string;
  trace_id: string;
  attempt_id: string;
}
export interface Budget { policy: {timeoutSeconds: number}; created_at: Date | string }
export interface WorkerDependencies {
  connectBroker(): Promise<{channel: Channel; connection: Connection}>;
  pool: {
    query(sql: string, args: string[]): Promise<{rows: unknown[]}>;
    end(): Promise<unknown>;
  };
  store: {
    claim(id: string): Promise<Task | null>;
    heartbeat(task: Task): Promise<string | undefined>;
    get(id: string, owner: string): Promise<unknown>;
    fail(task: Task, error: unknown): Promise<string>;
  };
  jobView(row: unknown): unknown;
  execute(task: Task, signal: AbortSignal): Promise<unknown>;
  emit(task: Task, event: string, payload: Record<string, unknown>): Promise<unknown>;
  log(event: string, fields: Record<string, unknown>): void;
  billingEnabled: boolean;
  redis: {isOpen: boolean; quit(): Promise<unknown>};
  shutdownTelemetry(): Promise<unknown> | void;
  delay(ms: number): Promise<void>;
}
