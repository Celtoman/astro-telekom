import { IsInt, IsString, IsUUID, Matches, Max, Min } from 'class-validator';

export class PreviewRobotsDto {
  @IsString()
  @Matches(/^[^\0]*$/u)
  text!: string;
}

export class SaveRobotsDto extends PreviewRobotsDto {
  @IsInt() @Min(0) @Max(2147483646)
  expectedDraftRevision!: number;
}

export class PublishRobotsDto {
  @IsInt() @Min(0) @Max(2147483647)
  expectedDraftRevision!: number;

  @Matches(/^[0-9a-f]{64}$/)
  expectedPublishedDigest!: string;

  @Matches(/^[0-9a-f]{64}$/)
  previewDigest!: string;

  @IsUUID('4')
  operationId!: string;
}
