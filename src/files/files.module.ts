import { Module } from '@nestjs/common';
import { FilesService } from './files.service';
import { FilesController } from './files.controller';
import { MulterModule } from '@nestjs/platform-express';
import { MulterConfigService } from './multer.config';
import { UploadAuthGuard } from './guards/upload-auth.guard';
import { ImageProcessingService } from './image-processing.service';
import { R2StorageProvider } from './storage/r2-storage.provider';
import { STORAGE_SERVICE } from './storage/storage.interface';
import { UploadIntentService } from './upload-intent.service';

@Module({
  imports: [
    MulterModule.registerAsync({
      useClass: MulterConfigService,
    }),
  ],
  controllers: [FilesController],
  providers: [
    FilesService,
    MulterConfigService,
    UploadAuthGuard,
    ImageProcessingService,
    UploadIntentService,
    { provide: STORAGE_SERVICE, useClass: R2StorageProvider },
  ],
  exports: [FilesService],
})
export class FilesModule {}
