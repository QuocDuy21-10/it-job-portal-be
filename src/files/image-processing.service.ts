import {
  BadRequestException,
  Injectable,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp, { Metadata } from 'sharp';
import { IMAGE_PRESETS, ImagePreset, ImagePresetName } from './constants/image-presets';
import { IMAGE_SIGNATURE_BYTES, matchesImageSignature } from './constants/upload-policy';
import { Semaphore } from './utils/semaphore';

export interface ProcessedImage {
  buffer: Buffer;
  contentType: 'image/jpeg' | 'image/webp';
  extension: '.jpg' | '.webp';
  width: number;
  height: number;
}

// Measured in the 450 MB container (about 210 MB idle): progressive JPEG, interlaced PNG and GIF are decoded
// whole, so one 40 MP file under 1 MB gets the process OOM-killed. Re-measure before raising either value.
const DEFAULT_MAX_INPUT_PIXELS = 17_000_000;
const DEFAULT_MAX_DIMENSION = 8_000;
const DEFAULT_CONCURRENCY = 1;
const SEMAPHORE_WAIT_MS = 10_000;

const positiveInt = (value: unknown, fallback: number): number => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return parsed > 0 ? parsed : fallback;
};

const corrupt = () => new UnprocessableEntityException('Tệp ảnh bị hỏng hoặc không được hỗ trợ');

/** Validates an untrusted image and re-encodes it; only its output is ever published. */
@Injectable()
export class ImageProcessingService implements OnModuleInit {
  private readonly maxInputPixels: number;
  private readonly maxDimension: number;
  private readonly semaphore: Semaphore;

  constructor(config: ConfigService) {
    this.maxInputPixels = positiveInt(
      config.get('IMAGE_MAX_INPUT_PIXELS'),
      DEFAULT_MAX_INPUT_PIXELS,
    );
    this.maxDimension = positiveInt(config.get('IMAGE_MAX_DIMENSION'), DEFAULT_MAX_DIMENSION);
    this.semaphore = new Semaphore(
      positiveInt(config.get('IMAGE_PROCESSING_CONCURRENCY'), DEFAULT_CONCURRENCY),
      SEMAPHORE_WAIT_MS,
    );
  }

  onModuleInit(): void {
    // One libvips thread per image and no decoded-image cache: the container has little memory.
    sharp.concurrency(1);
    sharp.cache(false);
  }

  async process(
    input: Buffer,
    declaredMime: string,
    presetName: ImagePresetName,
  ): Promise<ProcessedImage> {
    if (input.length === 0) {
      throw new BadRequestException('Tệp tải lên đang rỗng');
    }
    if (!matchesImageSignature(input.subarray(0, IMAGE_SIGNATURE_BYTES), declaredMime)) {
      throw new UnprocessableEntityException('Nội dung tệp không khớp với loại tệp đã khai báo');
    }
    return this.semaphore.run(() => this.transform(input, IMAGE_PRESETS[presetName]));
  }

  private async transform(input: Buffer, preset: ImagePreset): Promise<ProcessedImage> {
    // pages: 1 decodes only the first GIF frame; failOn rejects truncated files instead of padding them.
    const options = {
      limitInputPixels: this.maxInputPixels,
      failOn: 'error' as const,
      pages: 1,
    };
    await this.assertDimensions(input);

    let pipeline = sharp(input, options).rotate().resize({
      width: preset.maxWidth,
      height: preset.maxHeight,
      fit: 'inside',
      withoutEnlargement: true,
    });
    if (preset.flattenBackground) {
      pipeline = pipeline.flatten({ background: preset.flattenBackground });
    }
    pipeline =
      preset.format === 'jpeg'
        ? pipeline.jpeg({ quality: preset.quality, mozjpeg: true })
        : pipeline.webp({ quality: preset.quality });

    try {
      const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
      return {
        buffer: data,
        contentType: preset.format === 'jpeg' ? 'image/jpeg' : 'image/webp',
        extension: preset.format === 'jpeg' ? '.jpg' : '.webp',
        width: info.width,
        height: info.height,
      };
    } catch {
      throw corrupt();
    }
  }

  /** Reads the header only, so a decompression bomb is refused before any pixel is decoded. */
  private async assertDimensions(input: Buffer): Promise<void> {
    let meta: Metadata;
    try {
      // limitInputPixels off here: the checks below give the precise message.
      meta = await sharp(input, { limitInputPixels: false, pages: 1 }).metadata();
    } catch {
      throw corrupt();
    }
    const { width, height, depth, isProgressive } = meta;
    if (!width || !height) throw corrupt();
    // Decoded whole at 8 bytes a pixel: at the pixel limit it leaves about 20 MB of the container free.
    if (isProgressive && depth === 'ushort') {
      throw new UnprocessableEntityException('Không hỗ trợ ảnh 16-bit dạng interlaced');
    }
    if (width > this.maxDimension || height > this.maxDimension) {
      throw new UnprocessableEntityException(
        `Chiều rộng và chiều cao ảnh tối đa ${this.maxDimension}px`,
      );
    }
    if (width * height > this.maxInputPixels) {
      throw new UnprocessableEntityException('Ảnh có quá nhiều điểm ảnh');
    }
  }
}
