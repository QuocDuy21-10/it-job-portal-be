import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'stream';
import {
  ListedObject,
  ObjectTooLargeError,
  PresignPutInput,
  PutObjectInput,
  StorageBucket,
  StorageService,
  StoredObjectInfo,
} from './storage.interface';

const CONNECTION_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;

const isNotFound = (error: unknown): boolean => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
};

const tooLarge = (key: string, maxBytes: number) =>
  new ObjectTooLargeError(`Object ${key} is larger than ${maxBytes} bytes`);

/** Cloudflare R2 through its S3-compatible API. */
@Injectable()
export class R2StorageProvider implements StorageService {
  private readonly client: S3Client;
  private readonly buckets: Record<StorageBucket, string>;
  private readonly mediaBaseUrl: string;

  constructor(config: ConfigService) {
    const accountId = config.getOrThrow<string>('R2_ACCOUNT_ID');
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.getOrThrow<string>('R2_ACCESS_KEY_ID'),
        secretAccessKey: config.getOrThrow<string>('R2_SECRET_ACCESS_KEY'),
      },
      maxAttempts: MAX_ATTEMPTS,
      requestHandler: {
        connectionTimeout: CONNECTION_TIMEOUT_MS,
        requestTimeout: REQUEST_TIMEOUT_MS,
      },
      // The SDK's default CRC32 would be computed for an empty body in presigned URLs and R2 rejects it.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    this.buckets = {
      uploads: config.getOrThrow<string>('R2_UPLOADS_BUCKET'),
      media: config.getOrThrow<string>('R2_MEDIA_BUCKET'),
    };
    this.mediaBaseUrl = config.getOrThrow<string>('MEDIA_BASE_URL');
  }

  presignPut(input: PresignPutInput): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.buckets[input.bucket],
      Key: input.key,
      ContentType: input.contentType,
      ContentLength: input.contentLength,
    });
    // Signing both headers makes R2 reject a PUT whose type or size differs from the intent.
    return getSignedUrl(this.client, command, {
      expiresIn: input.expiresInSeconds,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
  }

  async head(bucket: StorageBucket, key: string): Promise<StoredObjectInfo | null> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.buckets[bucket], Key: key }),
      );
      return {
        size: res.ContentLength ?? 0,
        etag: res.ETag ? res.ETag.replace(/"/g, '') : null,
        lastModified: res.LastModified ?? null,
        metadata: res.Metadata ?? {},
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async getBuffer(bucket: StorageBucket, key: string, maxBytes: number): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.buckets[bucket], Key: key }),
    );
    const body = res.Body as Readable | undefined;
    if (res.ContentLength !== undefined && res.ContentLength > maxBytes) {
      body?.destroy();
      throw tooLarge(key, maxBytes);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of body ?? []) {
      total += (chunk as Buffer).length;
      if (total > maxBytes) {
        body?.destroy();
        throw tooLarge(key, maxBytes);
      }
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async put(input: PutObjectInput): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.buckets[input.bucket],
        Key: input.key,
        Body: input.body,
        ContentLength: input.body.length,
        ContentType: input.contentType,
        CacheControl: input.cacheControl,
        Metadata: input.metadata,
      }),
    );
  }

  async delete(bucket: StorageBucket, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.buckets[bucket], Key: key }));
  }

  async *list(bucket: StorageBucket, prefix: string): AsyncIterable<ListedObject> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.buckets[bucket],
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const item of page.Contents ?? []) {
        if (item.Key) {
          yield {
            key: item.Key,
            size: item.Size ?? 0,
            lastModified: item.LastModified ?? new Date(0),
          };
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  publicUrl(key: string): string {
    return `${this.mediaBaseUrl}/${key}`;
  }
}
