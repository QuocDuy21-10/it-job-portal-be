import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT } from 'src/redis/redis.constants';
import { ImagePresetName } from './constants/image-presets';
import { UploadFolderType } from './constants/upload-policy';

export interface UploadIntent {
  uploadId: string;
  userId: string;
  folderType: UploadFolderType;
  preset: ImagePresetName;
  contentType: string;
  size: number;
  originalName: string | null;
  key: string;
}
export type NewUploadIntent = Omit<UploadIntent, 'uploadId' | 'key'>;

export const MAX_OPEN_INTENTS_PER_USER = 5;
const DEFAULT_TTL_SECONDS = 300;
const intentKey = (uploadId: string) => `upload-intent:${uploadId}`;
const userKey = (userId: string) => `upload-intents:user:${userId}`;

/** Remembers who asked to upload what, between the presigned PUT and the completion call. */
@Injectable()
export class UploadIntentService {
  readonly ttlSeconds: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService,
  ) {
    const ttl = Number.parseInt(String(config.get('UPLOAD_INTENT_TTL_SECONDS') ?? ''), 10);
    this.ttlSeconds = ttl > 0 ? ttl : DEFAULT_TTL_SECONDS;
  }

  async create(input: NewUploadIntent): Promise<UploadIntent> {
    const now = Date.now();
    const owned = userKey(input.userId);
    // shortcut: count-then-add is not atomic, so parallel requests can exceed the cap by a few; use a Lua script if it is abused.
    await this.redis.zremrangebyscore(owned, 0, now);
    if ((await this.redis.zcard(owned)) >= MAX_OPEN_INTENTS_PER_USER) {
      throw new HttpException(
        'Bạn có quá nhiều lượt tải lên đang chờ, vui lòng thử lại sau',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const uploadId = randomUUID();
    const intent: UploadIntent = { ...input, uploadId, key: `tmp/${input.folderType}/${uploadId}` };
    await this.redis
      .multi()
      .set(intentKey(uploadId), JSON.stringify(intent), 'EX', this.ttlSeconds)
      .zadd(owned, now + this.ttlSeconds * 1000, uploadId)
      .expire(owned, this.ttlSeconds)
      .exec();
    return intent;
  }

  async find(uploadId: string, userId: string): Promise<UploadIntent | null> {
    const raw = await this.redis.get(intentKey(uploadId));
    if (!raw) return null;
    const intent = JSON.parse(raw) as UploadIntent;
    // Same answer as a missing id, so upload ids of other users cannot be probed.
    return intent.userId === userId ? intent : null;
  }

  /** Consumes the intent; `true` for exactly one caller, so parallel completions cannot both publish. */
  async claim(intent: UploadIntent): Promise<boolean> {
    if ((await this.redis.del(intentKey(intent.uploadId))) !== 1) return false;
    await this.redis.zrem(userKey(intent.userId), intent.uploadId);
    return true;
  }
}
