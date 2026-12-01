import { Queue, type JobsOptions } from 'bullmq';
import { bullConnection } from './redis';

/** Arka plan iş kuyrukları (BullMQ/Redis). Yönetim paneli iş ekler, worker işler. */
export const QUEUES = {
  backfill: 'mc-backfill',
  ipapi: 'mc-ipapi',
  notify: 'mc-notify',
  maintenance: 'mc-maintenance',
} as const;

export type QueueName = keyof typeof QUEUES;

const queues = new Map<QueueName, Queue>();

export function queue(name: QueueName): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(QUEUES[name], {
      connection: bullConnection(),
      defaultJobOptions: { removeOnComplete: { age: 86400 * 3, count: 5000 }, removeOnFail: { age: 86400 * 14, count: 5000 } },
    });
    queues.set(name, q);
  }
  return q;
}

export async function enqueue(name: QueueName, jobName: string, data: unknown, opts: JobsOptions = {}) {
  return queue(name).add(jobName, data, opts);
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close().catch(() => {})));
  queues.clear();
}
