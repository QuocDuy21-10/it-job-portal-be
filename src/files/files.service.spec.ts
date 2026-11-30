import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ERole } from 'src/casl/enums/role.enum';
import { IUser } from 'src/users/user.interface';
import { IMMUTABLE_CACHE_CONTROL } from './constants/image-presets';
import { UploadFolderType } from './constants/upload-policy';
import { FilesService } from './files.service';
import { ImageProcessingService } from './image-processing.service';
import { StorageService } from './storage/storage.interface';
import { UploadIntent, UploadIntentService } from './upload-intent.service';

const user = { _id: 'u1', role: ERole.NORMAL_USER } as unknown as IUser;
const admin = { _id: 'a1', role: ERole.SUPER_ADMIN } as unknown as IUser;

const makeStorage = () => ({
  presignPut: jest.fn().mockResolvedValue('https://signed.example/put'),
  head: jest.fn(),
  getBuffer: jest.fn(),
  put: jest.fn().mockResolvedValue(undefined),
  delete: jest.fn().mockResolvedValue(undefined),
  list: jest.fn(),
  publicUrl: jest.fn((key: string) => `https://media.example.com/${key}`),
});

const intent: UploadIntent = {
  uploadId: '11111111-1111-4111-8111-111111111111',
  userId: 'u1',
  folderType: UploadFolderType.AVATAR,
  preset: 'avatar',
  contentType: 'image/png',
  size: 3,
  originalName: 'me.png',
  key: 'tmp/avatar/x',
};

const objectInfo = (size: number, metadata: Record<string, string> = {}) => ({
  size,
  etag: null,
  lastModified: null,
  metadata,
});

async function* items(list: Array<{ key: string; size: number; lastModified: Date }>) {
  yield* list;
}

