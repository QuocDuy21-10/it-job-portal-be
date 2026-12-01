import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { ImageProcessingService } from './image-processing.service';

const config = (overrides: Record<string, string> = {}) =>
  ({ get: (key: string) => overrides[key] }) as unknown as ConfigService;

const solid = (width: number, height: number, alpha = false) =>
  sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 255, g: 0, b: 0, alpha: 0.5 } : '#3366ff',
    },
  });

describe('ImageProcessingService', () => {
  const service = new ImageProcessingService(config());

  it('turns an avatar into a JPEG within 512px without upscaling small images', async () => {
    const big = await solid(2000, 1000).png().toBuffer();
    const out = await service.process(big, 'image/png', 'avatar');
    expect(out).toMatchObject({
      contentType: 'image/jpeg',
      extension: '.jpg',
      width: 512,
      height: 256,
    });
    expect((await sharp(out.buffer).metadata()).format).toBe('jpeg');

    const small = await solid(100, 80).png().toBuffer();
    expect(await service.process(small, 'image/png', 'avatar')).toMatchObject({
      width: 100,
      height: 80,
    });
  });

  it('applies EXIF orientation and strips metadata', async () => {
    const rotated = await solid(200, 100)
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret' } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(rotated).metadata()).exif).toBeDefined();

    const out = await service.process(rotated, 'image/jpeg', 'logo');
    const meta = await sharp(out.buffer).metadata();
    expect([meta.width, meta.height]).toEqual([100, 200]);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it('keeps transparency for logos and sizes covers and banners by width', async () => {
    const logo = await service.process(
      await solid(600, 600, true).png().toBuffer(),
      'image/png',
      'logo',
    );
    expect(logo.contentType).toBe('image/webp');
    expect((await sharp(logo.buffer).metadata()).hasAlpha).toBe(true);

    const cover = await service.process(
      await solid(4000, 1000).png().toBuffer(),
      'image/png',
      'cover',
    );
    expect(cover).toMatchObject({ width: 1920, height: 480 });
    const banner = await service.process(
      await solid(3000, 1000).png().toBuffer(),
      'image/png',
      'banner',
    );
    expect(banner.width).toBe(2400);
  });

  it('turns a GIF into a static image', async () => {
    const frame = await solid(20, 20).raw().toBuffer();
    const animated = await sharp(Buffer.concat([frame, Buffer.alloc(frame.length)]), {
      raw: { width: 20, height: 40, channels: 3, pageHeight: 20 },
    })
      .gif()
      .toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(2);

    const out = await service.process(animated, 'image/gif', 'logo');
    const meta = await sharp(out.buffer).metadata();
    expect(meta.pages ?? 1).toBe(1);
    expect([meta.width, meta.height]).toEqual([20, 20]);
  });

  describe('default limits (measured to fit the 450 MB backend container)', () => {
    it('refuses images above 17 million pixels', async () => {
      const large = await solid(4200, 4100).png().toBuffer();
      await expect(service.process(large, 'image/png', 'banner')).rejects.toThrow('điểm ảnh');
    });

    it('refuses interlaced 16-bit images, the costliest to decode, whatever their size', async () => {
      const deep = () => solid(10, 10).toColourspace('rgb16');
      const interlaced = await deep().png({ progressive: true }).toBuffer();
      await expect(service.process(interlaced, 'image/png', 'logo')).rejects.toThrow('16-bit');
      const plain = await deep().png().toBuffer();
      await expect(service.process(plain, 'image/png', 'logo')).resolves.toMatchObject({
        width: 10,
      });
    });

    it('decodes one image at a time', async () => {
      const defaults = new ImageProcessingService(config());
      let active = 0;
      let busiest = 0;
      jest.spyOn(defaults as any, 'transform').mockImplementation(async () => {
        busiest = Math.max(busiest, ++active);
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
      });
      const png = await solid(10, 10).png().toBuffer();
      await Promise.all([1, 2, 3].map(() => defaults.process(png, 'image/png', 'logo')));
      expect(busiest).toBe(1);
    });
  });

  it('rejects empty, mislabelled, corrupt and oversized images', async () => {
    await expect(service.process(Buffer.alloc(0), 'image/png', 'logo')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.process(Buffer.from('not an image at all'), 'image/jpeg', 'logo'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const png = await solid(10, 10).png().toBuffer();
    await expect(service.process(png, 'image/jpeg', 'logo')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    await expect(service.process(png.subarray(0, 40), 'image/png', 'logo')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );

    const tight = new ImageProcessingService(
      config({ IMAGE_MAX_DIMENSION: '100', IMAGE_MAX_INPUT_PIXELS: '5000' }),
    );
    const wide = await solid(200, 10).png().toBuffer();
    await expect(tight.process(wide, 'image/png', 'logo')).rejects.toThrow('100');
    const square = await solid(90, 90).png().toBuffer();
    await expect(tight.process(square, 'image/png', 'logo')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });
});
