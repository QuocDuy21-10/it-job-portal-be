import sharp from 'sharp';

/** A real 8x8 image: uploads are decoded, so a bare file signature is no longer enough. */
export const tinyImage = (format: 'png' | 'webp' | 'jpeg'): Promise<Buffer> =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } })
    [format]()
    .toBuffer();
