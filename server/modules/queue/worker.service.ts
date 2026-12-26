import {queues, terminal} from '../../platform/config.mjs';
import {createCompact} from './compact.service.ts';
import type {Channel, Connection, Delivery, Kind, Task, WorkerDependencies} from './worker.types.ts';

const UUID = /^[0-9a-f-]{36}$/i;

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object') {
    if ('code' in error) return String((error as {code: unknown}).code);
    if ('name' in error) return String((error as {name: unknown}).name);
  }
  return undefined;
}

export class WorkerService {
  private stopped = false;
  private broker: {channel: Channel; connection: Connection} | null = null;
  private session: AbortController | null = null;
  private readonly active = new Set<AbortController>();
  private readonly compact: ReturnType<typeof createCompact> | null;
  private readonly kind: string;
  private readonly deps: WorkerDependencies;

  constructor(kind: string, deps: WorkerDependencies) {
    if (kind !== 'compact' && !Object.hasOwn(queues, kind)) {
      throw Error('Usage: node server/platform/worker.mjs index|analysis|backtest|compact');
    }
    this.kind = kind;
    this.deps = deps;
    this.compact = kind === 'compact'
      ? createCompact((channel, message, queueKind, signal) => this.consume(channel, message, queueKind, signal))
      : null;
  }

  stop(): void {
    this.stopped = true;
    this.session?.abort(Error('Worker 正在关闭'));
    for (const controller of this.active) controller.abort(Error('Worker 正在关闭'));
  }

  async consume(channel: Channel, message: Delivery | null, expectedKind?: Kind, sessionSignal?: AbortSignal): Promise<void> {
    if (!message) return;
    const kind = expectedKind ?? (this.kind as Kind);
    let task: Task | null = null;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let controller: AbortController | undefined;
    try {
      let body: {version: number; task_id: string};
      try {
        body = JSON.parse(message.content.toString());
        if (body.version !== 1 || !UUID.test(body.task_id)) throw Error();
      } catch {
        channel.nack(message, false, false);
        return;
      }
      const raw = (await this.deps.pool.query('SELECT * FROM agent_tasks WHERE id=$1', [body.task_id])).rows[0] as Task | undefined;
      if (!raw) { channel.nack(message, false, false); return; }
      if (raw.kind !== kind) { channel.nack(message, false, false); return; }
      if (sessionSignal?.aborted) return;
      task = await this.deps.store.claim(raw.id);
      if (!task) {
        if (['failed', 'needs_review'].includes(raw.status)) channel.nack(message, false, false);
        else channel.ack(message);
        return;
      }
      const current = task;
      controller = new AbortController();
      this.active.add(controller);
      let checking = false;
      heartbeat = setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
          const status = await this.deps.store.heartbeat(current);
          if (status !== 'running') controller!.abort(Error('任务已取消或执行租约失效'));
        } catch {
          controller!.abort(Error('无法续约，停止执行'));
        } finally {
          checking = false;
        }
      }, 10000);
      let timeoutMs = Number(process.env.TASK_TIMEOUT_MS || 600000);
      if (this.deps.billingEnabled && current.kind === 'analysis') {
        const budget = (await this.deps.pool.query('SELECT policy,created_at FROM ai_budgets WHERE task_id=$1', [current.id])).rows[0] as {policy: {timeoutSeconds: number}; created_at: string | Date} | undefined;
        if (budget) timeoutMs = Math.max(1, Math.min(timeoutMs, budget.policy.timeoutSeconds * 1000 - (Date.now() - new Date(budget.created_at).getTime())));
      }
      const timeout = setTimeout(() => controller!.abort(Error('任务超过执行时限')), timeoutMs);
      const signal = sessionSignal ? AbortSignal.any([controller!.signal, sessionSignal]) : controller!.signal;
      try {
        signal.throwIfAborted();
        await this.deps.execute(current, signal);
      } finally {
        clearTimeout(timeout);
      }
      await this.deps.emit(current, 'completed', {job: this.deps.jobView(await this.deps.store.get(current.id, current.owner_id))});
      channel.ack(message);
    } catch (error) {
      if (task) {
        try {
          const status = await this.deps.store.fail(task, error);
          await this.deps.emit(task, terminal(status) ? status : 'progress', {
            message: status === 'queued' ? '任务将重试'
              : status === 'needs_review' ? '模型调用结果未确认，请检查执行记录'
              : error instanceof Error ? error.message : String(error),
          });
          if (['failed', 'needs_review'].includes(status)) channel.nack(message, false, false);
          else channel.ack(message);
        } catch {
          try { await channel.close(); } catch { /* connection loss requeues the unacknowledged delivery */ }
        }
        this.deps.log('task.error', {task_id: task.id, trace_id: task.trace_id, attempt_id: task.attempt_id, code: errorCode(error)});
      } else {
        try { await channel.close(); } catch { /* already closed */ }
      }
    } finally {
      clearInterval(heartbeat);
      if (controller) this.active.delete(controller);
    }
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      try {
        this.broker = await this.deps.connectBroker();
        const {channel, connection} = this.broker;
        if (!this.compact) await channel.prefetch(Math.max(1, Math.min(8, Number(process.env.WORKER_CONCURRENCY || 1))));
        if (this.stopped) { await connection.close(); break; }
        const current = this.compact ? new AbortController() : null;
        this.session = current;
        const closed = new Promise<void>(resolve => {
          const disconnect = () => { current?.abort(Error('RabbitMQ 连接中断')); resolve(); };
          connection.once('close', disconnect);
          channel.once('close', disconnect);
        });
        if (this.compact) await this.compact.subscribe(channel, current!.signal);
        else await channel.consume(queues[this.kind as Kind], message => void this.consume(channel, message, this.kind as Kind), {noAck:false});
        this.deps.log('worker.ready', {kind: this.kind});
        while (!this.stopped) {
          const disconnected = await Promise.race([closed.then(() => true), this.deps.delay(1000).then(() => false)]);
          if (disconnected) break;
        }
      } catch (error) {
        this.deps.log('worker.unavailable', {kind: this.kind, code: errorCode(error)});
      }
      this.session?.abort(Error('RabbitMQ 连接中断'));
      for (const controller of this.active) controller.abort(Error('RabbitMQ 连接中断'));
      if (this.compact) await this.compact.drain();
      while (this.active.size) await this.deps.delay(100);
      await this.broker?.connection.close().catch(() => {});
      this.broker = null;
      if (!this.stopped) await this.deps.delay(3000);
    }
    if (this.deps.redis.isOpen) await this.deps.redis.quit();
    await this.deps.pool.end();
    await this.deps.shutdownTelemetry();
  }
}
