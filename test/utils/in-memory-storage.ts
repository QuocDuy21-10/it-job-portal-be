import { createHash } from 'crypto';
import {
  ListedObject,
  ObjectTooLargeError,
  PresignPutInput,
  PutObjectInput,
  StorageBucket,
  StorageService,
  StoredObjectInfo,
} from 'src/files/storage/storage.interface';

interface Stored {
  body: Buffer;
  metadata: Record<string, string>;
  lastModified: Date;
}

/** E2E stand-in for R2: same interface, objects kept in memory. */
export class InMemoryStorage implements StorageService {
  readonly objects = new Map<string, Stored>();

  has(bucket: StorageBucket, key: string): boolean {
    return this.objects.has(this.id(bucket, key));
  }

  /** What the browser does with a presigned URL. */
  simulatePut(bucket: StorageBucket, key: string, body: Buffer): void {
    this.objects.set(this.id(bucket, key), { body, metadata: {}, lastModified: new Date() });
  }

  async presignPut({ bucket, key }: PresignPutInput): Promise<string> {
    return `https://storage.e2e.test/${bucket}/${key}?signed=1`;
  }

  async head(bucket: StorageBucket, key: string): Promise<StoredObjectInfo | null> {
    const object = this.objects.get(this.id(bucket, key));
    if (!object) return null;
    return {
      size: object.body.length,
      etag: createHash('md5').update(object.body).digest('hex'),
      lastModified: object.lastModified,
      metadata: object.metadata,
    };
  }

  async getBuffer(bucket: StorageBucket, key: string, maxBytes: number): Promise<Buffer> {
    const object = this.objects.get(this.id(bucket, key));
    if (!object) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    if (object.body.length > maxBytes) throw new ObjectTooLargeError(key);
    return object.body;
  }

  async put({ bucket, key, body, metadata }: PutObjectInput): Promise<void> {
    this.objects.set(this.id(bucket, key), {
      body,
      metadata: metadata ?? {},
      lastModified: new Date(),
    });
  }

  async delete(bucket: StorageBucket, key: string): Promise<void> {
    this.objects.delete(this.id(bucket, key));
  }

  async *list(bucket: StorageBucket, prefix: string): AsyncIterable<ListedObject> {
    for (const [id, object] of this.objects) {
      if (!id.startsWith(this.id(bucket, prefix))) continue;
      yield {
        key: id.slice(bucket.length + 1),
        size: object.body.length,
        lastModified: object.lastModified,
      };
    }
  }

  publicUrl(key: string): string {
    return `${process.env.MEDIA_BASE_URL}/${key}`;
  }

  private id(bucket: StorageBucket, key: string): string {
    return `${bucket}/${key}`;
  }
}
