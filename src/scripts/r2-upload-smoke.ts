import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { ImageProcessingService } from '../files/image-processing.service';
import { R2StorageProvider } from '../files/storage/r2-storage.provider';

// Usage: npm run smoke:r2 — checks the real R2 buckets named in .env (use the dev ones).
// Prints statuses, timings and sizes, never credentials or signed URLs.
async function main() {
  const config = new ConfigService(process.env);
  const storage = new R2StorageProvider(config);
  const images = new ImageProcessingService(config);
  images.onModuleInit();

  const input = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: '#88aacc' },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  const key = `tmp/smoke/${Date.now()}`;
  let finalKey: string | undefined;

  try {
    const url = await storage.presignPut({
      bucket: 'uploads',
      key,
      contentType: 'image/jpeg',
      contentLength: input.length,
      expiresInSeconds: 60,
    });
    const send = (body: Buffer) =>
      fetch(url, {
        method: 'PUT',
        body: new Uint8Array(body),
        headers: { 'Content-Type': 'image/jpeg' },
      });

    let started = Date.now();
    const put = await send(input);
    console.log(
      `presigned PUT: ${put.status} in ${Date.now() - started} ms, ${input.length} bytes`,
    );
    const wrongSize = await send(input.subarray(1));
    console.log(`PUT with a different size: ${wrongSize.status} (expected 403)`);

    started = Date.now();
    const bytes = await storage.getBuffer('uploads', key, input.length);
    const out = await images.process(bytes, 'image/jpeg', 'cover');
    console.log(
      `download + process: ${Date.now() - started} ms, ${input.length} -> ${out.buffer.length} bytes (${out.width}x${out.height})`,
    );

    finalKey = `images/smoke/${Date.now()}${out.extension}`;
    await storage.put({
      bucket: 'media',
      key: finalKey,
      body: out.buffer,
      contentType: out.contentType,
      cacheControl: 'public, max-age=60',
      metadata: { owner: 'smoke' },
    });
    const head = await storage.head('media', finalKey);
    console.log(`media HEAD: owner=${head?.metadata.owner} size=${head?.size}`);
    const published = await fetch(storage.publicUrl(finalKey));
    console.log(
      `public GET: ${published.status} ${published.headers.get('content-type')} cache-control=${published.headers.get('cache-control')}`,
    );
    if (!put.ok || !published.ok) process.exitCode = 1;
  } finally {
    await storage.delete('uploads', key);
    if (finalKey) await storage.delete('media', finalKey);
    console.log('cleaned up');
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
