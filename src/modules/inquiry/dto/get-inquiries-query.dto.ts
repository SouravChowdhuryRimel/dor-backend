import { CompanyPriority, CompanyType } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsEnum } from 'class-validator';
import { PaginationQueryDto } from '../../../shared/pagination/pagination.util';

export class GetInquiriesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filter by category ID' })
  @IsString()
  @IsOptional()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Filter by party ID' })
  @IsString()
  @IsOptional()
  partyId?: string;

  @ApiPropertyOptional({
    enum: CompanyType,
    description: 'Filter inquiries by responding company type',
  })
  @IsOptional()
  @IsEnum(CompanyType)
  companyType?: CompanyType;

  @ApiPropertyOptional({
    enum: CompanyPriority,
    description: 'Filter inquiries by responding company priority',
  })
  @IsOptional()
  @IsEnum(CompanyPriority)
  priority?: CompanyPriority;
}
