import { ServiceUnavailableException } from '@nestjs/common';
import { Semaphore } from './semaphore';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(r => (resolve = r));
  return { promise, resolve };
};

describe('Semaphore', () => {
  afterEach(() => jest.useRealTimers());

  it('runs at most `limit` tasks at once and starts the next when one finishes', async () => {
    const semaphore = new Semaphore(1, 1_000);
    const first = deferred();
    const order: string[] = [];
    const a = semaphore.run(async () => {
      order.push('a:start');
      await first.promise;
      order.push('a:end');
    });
    const b = semaphore.run(async () => {
      order.push('b:start');
    });
    await Promise.resolve();
    expect(order).toEqual(['a:start']);
    first.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('rejects a waiter with 503 after the timeout and keeps the slot usable', async () => {
    jest.useFakeTimers();
    const semaphore = new Semaphore(1, 50);
    const hold = deferred();
    const a = semaphore.run(() => hold.promise);
    const b = semaphore.run(async () => 'never');
    jest.advanceTimersByTime(51);
    await expect(b).rejects.toBeInstanceOf(ServiceUnavailableException);
    hold.resolve();
    await a;
    await expect(
      semaphore.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(semaphore.run(async () => 'ok')).resolves.toBe('ok');
  });
});
