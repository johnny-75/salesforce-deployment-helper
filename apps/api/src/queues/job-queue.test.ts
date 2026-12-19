import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.js';
import { createJobQueue, type JobQueueSpec, MemoryJobQueue } from './job-queue.js';

const unavailable = () => new AppError(503, 'thing_unavailable', 'Queue down.', 'Try later.');
const spec: JobQueueSpec<{ id: string }> = {
  queue: 'things',
  logContext: 'Things',
  purpose: 'things',
  jobName: () => 'do',
  jobId: (job) => `do-${job.id}`,
  unavailable,
};

describe('createJobQueue', () => {
  it('keeps jobs in memory under test', async () => {
    const queue = createJobQueue(spec, { NODE_ENV: 'test' });
    expect(queue).toBeInstanceOf(MemoryJobQueue);
    await queue.enqueue({ id: 'a' });
    expect((queue as MemoryJobQueue<{ id: string }>).jobs).toEqual([{ id: 'a' }]);
  });

  it('refuses to start in production without Redis, naming what the queue is for', () => {
    expect(() => createJobQueue(spec, { NODE_ENV: 'production' })).toThrow(
      'REDIS_URL is not set. The API queues things for the worker.',
    );
  });
});

describe('MemoryJobQueue', () => {
  it("throws the spec's explained error when failing", async () => {
    const queue = new MemoryJobQueue<{ id: string }>(unavailable);
    queue.failing = true;
    await expect(queue.enqueue({ id: 'a' })).rejects.toMatchObject({
      status: 503,
      code: 'thing_unavailable',
    });
  });
});
