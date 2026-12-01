import { PartialType } from '@nestjs/swagger';
import { CreateCompanyDto } from './create-company.dto';

// Omitted fields stay unchanged; null is rejected unless the create DTO marks the field @IsOptional().
export class UpdateCompanyDto extends PartialType(CreateCompanyDto, {
  skipNullProperties: false,
}) {}
