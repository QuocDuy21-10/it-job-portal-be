import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsEnum } from 'class-validator';
import { EJobSourceDisplayPolicy } from '../enums/job-source-display-policy.enum';
import { IsUndefinable } from 'src/utils/decorators/is-undefinable.decorator';

export class UpdateJobSourceDto {
  @ApiProperty({ required: false, description: 'Whether the source is crawled' })
  @IsUndefinable()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({ required: false, enum: EJobSourceDisplayPolicy })
  @IsUndefinable()
  @IsEnum(EJobSourceDisplayPolicy)
  displayPolicy?: EJobSourceDisplayPolicy;
}
