import { ValidateIf } from 'class-validator';

/** Like @IsOptional(), but only an omitted field skips validation; null is validated and rejected. */
export const IsUndefinable = () => ValidateIf((_, value) => value !== undefined);
