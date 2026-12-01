import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { MulterModuleOptions, MulterOptionsFactory } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  ALLOWED_FOLDER_TYPES,
  UPLOAD_POLICIES,
  UploadFolderType,
  getUploadFolderType,
} from './constants/upload-policy';

@Injectable()
export class MulterConfigService implements MulterOptionsFactory {
  createMulterOptions(): MulterModuleOptions {
    return {
      // Kept in memory: the bytes go through the image pipeline and are never written to disk.
      storage: memoryStorage(),

      fileFilter: (req, file, cb) => {
        const rawFolder = getUploadFolderType(req?.headers);
        const policy = rawFolder ? UPLOAD_POLICIES[rawFolder as UploadFolderType] : undefined;

        if (!policy) {
          return cb(
            new HttpException(
              `X-Folder-Type không hợp lệ. Giá trị cho phép: ${ALLOWED_FOLDER_TYPES.join(', ')}`,
              HttpStatus.BAD_REQUEST,
            ),
            false,
          );
        }

        const fileExtension = (file.originalname.split('.').pop() ?? '').toLowerCase();
        const isMimeAllowed = (policy.allowedMimeTypes as string[]).includes(file.mimetype);
        const isExtAllowed = (policy.allowedExtensions as string[]).includes(fileExtension);

        if (!isMimeAllowed || !isExtAllowed) {
          return cb(
            new HttpException(
              `Loại tệp không hợp lệ cho '${rawFolder}'. Định dạng cho phép: ${policy.allowedExtensions.join(', ')}`,
              HttpStatus.UNPROCESSABLE_ENTITY,
            ),
            false,
          );
        }

        cb(null, true);
      },

      limits: {
        fileSize: 5 * 1024 * 1024, // 5 MB
      },
    };
  }
}
