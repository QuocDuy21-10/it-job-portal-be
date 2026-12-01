import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UploadFolderType } from './constants/upload-policy';
import { MAX_OPEN_INTENTS_PER_USER, UploadIntentService } from './upload-intent.service';

class FakeRedis {
  strings = new Map<string, string>();
  zsets = new Map<string, Map<string, number>>();

  async get(key: string) {
    return this.strings.get(key) ?? null;
  }
  async del(key: string) {
    return this.strings.delete(key) ? 1 : 0;
  }
  async zrem(key: string, member: string) {
    this.zsets.get(key)?.delete(member);
  }
  async zremrangebyscore(key: string, min: number, max: number) {
    const set = this.zsets.get(key);
    set?.forEach((score, member) => {
      if (score >= min && score <= max) set.delete(member);
    });
  }
  async zcard(key: string) {
    return this.zsets.get(key)?.size ?? 0;
  }
  multi() {
    const ops: Array<() => void> = [];
    const chain = {
      set: (key: string, value: string) => {
        ops.push(() => this.strings.set(key, value));
        return chain;
      },
      zadd: (key: string, score: number, member: string) => {
        ops.push(() => {
          const set = this.zsets.get(key) ?? new Map<string, number>();
          set.set(member, score);
          this.zsets.set(key, set);
        });
        return chain;
      },
      expire: () => chain,
      exec: async () => {
        ops.forEach(op => op());
        return [];
      },
    };
    return chain;
  }
}

const config = { get: () => undefined } as unknown as ConfigService;
const input = {
  userId: 'u1',
  folderType: UploadFolderType.AVATAR,
  preset: 'avatar' as const,
  contentType: 'image/png',
  size: 100,
  originalName: 'me.png',
};

describe('UploadIntentService', () => {
  let redis: FakeRedis;
  let service: UploadIntentService;

  beforeEach(() => {
    redis = new FakeRedis();
    service = new UploadIntentService(redis as never, config);
  });

  it('creates an intent with a server-built tmp key and finds it only for its owner', async () => {
    const intent = await service.create(input);
    expect(intent.key).toBe(`tmp/avatar/${intent.uploadId}`);
    expect(intent.uploadId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(service.find(intent.uploadId, 'u1')).resolves.toEqual(intent);
    await expect(service.find(intent.uploadId, 'someone-else')).resolves.toBeNull();
    await expect(service.find('missing', 'u1')).resolves.toBeNull();
  });

  it('lets exactly one caller claim an intent', async () => {
    const intent = await service.create(input);

    const claims = await Promise.all([service.claim(intent), service.claim(intent)]);

    expect(claims.sort()).toEqual([false, true]);
    await expect(service.find(intent.uploadId, 'u1')).resolves.toBeNull();
  });

  it('caps open intents per user and frees a slot once one is claimed', async () => {
    const created = [];
    for (let i = 0; i < MAX_OPEN_INTENTS_PER_USER; i++) {
      created.push(await service.create(input));
    }
    await expect(service.create(input)).rejects.toBeInstanceOf(HttpException);
    await expect(service.create({ ...input, userId: 'u2' })).resolves.toBeDefined();
    await service.claim(created[0]);
    await expect(service.find(created[0].uploadId, 'u1')).resolves.toBeNull();
    await expect(service.create(input)).resolves.toBeDefined();
  });

  it('defaults the TTL to 300 seconds', () => {
    expect(service.ttlSeconds).toBe(300);
  });
});
