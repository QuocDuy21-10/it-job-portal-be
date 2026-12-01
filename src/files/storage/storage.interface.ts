/** Injection token: business code depends on this interface, never on a storage vendor SDK. */
export const STORAGE_SERVICE = Symbol('STORAGE_SERVICE');

/** `uploads` is private and holds unvalidated files; `media` is public and holds processed images. */
export type StorageBucket = 'uploads' | 'media';

export interface StoredObjectInfo {
  size: number;
  etag: string | null;
  lastModified: Date | null;
  metadata: Record<string, string>;
}

export interface ListedObject {
  key: string;
  size: number;
  lastModified: Date;
}

export interface PutObjectInput {
  bucket: StorageBucket;
  key: string;
  body: Buffer;
  contentType: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
}

export interface PresignPutInput {
  bucket: StorageBucket;
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds: number;
}

export interface StorageService {
  /** URL a browser can PUT exactly this content type and size to, until it expires. */
  presignPut(input: PresignPutInput): Promise<string>;
  /** `null` when the object does not exist. */
  head(bucket: StorageBucket, key: string): Promise<StoredObjectInfo | null>;
  /** Rejects with `ObjectTooLargeError` instead of buffering more than `maxBytes`. */
  getBuffer(bucket: StorageBucket, key: string, maxBytes: number): Promise<Buffer>;
  put(input: PutObjectInput): Promise<void>;
  /** Succeeds when the object is already gone. */
  delete(bucket: StorageBucket, key: string): Promise<void>;
  list(bucket: StorageBucket, prefix: string): AsyncIterable<ListedObject>;
  /** Public URL of an object in the `media` bucket. */
  publicUrl(key: string): string;
}

export class ObjectTooLargeError extends Error {}
