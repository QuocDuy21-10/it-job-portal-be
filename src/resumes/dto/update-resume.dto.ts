import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { EResumeStatus } from '../enums/resume-status.enum';
import { EResumePriority } from '../enums/resume-priority.enum';
import { ParsedDataDto } from './parsed-data.dto';
import { AIAnalysisDto } from './ai-analysis.dto';
import { IsUndefinable } from 'src/utils/decorators/is-undefinable.decorator';

export class UpdateResumeDto {
  @IsNotEmpty({ message: 'Trạng thái không được để trống' })
  @Type(() => String)
  @IsEnum(EResumeStatus, {
    message: `Trạng thái phải là một trong các giá trị: ${Object.values(EResumeStatus).join(', ')}`,
  })
  @ApiProperty({ example: EResumeStatus.PENDING, description: 'Status of resume' })
  @IsString({ message: 'Trạng thái phải là chuỗi' })
  @IsUndefinable()
  status?: string;

  // NEW: CV Parser & AI Analysis fields
  @ValidateNested()
  @Type(() => ParsedDataDto)
  @IsOptional()
  parsedData?: ParsedDataDto;

  @ValidateNested()
  @Type(() => AIAnalysisDto)
  @IsOptional()
  aiAnalysis?: AIAnalysisDto;

  @IsEnum(EResumePriority)
  @IsUndefinable()
  priority?: string;

  @IsString()
  @IsOptional()
  adminNotes?: string;

  @IsString()
  @IsOptional()
  hrNotes?: string;

  @IsBoolean()
  @IsUndefinable()
  isParsed?: boolean;

  @IsBoolean()
  @IsUndefinable()
  isAnalyzed?: boolean;

  @IsString()
  @IsOptional()
  parseError?: string;

  @IsString()
  @IsOptional()
  analysisError?: string;
}