describe('FilesService', () => {
  let storage: ReturnType<typeof makeStorage>;
  let intents: { create: jest.Mock; find: jest.Mock; claim: jest.Mock; ttlSeconds: number };
  let images: { process: jest.Mock };
  let service: FilesService;

  beforeEach(() => {
    storage = makeStorage();
    intents = {
      create: jest.fn().mockResolvedValue(intent),
      find: jest.fn(),
      claim: jest.fn().mockResolvedValue(true),
      ttlSeconds: 300,
    };
    images = {
      process: jest.fn().mockResolvedValue({
        buffer: Buffer.from('out'),
        contentType: 'image/jpeg',
        extension: '.jpg',
        width: 1,
        height: 1,
      }),
    };
    service = new FilesService(
      storage as unknown as StorageService,
      intents as unknown as UploadIntentService,
      images as unknown as ImageProcessingService,
    );
  });

  describe('createUploadIntent', () => {
    it('checks the folder policy and presigns a PUT for the intent key', async () => {
      const res = await service.createUploadIntent(user, {
        folderType: UploadFolderType.AVATAR,
        contentType: 'image/png',
        size: 3,
        originalName: 'me.png',
      });
      expect(intents.create).toHaveBeenCalledWith({
        userId: 'u1',
        folderType: 'avatar',
        preset: 'avatar',
        contentType: 'image/png',
        size: 3,
        originalName: 'me.png',
      });
      expect(storage.presignPut).toHaveBeenCalledWith({
        bucket: 'uploads',
        key: 'tmp/avatar/x',
        contentType: 'image/png',
        contentLength: 3,
        expiresInSeconds: 300,
      });
      expect(res).toEqual({
        uploadId: intent.uploadId,
        uploadUrl: 'https://signed.example/put',
        headers: { 'Content-Type': 'image/png' },
        expiresInSeconds: 300,
      });
    });

    it('refuses a type the folder does not allow and a size over its limit', async () => {
      await expect(
        service.createUploadIntent(user, {
          folderType: UploadFolderType.BANNER,
          contentType: 'image/gif',
          size: 3,
        }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      await expect(
        service.createUploadIntent(user, {
          folderType: UploadFolderType.AVATAR,
          contentType: 'image/png',
          size: 6 * 1024 * 1024,
        }),
      ).rejects.toBeInstanceOf(PayloadTooLargeException);
      expect(intents.create).not.toHaveBeenCalled();
    });

    it('uses the cover preset only for company covers', async () => {
      await service.createUploadIntent(user, {
        folderType: UploadFolderType.COMPANY,
        purpose: 'cover',
        contentType: 'image/png',
        size: 3,
      });
      expect(intents.create).toHaveBeenCalledWith(expect.objectContaining({ preset: 'cover' }));
    });
  });

  describe('completeUpload', () => {
    it('404s for an unknown or foreign upload id', async () => {
      intents.find.mockResolvedValue(null);
      await expect(service.completeUpload(user, intent.uploadId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(intents.find).toHaveBeenCalledWith(intent.uploadId, 'u1');
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('404s when a parallel completion already claimed the upload', async () => {
      intents.find.mockResolvedValue(intent);
      intents.claim.mockResolvedValue(false);
      await expect(service.completeUpload(user, intent.uploadId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(storage.put).not.toHaveBeenCalled();
      // The winner still needs the tmp object.
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('publishes the processed image with owner and immutable cache, then cleans up', async () => {
      intents.find.mockResolvedValue(intent);
      storage.head.mockResolvedValue(objectInfo(3));
      storage.getBuffer.mockResolvedValue(Buffer.from('raw'));

      const res = await service.completeUpload(user, intent.uploadId);

      expect(storage.getBuffer).toHaveBeenCalledWith('uploads', 'tmp/avatar/x', 3);
      expect(images.process).toHaveBeenCalledWith(Buffer.from('raw'), 'image/png', 'avatar');
      const put = storage.put.mock.calls[0][0];
      expect(put).toMatchObject({
        bucket: 'media',
        contentType: 'image/jpeg',
        cacheControl: IMMUTABLE_CACHE_CONTROL,
        metadata: { owner: 'u1' },
      });
      expect(put.key).toMatch(/^images\/avatar\/[0-9a-f-]{36}\.jpg$/);
      expect(res).toEqual({
        fileName: put.key.split('/').pop(),
        originalName: 'me.png',
        mimeType: 'image/jpeg',
        size: 3,
        folderType: 'avatar',
        url: `https://media.example.com/${put.key}`,
      });
      expect(storage.delete).toHaveBeenCalledWith('uploads', 'tmp/avatar/x');
      expect(intents.claim).toHaveBeenCalledWith(intent);
    });

    it('rejects a missing or resized tmp object and still cleans up', async () => {
      intents.find.mockResolvedValue(intent);
      storage.head.mockResolvedValueOnce(null);
      await expect(service.completeUpload(user, intent.uploadId)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      storage.head.mockResolvedValueOnce(objectInfo(4));
      await expect(service.completeUpload(user, intent.uploadId)).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(storage.put).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledTimes(2);
    });

    it('publishes nothing when the image is rejected', async () => {
      intents.find.mockResolvedValue(intent);
      storage.head.mockResolvedValue(objectInfo(3));
      storage.getBuffer.mockResolvedValue(Buffer.from('raw'));
      images.process.mockRejectedValue(new UnprocessableEntityException('bad'));
      await expect(service.completeUpload(user, intent.uploadId)).rejects.toThrow('bad');
      expect(storage.put).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledWith('uploads', 'tmp/avatar/x');
    });
  });

  describe('storeMultipartImage', () => {
    it('requires a file and runs it through the same pipeline', async () => {
      expect(() =>
        service.storeMultipartImage(undefined as never, UploadFolderType.AVATAR, user),
      ).toThrow(BadRequestException);

      await service.storeMultipartImage(
        { buffer: Buffer.from('raw'), mimetype: 'image/png', originalname: 'a.png' } as never,
        UploadFolderType.COMPANY,
        user,
      );
      expect(images.process).toHaveBeenCalledWith(Buffer.from('raw'), 'image/png', 'logo');
      expect(storage.put).toHaveBeenCalledWith(
        expect.objectContaining({ bucket: 'media', metadata: { owner: 'u1' } }),
      );
    });
  });

  describe('assertOwnedImage', () => {
    it('requires the object to exist and, for non-admins, to be theirs', async () => {
      storage.head.mockResolvedValueOnce(null);
      await expect(
        service.assertOwnedImage(UploadFolderType.COMPANY, 'a.webp', user, 'missing'),
      ).rejects.toThrow('missing');
      storage.head.mockResolvedValueOnce(objectInfo(1, { owner: 'other' }));
      await expect(
        service.assertOwnedImage(UploadFolderType.COMPANY, 'a.webp', user, 'missing'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      storage.head.mockResolvedValueOnce(objectInfo(1, { owner: 'u1' }));
      await expect(
        service.assertOwnedImage(UploadFolderType.COMPANY, 'a.webp', user, 'missing'),
      ).resolves.toBeUndefined();
      storage.head.mockResolvedValueOnce(objectInfo(1));
      await expect(
        service.assertOwnedImage(UploadFolderType.COMPANY, 'a.webp', admin, 'missing'),
      ).resolves.toBeUndefined();
      expect(storage.head).toHaveBeenLastCalledWith('media', 'images/company/a.webp');
    });
  });

  describe('deleteFile', () => {
    it('builds the key itself and rejects traversal attempts', async () => {
      await service.deleteFile('company', 'a.webp');
      expect(storage.delete).toHaveBeenCalledWith('media', 'images/company/a.webp');
      for (const [folder, name] of [
        ['company', '../x'],
        ['company', 'a/b.webp'],
        ['../etc', 'a.webp'],
        ['company', ''],
        ['company', '..'],
      ]) {
        await expect(service.deleteFile(folder, name)).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(storage.delete).toHaveBeenCalledTimes(1);
    });

    it('logs instead of throwing when storage fails (deletion is best effort)', async () => {
      storage.delete.mockRejectedValueOnce(new Error('network'));
      await expect(service.deleteFile('company', 'a.webp')).resolves.toBeUndefined();
    });
  });

  describe('cleanupOrphanedFiles', () => {
    const old = new Date(Date.now() - 48 * 3600_000);

    it('deletes old unreferenced objects only', async () => {
      storage.list.mockReturnValue(
        items([
          { key: 'images/company/keep.webp', size: 1, lastModified: old },
          { key: 'images/company/orphan.webp', size: 1, lastModified: old },
          { key: 'images/company/fresh.webp', size: 1, lastModified: new Date() },
        ]),
      );
      await expect(
        service.cleanupOrphanedFiles('company', new Set(['keep.webp'])),
      ).resolves.toEqual({ scanned: 3, deleted: 1, errors: 0 });
      expect(storage.list).toHaveBeenCalledWith('media', 'images/company/');
      expect(storage.delete).toHaveBeenCalledTimes(1);
      expect(storage.delete).toHaveBeenCalledWith('media', 'images/company/orphan.webp');
    });

    it('aborts when the database reports no references but the bucket holds objects', async () => {
      storage.list.mockReturnValue(
        items([{ key: 'images/company/a.webp', size: 1, lastModified: old }]),
      );
      await expect(service.cleanupOrphanedFiles('company', new Set())).resolves.toEqual({
        scanned: 1,
        deleted: 0,
        errors: 1,
      });
      expect(storage.delete).not.toHaveBeenCalled();
    });
  });

  it('builds public URLs through the storage', () => {
    expect(service.buildFileUrl('banner', 'b.webp')).toBe(
      'https://media.example.com/images/banner/b.webp',
    );
    expect(() => service.buildFileUrl('banner', '')).toThrow(BadRequestException);
  });
});
