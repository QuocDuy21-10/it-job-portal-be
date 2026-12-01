import { PartialType } from '@nestjs/swagger';
import { CreateSkillDto } from './create-skill.dto';

// Omitted fields stay unchanged; null is rejected unless the create DTO marks the field @IsOptional().
export class UpdateSkillDto extends PartialType(CreateSkillDto, {
  skipNullProperties: false,
}) {}
