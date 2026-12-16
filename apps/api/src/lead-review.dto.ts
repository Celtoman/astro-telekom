import { IsOptional, IsDateString, IsBoolean, Equals, IsIn, IsUUID, Matches } from 'class-validator';

export const commands = [
  'reopen_duplicate',
  'refresh_checks',
  'approve',
  'approve_exception',
  'recheck_house',
  'recheck_phone',
  'recheck_contract',
  'finish',
  'confirm_delivery',
  'retry_delivery',
  'close_unknown',
] as const;
export class LeadReviewDto {
  @IsUUID('4') key!: string;
  @Matches(/^[a-f0-9]{64}$/) version!: string;
  @IsIn(commands) command!: (typeof commands)[number];
  @IsOptional() @IsUUID() externalId?: string;
  @IsOptional() @IsDateString() acceptedAt?: string;
  @IsOptional() @IsBoolean() acknowledgeDuplicate?: boolean;
  @Equals(true) confirmed!: boolean;
}
