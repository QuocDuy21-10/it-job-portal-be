import { UploadFolderType } from './constants/upload-policy';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';

describe('FilesController', () => {
  const files = {
    createUploadIntent: jest.fn().mockResolvedValue('intent'),
    completeUpload: jest.fn().mockResolvedValue('done'),
    storeMultipartImage: jest.fn().mockResolvedValue('legacy'),
    deleteFile: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new FilesController(files as unknown as FilesService);
  const user = { _id: 'u1' } as never;

  it('delegates the upload endpoints to FilesService', async () => {
    const dto = { folderType: UploadFolderType.AVATAR, contentType: 'image/png', size: 1 };
    await expect(controller.createUploadIntent(user, dto)).resolves.toBe('intent');
    await expect(controller.completeUpload(user, 'id')).resolves.toBe('done');
    const file = {} as never;
    await expect(controller.uploadFile(user, file, { 'x-folder-type': 'Avatar' })).resolves.toBe(
      'legacy',
    );
    expect(files.storeMultipartImage).toHaveBeenCalledWith(file, 'avatar', user);
  });

  it('deletes by folder and file name', async () => {
    await expect(
      controller.deleteFile({ folderType: 'company', fileName: 'a.webp' }),
    ).resolves.toEqual({ deleted: true });
    expect(files.deleteFile).toHaveBeenCalledWith('company', 'a.webp');
  });
});
