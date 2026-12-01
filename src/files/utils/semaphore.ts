import { ServiceUnavailableException } from '@nestjs/common';

/** Bounds concurrent work in this process; a waiter that cannot start in time gets 503. */
export class Semaphore {
  private active = 0;
  private waiters: Array<() => void> = [];

  constructor(
    private readonly limit: number,
    private readonly waitTimeoutMs: number,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        this.active++;
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(waiter => waiter !== grant);
        reject(new ServiceUnavailableException('Máy chủ đang bận xử lý ảnh, vui lòng thử lại'));
      }, this.waitTimeoutMs);
      this.waiters.push(grant);
    });
  }

  private release(): void {
    this.active--;
    this.waiters.shift()?.();
  }
}
