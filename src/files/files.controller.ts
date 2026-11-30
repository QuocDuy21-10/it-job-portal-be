import {
  Controller,
  Headers,
  Post,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import { FilesService } from './files.service';
import { ResponseMessage } from 'src/utils/decorators/response-message.decorator';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CreateFileDto } from './dto/create-file.dto';
import { DeleteFileDto } from './dto/delete-file.dto';
import { Roles } from 'src/casl/decorators/roles.decorator';
import { ERole } from 'src/casl/enums/role.enum';
import { UploadFolderType, getUploadFolderType } from './constants/upload-policy';
import { UploadAuthGuard } from './guards/upload-auth.guard';
import { Throttle } from '@nestjs/throttler';
import { UPLOAD_THROTTLE } from 'src/config/throttle.constants';
import { User } from 'src/utils/decorators/user.decorator';
import { IUser } from 'src/users/user.interface';
import { CreateUploadIntentDto } from './dto/create-upload-intent.dto';

@ApiTags('File')
@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post('upload-intents')
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(UploadAuthGuard)
  @ApiOperation({
    summary: 'Start an image upload',
    description:
      'Returns a short-lived presigned PUT URL for a private bucket. PUT the bytes there with the ' +
      'returned headers, then call POST /files/upload-intents/{uploadId}/complete. ' +
      `'company' requires HR or SUPER_ADMIN; 'banner' requires SUPER_ADMIN.`,
  })
  @ResponseMessage('Đã tạo phiên tải lên')
  @ApiResponse({ status: 201, description: 'uploadId, uploadUrl, headers, expiresInSeconds.' })
  createUploadIntent(@User() user: IUser, @Body() dto: CreateUploadIntentDto) {
    return this.filesService.createUploadIntent(user, dto);
  }

  @Post('upload-intents/:uploadId/complete')
  @Throttle(UPLOAD_THROTTLE)
  @ApiOperation({ summary: 'Validate, optimize and publish an uploaded image' })
  @ApiParam({ name: 'uploadId', format: 'uuid' })
  @ResponseMessage('Tải tệp lên thành công')
  @ApiResponse({ status: 201, description: 'The published image: fileName and url.' })
  completeUpload(
    @User() user: IUser,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.filesService.completeUpload(user, uploadId);
  }

  @Post('upload')
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(UploadAuthGuard)
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Upload a single file (deprecated: use upload-intents)',
    deprecated: true,
    description:
      `Specify the upload destination via the 'X-Folder-Type' header. ` +
      `Allowed values: ${Object.values(UploadFolderType).join(', ')}. ` +
      `Uploading to 'company' requires HR or SUPER_ADMIN role.`,
  })
  @ResponseMessage('Tải tệp lên thành công')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CreateFileDto })
  @ApiHeader({
    name: 'X-Folder-Type',
    description: `Upload destination folder. Allowed: ${Object.values(UploadFolderType).join(', ')}`,
    required: true,
    enum: Object.values(UploadFolderType),
  })
  @ApiResponse({ status: 201, description: 'File uploaded successfully.' })
  uploadFile(
    @User() user: IUser,
    @UploadedFile() file: Express.Multer.File,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ) {
    // UploadAuthGuard has already rejected any value outside UploadFolderType.
    const folderType = getUploadFolderType(headers) as UploadFolderType;
    return this.filesService.storeMultipartImage(file, folderType, user);
  }

  @Delete('remove')
  // HR is excluded: this deletes by name without an owner check (files migrated from disk have none).
  // Logos an HR uploads and then abandons are removed by the orphaned-logo cleanup cron.
  @Roles(ERole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Delete a previously uploaded file',
    description: 'Requires SUPER_ADMIN role.',
  })
  @ResponseMessage('Xoá tệp thành công')
  @ApiResponse({ status: 200, description: 'File deleted successfully.' })
  async deleteFile(@Body() deleteFileDto: DeleteFileDto) {
    await this.filesService.deleteFile(deleteFileDto.folderType, deleteFileDto.fileName);
    return { deleted: true };
  }
}
