import { CompanyPriority, CompanyType } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, ValidateIf } from 'class-validator';

export class ApproveCompanyDto {
  @ApiPropertyOptional({ enum: CompanyType })
  @ValidateIf(
    (body, value) => value !== undefined || body.priority !== undefined,
  )
  @IsEnum(CompanyType)
  companyType?: CompanyType;

  @ApiPropertyOptional({ enum: CompanyPriority })
  @ValidateIf(
    (body, value) => value !== undefined || body.companyType !== undefined,
  )
  @IsEnum(CompanyPriority)
  priority?: CompanyPriority;
}
