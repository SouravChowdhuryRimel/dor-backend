import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsString, ValidateIf } from 'class-validator';

export class CompanyKeywordsDto {
  @ApiPropertyOptional({
    type: [String],
    description: 'Replace the keyword list',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  keywords?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Append keywords from the official list',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  addKeywords?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Remove keywords from the company profile',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  removeKeywords?: string[];
}
