import { PartialType } from '@nestjs/swagger';
import { CreateJobDto } from './create-job.dto';

// Omitted fields stay unchanged; null is rejected unless the create DTO marks the field @IsOptional().
export class UpdateJobDto extends PartialType(CreateJobDto, {
  skipNullProperties: false,
}) {}
