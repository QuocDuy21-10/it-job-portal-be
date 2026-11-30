import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ERole } from 'src/casl/enums/role.enum';
import { IUser } from 'src/users/user.interface';
import {
  IMMUTABLE_CACHE_CONTROL,
  ImagePresetName,
  imageKey,
  resolvePreset,
} from './constants/image-presets';
import { UPLOAD_POLICIES, UploadFolderType } from './constants/upload-policy';
import { CreateUploadIntentDto } from './dto/create-upload-intent.dto';
import { ImageProcessingService } from './image-processing.service';
import { STORAGE_SERVICE, StorageService } from './storage/storage.interface';
import { UploadIntentService } from './upload-intent.service';

export interface UploadedFileInfo {
  fileName: string;
  originalName: string;
  mimeType: string;
  size: number;
  folderType: UploadFolderType;
  url: string;
}

export interface UploadIntentResponse {
  uploadId: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresInSeconds: number;
}

interface StoreImageInput {
  bytes: Buffer;
  declaredMime: string;
  folderType: UploadFolderType;
  preset: ImagePresetName;
  ownerId: string;
  originalName: string | null;
}

// "." and ".." are refused: a client would normalize them into another key.
const SAFE_NAME = /^(?!\.{1,2}$)[a-zA-Z0-9._-]+$/;
const SAFE_FOLDER = /^[a-zA-Z0-9_-]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
    private readonly intents: UploadIntentService,
    private readonly images: ImageProcessingService,
  ) {}

  buildFileUrl(folderType: string, fileName: string): string {
    if (!fileName) {
      throw new BadRequestException('Tên tệp là bắt buộc');
    }
    return this.storage.publicUrl(imageKey(folderType, fileName));
  }

  async createUploadIntent(user: IUser, dto: CreateUploadIntentDto): Promise<UploadIntentResponse> {
    const policy = UPLOAD_POLICIES[dto.folderType];
    if (!policy.allowedMimeTypes.includes(dto.contentType)) {
      throw new UnprocessableEntityException(
        `Loại tệp không hợp lệ cho '${dto.folderType}'. Định dạng cho phép: ${policy.allowedExtensions.join(', ')}`,
      );
    }
    if (dto.size > policy.maxSizeBytes) {
      throw new PayloadTooLargeException(`Tệp vượt quá ${policy.maxSizeBytes / (1024 * 1024)} MB`);
    }

    const intent = await this.intents.create({
      userId: String(user._id),
      folderType: dto.folderType,
      preset: resolvePreset(dto.folderType, dto.purpose),
      contentType: dto.contentType,
      size: dto.size,
      originalName: dto.originalName ?? null,
    });
    const uploadUrl = await this.storage.presignPut({
      bucket: 'uploads',
      key: intent.key,
      contentType: intent.contentType,
      contentLength: intent.size,
      expiresInSeconds: this.intents.ttlSeconds,
    });
    return {
      uploadId: intent.uploadId,
      uploadUrl,
      headers: { 'Content-Type': intent.contentType },
      expiresInSeconds: this.intents.ttlSeconds,
    };
  }

  async completeUpload(user: IUser, uploadId: string): Promise<UploadedFileInfo> {
    const intent = await this.intents.find(uploadId, String(user._id));
    // One attempt per intent: the client starts a new one after any failure.
    if (!intent || !(await this.intents.claim(intent))) {
      throw new NotFoundException('Không tìm thấy phiên tải lên');
    }

    try {
      const uploaded = await this.storage.head('uploads', intent.key);
      if (!uploaded) {
        throw new BadRequestException('Chưa nhận được tệp tải lên');
      }
      if (uploaded.size !== intent.size) {
        throw new UnprocessableEntityException('Kích thước tệp không khớp với yêu cầu tải lên');
      }
      const bytes = await this.storage.getBuffer('uploads', intent.key, intent.size);
      return await this.storeImage({
        bytes,
        declaredMime: intent.contentType,
        folderType: intent.folderType,
        preset: intent.preset,
        ownerId: intent.userId,
        originalName: intent.originalName,
      });
    } finally {
      await this.storage
        .delete('uploads', intent.key)
        .catch(error =>
          this.logger.warn(`Could not delete tmp upload ${intent.key}: ${error.message}`),
        );
    }
  }

  /** Multipart path kept for one release (old FE builds); same pipeline as completeUpload. */
  storeMultipartImage(
    file: Express.Multer.File,
    folderType: UploadFolderType,
    user: IUser,
  ): Promise<UploadedFileInfo> {
    if (!file?.buffer) {
      throw new BadRequestException('Tệp là bắt buộc');
    }
    return this.storeImage({
      bytes: file.buffer,
      declaredMime: file.mimetype,
      folderType,
      preset: resolvePreset(folderType),
      ownerId: String(user._id),
      originalName: file.originalname,
    });
  }

  /** `null` when the image does not exist; `owner` is null for files migrated from disk. */
  async headImage(folderType: string, fileName: string): Promise<{ owner: string | null } | null> {
    this.assertSafe(folderType, fileName);
    const info = await this.storage.head('media', imageKey(folderType, fileName));
    return info ? { owner: info.metadata.owner ?? null } : null;
  }

  async assertOwnedImage(
    folderType: UploadFolderType,
    fileName: string,
    user: Pick<IUser, '_id' | 'role'>,
    missingMessage: string,
  ): Promise<void> {
    const image = await this.headImage(folderType, fileName);
    if (!image) {
      throw new BadRequestException(missingMessage);
    }
    if (user.role !== ERole.SUPER_ADMIN && image.owner !== String(user._id)) {
      throw new ForbiddenException('Không thể dùng ảnh do người khác tải lên');
    }
  }

  /**
   * Delete an image from the media bucket.
   * @param folderType - e.g. "company", "avatar"
   * @param fileName   - just the filename, no slashes
   */
  async deleteFile(folderType: string, fileName: string): Promise<void> {
    this.assertSafe(folderType, fileName);
    const key = imageKey(folderType, fileName);
    try {
      await this.storage.delete('media', key);
      this.logger.log(`Deleted ${key}`);
    } catch (error) {
      // Log but don't throw: deletion is best effort and the orphan cleanup cron retries.
      this.logger.warn(`Could not delete ${key}: ${(error as Error).message}`);
    }
  }

  async listFilesWithAge(
    folderType: string,
  ): Promise<Array<{ fileName: string; ageInMs: number }>> {
    if (!SAFE_FOLDER.test(folderType)) {
      throw new BadRequestException('Loại thư mục không hợp lệ');
    }
    const prefix = imageKey(folderType, '');
    const now = Date.now();
    const files: Array<{ fileName: string; ageInMs: number }> = [];
    for await (const item of this.storage.list('media', prefix)) {
      const fileName = item.key.slice(prefix.length);
      if (SAFE_NAME.test(fileName)) {
        files.push({ fileName, ageInMs: now - item.lastModified.getTime() });
      }
    }
    return files;
  }

  async cleanupOrphanedFiles(
    folderType: string,
    referencedFileNames: Set<string>,
    maxAgeMs: number = DAY_MS,
  ): Promise<{ scanned: number; deleted: number; errors: number }> {
    const files = await this.listFilesWithAge(folderType);

    if (referencedFileNames.size === 0 && files.length > 0) {
      // A failed or empty database read must never wipe the bucket.
      this.logger.error(
        `Orphaned file cleanup [${folderType}] aborted: no references but ${files.length} objects`,
      );
      return { scanned: files.length, deleted: 0, errors: 1 };
    }

    let deleted = 0;
    let errors = 0;

    for (const file of files) {
      // Skip files still in use or younger than the grace period
      if (referencedFileNames.has(file.fileName) || file.ageInMs < maxAgeMs) {
        continue;
      }
      try {
        await this.storage.delete('media', imageKey(folderType, file.fileName));
        deleted++;
      } catch {
        errors++;
      }
    }

    this.logger.log(
      `Orphaned file cleanup [${folderType}]: scanned=${files.length}, deleted=${deleted}, errors=${errors}`,
    );

    return { scanned: files.length, deleted, errors };
  }

  private async storeImage(input: StoreImageInput): Promise<UploadedFileInfo> {
    const processed = await this.images.process(input.bytes, input.declaredMime, input.preset);
    const fileName = `${randomUUID()}${processed.extension}`;
    const key = imageKey(input.folderType, fileName);
    await this.storage.put({
      bucket: 'media',
      key,
      body: processed.buffer,
      contentType: processed.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      metadata: { owner: input.ownerId },
    });
    return {
      fileName,
      originalName: input.originalName ?? fileName,
      mimeType: processed.contentType,
      size: processed.buffer.length,
      folderType: input.folderType,
      url: this.storage.publicUrl(key),
    };
  }

  private assertSafe(folderType: string, fileName: string): void {
    if (!SAFE_NAME.test(fileName) || !SAFE_FOLDER.test(folderType)) {
      throw new BadRequestException('Tên tệp hoặc loại thư mục không hợp lệ');
    }
  }
}
