import { PartialType } from '@nestjs/swagger';
import { CreateSubscriberDto } from './create-subscriber.dto';

// Omitted fields stay unchanged; null is rejected unless the create DTO marks the field @IsOptional().
export class UpdateSubscriberDto extends PartialType(CreateSubscriberDto, {
  skipNullProperties: false,
}) {}
