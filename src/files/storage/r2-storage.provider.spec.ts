import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'stream';
import { R2StorageProvider } from './r2-storage.provider';
import { ObjectTooLargeError } from './storage.interface';

const env: Record<string, string> = {
  R2_ACCOUNT_ID: 'acc123',
  R2_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  R2_SECRET_ACCESS_KEY: 'secret',
  R2_UPLOADS_BUCKET: 'up-bucket',
  R2_MEDIA_BUCKET: 'media-bucket',
  MEDIA_BASE_URL: 'https://media.example.com',
};
const config = { getOrThrow: (key: string) => env[key] } as unknown as ConfigService;

describe('R2StorageProvider', () => {
  let provider: R2StorageProvider;
  let send: jest.SpyInstance;

  beforeEach(() => {
    provider = new R2StorageProvider(config);
    send = jest.spyOn(S3Client.prototype, 'send');
  });
  afterEach(() => send.mockRestore());

  it('presigns a PUT on the uploads bucket that signs content type and length', async () => {
    const url = new URL(
      await provider.presignPut({
        bucket: 'uploads',
        key: 'tmp/avatar/abc',
        contentType: 'image/png',
        contentLength: 1234,
        expiresInSeconds: 300,
      }),
    );
    expect(url.host).toContain('acc123.r2.cloudflarestorage.com');
    expect(url.pathname).toContain('/tmp/avatar/abc');
    expect(`${url.host}${url.pathname}`).toContain('up-bucket');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    const signed = (url.searchParams.get('X-Amz-SignedHeaders') ?? '').split(';');
    expect(signed).toEqual(expect.arrayContaining(['content-length', 'content-type', 'host']));
    // A checksum of an empty body in the URL would make R2 reject the browser's real bytes.
    expect(url.search).not.toContain('x-amz-checksum');
  });

  it('maps a 404 HEAD to null and returns metadata otherwise', async () => {
    send.mockRejectedValueOnce(
      Object.assign(new Error('nf'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }),
    );
    await expect(provider.head('media', 'images/a/x.webp')).resolves.toBeNull();

    send.mockResolvedValueOnce({
      ContentLength: 10,
      ETag: '"abc"',
      LastModified: new Date(0),
      Metadata: { owner: 'u1' },
    });
    await expect(provider.head('media', 'images/a/x.webp')).resolves.toEqual({
      size: 10,
      etag: 'abc',
      lastModified: new Date(0),
      metadata: { owner: 'u1' },
    });
    expect(send.mock.calls[1][0]).toBeInstanceOf(HeadObjectCommand);
    expect(send.mock.calls[1][0].input).toEqual({ Bucket: 'media-bucket', Key: 'images/a/x.webp' });
  });

  it('propagates other HEAD errors instead of reporting a missing object', async () => {
    send.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { $metadata: { httpStatusCode: 403 } }),
    );
    await expect(provider.head('media', 'k')).rejects.toThrow('denied');
  });

  it('reads a body up to maxBytes and refuses a larger one', async () => {
    send.mockResolvedValueOnce({ ContentLength: 3, Body: Readable.from([Buffer.from('abc')]) });
    await expect(provider.getBuffer('uploads', 'k', 3)).resolves.toEqual(Buffer.from('abc'));

    send.mockResolvedValueOnce({
      ContentLength: undefined,
      Body: Readable.from([Buffer.from('abcd')]),
    });
    await expect(provider.getBuffer('uploads', 'k', 3)).rejects.toBeInstanceOf(ObjectTooLargeError);
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });

  it('puts with content type, cache control and metadata', async () => {
    send.mockResolvedValueOnce({});
    await provider.put({
      bucket: 'media',
      key: 'images/a/x.webp',
      body: Buffer.from('x'),
      contentType: 'image/webp',
      cacheControl: 'public, max-age=1',
      metadata: { owner: 'u1' },
    });
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'media-bucket',
      Key: 'images/a/x.webp',
      ContentType: 'image/webp',
      CacheControl: 'public, max-age=1',
      Metadata: { owner: 'u1' },
      ContentLength: 1,
    });
  });

  it('deletes and lists across pages', async () => {
    send.mockResolvedValueOnce({});
    await provider.delete('media', 'images/a/x.webp');
    expect(send.mock.calls[0][0]).toBeInstanceOf(DeleteObjectCommand);

    send
      .mockResolvedValueOnce({
        Contents: [{ Key: 'images/a/1', Size: 1, LastModified: new Date(1) }],
        IsTruncated: true,
        NextContinuationToken: 't',
      })
      .mockResolvedValueOnce({
        Contents: [{ Key: 'images/a/2', Size: 2, LastModified: new Date(2) }],
        IsTruncated: false,
      });
    const keys: string[] = [];
    for await (const item of provider.list('media', 'images/a/')) keys.push(item.key);
    expect(keys).toEqual(['images/a/1', 'images/a/2']);
    expect(send.mock.calls[2][0]).toBeInstanceOf(ListObjectsV2Command);
    expect(send.mock.calls[2][0].input).toMatchObject({ ContinuationToken: 't' });
  });

  it('builds public URLs from MEDIA_BASE_URL', () => {
    expect(provider.publicUrl('images/company/x.webp')).toBe(
      'https://media.example.com/images/company/x.webp',
    );
  });
});
