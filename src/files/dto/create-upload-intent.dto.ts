import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { COMPANY_IMAGE_PURPOSES, CompanyImagePurpose } from '../constants/image-presets';
import { UPLOAD_POLICIES, UploadFolderType } from '../constants/upload-policy';

// Outer bounds only; FilesService applies the policy of the chosen folder.
const ALL_IMAGE_MIME_TYPES = [
  ...new Set(Object.values(UPLOAD_POLICIES).flatMap(policy => policy.allowedMimeTypes)),
];
const MAX_POLICY_BYTES = Math.max(
  ...Object.values(UPLOAD_POLICIES).map(policy => policy.maxSizeBytes),
);

export class CreateUploadIntentDto {
  @IsEnum(UploadFolderType, { message: 'Loại thư mục không hợp lệ' })
  @ApiProperty({ enum: UploadFolderType })
  folderType: UploadFolderType;

  @IsOptional()
  @IsIn(COMPANY_IMAGE_PURPOSES, { message: 'Mục đích ảnh chỉ nhận logo hoặc cover' })
  @ApiPropertyOptional({
    enum: COMPANY_IMAGE_PURPOSES,
    description: 'Only for folderType=company; picks the size preset (default logo)',
  })
  purpose?: CompanyImagePurpose;

  @IsIn(ALL_IMAGE_MIME_TYPES, { message: 'Định dạng ảnh không được hỗ trợ' })
  @ApiProperty({ example: 'image/png' })
  contentType: string;

  @IsInt({ message: 'Kích thước tệp phải là số nguyên' })
  @Min(1, { message: 'Tệp tải lên đang rỗng' })
  @Max(MAX_POLICY_BYTES, { message: 'Tệp vượt quá dung lượng cho phép' })
  @ApiProperty({ example: 204800, description: 'Exact byte size the browser will PUT' })
  size: number;

  @IsOptional()
  @IsString({ message: 'Tên tệp phải là chuỗi' })
  @MaxLength(255, { message: 'Tên tệp quá dài' })
  @ApiPropertyOptional({ description: 'Returned in the response only; never used as a key' })
  originalName?: string;
}
