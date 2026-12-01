import { UploadFolderType } from './upload-policy';

export type ImagePresetName = 'avatar' | 'logo' | 'cover' | 'banner';
export const COMPANY_IMAGE_PURPOSES = ['logo', 'cover'] as const;
export type CompanyImagePurpose = (typeof COMPANY_IMAGE_PURPOSES)[number];

export interface ImagePreset {
  maxWidth: number;
  maxHeight?: number;
  format: 'jpeg' | 'webp';
  quality: number;
  flattenBackground?: string;
}

// Sizes follow how the FE renders each image; next/image does the per-viewport resizing.
export const IMAGE_PRESETS: Readonly<Record<ImagePresetName, ImagePreset>> = {
  // JPEG: @react-pdf/image (CV export) only decodes PNG and JPEG.
  avatar: {
    maxWidth: 512,
    maxHeight: 512,
    format: 'jpeg',
    quality: 82,
    flattenBackground: '#ffffff',
  },
  logo: { maxWidth: 512, maxHeight: 512, format: 'webp', quality: 82 },
  cover: { maxWidth: 1920, format: 'webp', quality: 82 },
  banner: { maxWidth: 2400, format: 'webp', quality: 80 },
};

export const resolvePreset = (
  folder: UploadFolderType,
  purpose?: CompanyImagePurpose,
): ImagePresetName => {
  if (folder === UploadFolderType.AVATAR) return 'avatar';
  if (folder === UploadFolderType.BANNER) return 'banner';
  return purpose === 'cover' ? 'cover' : 'logo';
};

/** Media-bucket key; mirrors the old `public/images/{folder}/{file}` path so stored names keep working. */
export const imageKey = (folder: string, fileName: string): string =>
  `images/${folder}/${fileName}`;

/** Keys never change (a replacement gets a new UUID), so CDNs and browsers may cache forever. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
