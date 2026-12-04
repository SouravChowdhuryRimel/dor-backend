import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from 'src/core/database/database.service';
import { Role } from '../../../common/constants/role.enum';
import { ApproveCompanyDto } from '../dto/approve-company.dto';
import { CreateCompanyDto } from '../dto/create-company.dto';
import { UpdateCompanyDto } from '../dto/update-company.dto';
import { GetCompaniesQueryDto } from '../dto/get-companies-query.dto';
import * as argon2 from 'argon2';
import { CompanyStatus, Prisma } from '@prisma/client';
import {
  createPaginatedResponse,
  PaginationQueryDto,
} from '../../../shared/pagination/pagination.util';
import { ActivityLogService } from '../../activity-log/activity-log.service';

import { NotificationService } from '../../notification/notification.service';
import { NotificationGateway } from '../../notification/notification.gateway';

const companyDetailsSelect = {
  companyId: true,
  phoneNumber: true,
  companyName: true,
  ownerName: true,
  email: true,
  latitude: true,
  longitude: true,
  district: true,
  upozela: true,
  address: true,
  status: true,
  isVerified: true,
  incomeTax: true,
  companyDocument: true,
  companyImage: true,
  keywords: true,
  companyType: true,
  priority: true,
  categoryId: true,
  createdAt: true,
  updatedAt: true,
  category: {
    select: {
      categoryId: true,
      categoryName: true,
    },
  },
} satisfies Prisma.CompanySelect;

@Injectable()
export class CompanyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLogService: ActivityLogService,
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async register(createCompanyDto: CreateCompanyDto) {
    const category = await this.prisma.category.findUnique({
      where: { categoryId: createCompanyDto.categoryId },
    });
    if (!category) {
      throw new NotFoundException(
        `Category with ID "${createCompanyDto.categoryId}" not found. Create a category first.`,
      );
    }

    if (createCompanyDto.keywords && createCompanyDto.keywords.length > 0) {
      createCompanyDto.keywords = await this.validateKeywordsAgainstMasterList(
        createCompanyDto.keywords,
      );
    }

    const hashedPassword = await argon2.hash(createCompanyDto.password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
    });

    const company = await this.prisma.company.create({
      data: {
        ...createCompanyDto,
        password: hashedPassword,
        status: CompanyStatus.PENDING,
      },
      select: {
        companyId: true,
        email: true,
        phoneNumber: true,
        companyName: true,
        ownerName: true,
        latitude: true,
        longitude: true,
        status: true,
        isVerified: true,
        incomeTax: true,
        companyDocument: true,
        companyImage: true,
        keywords: true,
        categoryId: true,
        createdAt: true,
      },
    });

    await this.activityLogService.log({
      actorType: 'COMPANY',
      actorId: company.companyId,
      action: 'REGISTER_COMPANY',
      description: `Registered new company: ${company.companyName}`,
    });

    // Notify all Admins in Bangla
    const adminUsers = await this.prisma.user.findMany({
      where: {
        roles: {
          hasSome: ['ADMIN', 'SUPER_ADMIN'],
        },
      },
      select: { id: true },
    });

    const notifTitle = 'নতুন কোম্পানি নিবন্ধন';
    const notifMessage = `নতুন কোম্পানি "${company.companyName}" নিবন্ধনের জন্য আবেদন করেছে। (ফোন: ${company.phoneNumber})`;

    for (const admin of adminUsers) {
      await this.notificationService.sendNotification({
        title: notifTitle,
        message: notifMessage,
        userId: admin.id,
        data: {
          type: 'NEW_COMPANY_REGISTERED',
          companyId: company.companyId,
        },
      });
    }

    this.notificationGateway.sendNotificationToAdmin({
      title: notifTitle,
      message: notifMessage,
      companyId: company.companyId,
      createdAt: new Date(),
    });

    return company;
  }

  async findPending(query?: PaginationQueryDto, reqUser?: any) {
    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query?.limit) || 10));
    const skip = (page - 1) * limit;
    const where: any = { status: CompanyStatus.PENDING };

    if (reqUser && reqUser.roles) {
      if (
        reqUser.roles.includes(Role.ADMIN) &&
        !reqUser.roles.includes(Role.SUPER_ADMIN)
      ) {
        const adminCategories = await this.prisma.adminCategory.findMany({
          where: { userId: reqUser.sub },
          select: { categoryId: true },
        });
        const categoryIds = adminCategories.map((ac) => ac.categoryId);
        where.categoryId = { in: categoryIds };
      }
    }

    if ((query as any)?.categoryId) {
      if (where.categoryId?.in) {
        where.categoryId = {
          in: where.categoryId.in.filter(
            (id: string) => id === (query as any).categoryId,
          ),
        };
      } else {
        where.categoryId = (query as any).categoryId;
      }
    }

    const [total, data] = await Promise.all([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({
        where,
        skip,
        take: limit,
        select: companyDetailsSelect,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return createPaginatedResponse(data, total, page, limit);
  }

  async findVerified(query?: GetCompaniesQueryDto, reqUser?: any) {
    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query?.limit) || 10));
    const skip = (page - 1) * limit;
    const where: any = { isVerified: true };

    if (reqUser && reqUser.roles) {
      if (
        reqUser.roles.includes(Role.ADMIN) &&
        !reqUser.roles.includes(Role.SUPER_ADMIN)
      ) {
        const adminCategories = await this.prisma.adminCategory.findMany({
          where: { userId: reqUser.sub },
          select: { categoryId: true },
        });
        const categoryIds = adminCategories.map((ac) => ac.categoryId);
        where.categoryId = { in: categoryIds };
      }
    }

    if (query?.categoryId) {
      if (
        where.categoryId &&
        typeof where.categoryId === 'object' &&
        'in' in where.categoryId
      ) {
        if (where.categoryId.in.includes(query.categoryId)) {
          where.categoryId = query.categoryId;
        } else {
          where.categoryId = { in: [] };
        }
      } else {
        where.categoryId = query.categoryId;
      }
    }

    if (query?.companyType) where.companyType = query.companyType;
    if (query?.priority) where.priority = query.priority;

    const [total, data] = await Promise.all([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({
        where,
        skip,
        take: limit,
        select: companyDetailsSelect,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return createPaginatedResponse(data, total, page, limit);
  }

  async approve(companyId: string, adminId: string, reqUser?: any, approval?: ApproveCompanyDto) {
    const company = await this.prisma.company.findUnique({
      where: { companyId },
    });
    if (!company) throw new NotFoundException('Company not found');

    if (
      reqUser?.roles?.includes(Role.ADMIN) &&
      !reqUser?.roles?.includes(Role.SUPER_ADMIN)
    ) {
      const hasCategory = await this.prisma.adminCategory.findUnique({
        where: {
          userId_categoryId: {
            userId: adminId,
            categoryId: company.categoryId,
          },
        },
      });
      if (!hasCategory) {
        throw new ForbiddenException(
          'You do not have permission to approve companies in this category',
        );
      }
    }

    const updatedCompany = await this.prisma.company.update({
      where: { companyId },
      data: {
        status: CompanyStatus.APPROVED,
        adminId: adminId,
        isVerified: true,
        companyType: approval?.companyType,
        priority: approval?.priority,
      },
      select: {
        companyId: true,
        email: true,
        status: true,
        adminId: true,
        isVerified: true,
        companyType: true,
        priority: true,
      },
    });

    await this.activityLogService.log({
      actorType: reqUser?.roles?.[0] || 'ADMIN',
      actorId: adminId,
      action: 'APPROVE_COMPANY',
      description: `Approved company registration: ${company.companyName}`,
      companyId,
    });

    await this.notificationService.sendNotification({
      title: 'কোম্পানি অ্যাকাউন্ট অনুমোদিত',
      message: `অভিনন্দন! আপনার প্রতিষ্ঠান "${company.companyName}" সফলভাবে অনুমোদিত হয়েছে।`,
      companyId,
      data: {
        type: 'COMPANY_APPROVED',
        companyId,
      },
    });

    return updatedCompany;
  }

  async findAll(query?: GetCompaniesQueryDto, reqUser?: any) {
    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query?.limit) || 10));
    const skip = (page - 1) * limit;
    const where: any = {};

    if (reqUser && reqUser.roles) {
      if (
        reqUser.roles.includes(Role.ADMIN) &&
        !reqUser.roles.includes(Role.SUPER_ADMIN)
      ) {
        const adminCategories = await this.prisma.adminCategory.findMany({
          where: { userId: reqUser.sub },
          select: { categoryId: true },
        });
        const categoryIds = adminCategories.map((ac) => ac.categoryId);
        where.categoryId = { in: categoryIds };
      }
    }

    if (query?.categoryId) {
      if (
        where.categoryId &&
        typeof where.categoryId === 'object' &&
        'in' in where.categoryId
      ) {
        if (where.categoryId.in.includes(query.categoryId)) {
          where.categoryId = query.categoryId;
        } else {
          where.categoryId = { in: [] };
        }
      } else {
        where.categoryId = query.categoryId;
      }
    }

    if (query?.companyType) where.companyType = query.companyType;
    if (query?.priority) where.priority = query.priority;

    const [total, data] = await Promise.all([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({
        where,
        skip,
        take: limit,
        select: companyDetailsSelect,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return createPaginatedResponse(data, total, page, limit);
  }

  async findPublicProfile(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { companyId, isVerified: true, status: CompanyStatus.APPROVED },
      select: {
        companyId: true,
        companyName: true,
        ownerName: true,
        district: true,
        upozela: true,
        address: true,
        companyImage: true,
        companyType: true,
        priority: true,
        keywords: true,
        categoryId: true,
        category: companyDetailsSelect.category,
      },
    });
    if (!company) throw new NotFoundException('Company not found');
    return company;
  }

  async findOne(id: string) {
    const company = await this.prisma.company.findUnique({
      where: { companyId: id },
      select: companyDetailsSelect,
    });
    if (!company) throw new NotFoundException('Company not found');
    return company;
  }

  async update(id: string, updateCompanyDto: UpdateCompanyDto, reqUser?: any) {
    const company = await this.prisma.company.findUnique({
      where: { companyId: id },
    });
    if (!company) throw new NotFoundException('Company not found');

    if (updateCompanyDto.keywords !== undefined) {
      await this.assertCanEditKeywords(company, reqUser);
    }

    if (updateCompanyDto.keywords && updateCompanyDto.keywords.length > 0) {
      updateCompanyDto.keywords = await this.validateKeywordsAgainstMasterList(
        updateCompanyDto.keywords,
      );
    }

    const updatedCompany = await this.prisma.company.update({
      where: { companyId: id },
      data: updateCompanyDto,
      select: companyDetailsSelect,
    });

    await this.logCompanyUpdate(updatedCompany, reqUser);

    if (updateCompanyDto.status && updateCompanyDto.status !== company.status) {
      if (
        updateCompanyDto.status === CompanyStatus.REJECTED ||
        updateCompanyDto.status === CompanyStatus.BLOCKED
      ) {
        await this.notificationService.sendNotification({
          title: 'কোম্পানি অ্যাকাউন্ট স্ট্যাটাস পরিবর্তন',
          message: `আপনার কোম্পানি অ্যাকাউন্টের স্ট্যাটাস পরিবর্তন করে "${updateCompanyDto.status}" করা হয়েছে।`,
          companyId: id,
          data: {
            type: 'COMPANY_STATUS_UPDATED',
            status: updateCompanyDto.status,
            companyId: id,
          },
        });
      }
    }

    return updatedCompany;
  }

  async remove(id: string, reqUser?: any) {
    const company = await this.prisma.company.findUnique({
      where: { companyId: id },
    });
    if (!company) throw new NotFoundException('Company not found');

    const deletedCompany = await this.prisma.company.delete({
      where: { companyId: id },
      select: companyDetailsSelect,
    });

    await this.activityLogService.log({
      actorType: reqUser?.roles?.[0] || 'COMPANY',
      actorId: reqUser?.sub || id,
      action: 'DELETE_COMPANY',
      description: `Deleted company: ${deletedCompany.companyName}`,
      companyId: id,
    });

    return deletedCompany;
  }

  async findByEmail(email: string) {
    return this.prisma.company.findUnique({
      where: { email },
    });
  }

  async updatePassword(companyId: string, password: string): Promise<void> {
    const hashedPassword = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
    });

    await this.prisma.company.update({
      where: { companyId },
      data: { password: hashedPassword },
    });
  }

  async getCompanyDrivers(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { companyId },
    });
    if (!company) throw new NotFoundException('Company not found');

    const companyDrivers = await this.prisma.companyDriver.findMany({
      where: { companyId },
      include: {
        driver: {
          include: {
            partyDrivers: {
              include: {
                party: {
                  select: {
                    partyId: true,
                    partyName: true,
                    businessName: true,
                    phoneNumber: true,
                    email: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    return companyDrivers.map((cd) => {
      const driver = cd.driver;
      const parties = driver.partyDrivers.map((pd) => pd.party);
      const { companyDrivers, partyDrivers, password, ...driverInfo } =
        driver as any;
      return {
        ...driverInfo,
        parties,
      };
    });
  }

  async findByPhone(phoneNumber: string) {
    return this.prisma.company.findFirst({
      where: { phoneNumber },
    });
  }

  async updateKeywords(companyId: string, keywords: string[], reqUser?: any) {
    return this.update(companyId, { keywords }, reqUser);
  }

  async addKeywords(companyId: string, newKeywords: string[], reqUser?: any) {
    const validated = await this.validateKeywordsAgainstMasterList(newKeywords);
    return this.mutateKeywords(companyId, reqUser, (keywords) => [
      ...new Set([...keywords, ...validated]),
    ]);
  }

  async removeKeywords(
    companyId: string,
    keywordsToRemove: string[],
    reqUser?: any,
  ) {
    const removal = new Set(
      keywordsToRemove.map((keyword) => keyword.trim().toLowerCase()),
    );
    return this.mutateKeywords(companyId, reqUser, (keywords) =>
      keywords.filter((keyword) => !removal.has(keyword.trim().toLowerCase())),
    );
  }

  private async mutateKeywords(
    companyId: string,
    reqUser: any,
    mutate: (keywords: string[]) => string[],
  ) {
    const updatedCompany = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "company_id" FROM "companies" WHERE "company_id" = ${companyId} FOR UPDATE`;
      const company = await tx.company.findUnique({
        where: { companyId },
        select: { companyId: true, categoryId: true, keywords: true },
      });
      if (!company) throw new NotFoundException('Company not found');
      await this.assertCanEditKeywords(company, reqUser, tx);
      return tx.company.update({
        where: { companyId },
        data: { keywords: mutate(company.keywords) },
        select: companyDetailsSelect,
      });
    });

    await this.logCompanyUpdate(updatedCompany, reqUser);
    return updatedCompany;
  }

  private async assertCanEditKeywords(
    company: { companyId: string; categoryId: string },
    reqUser?: any,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const roles = reqUser?.roles ?? [];
    if (!reqUser || roles.includes(Role.SUPER_ADMIN)) return;
    if (roles.includes(Role.VENDOR) && reqUser.sub === company.companyId) return;
    if (roles.includes(Role.ADMIN)) {
      const assignment = await db.adminCategory.findUnique({
        where: {
          userId_categoryId: {
            userId: reqUser.sub,
            categoryId: company.categoryId,
          },
        },
      });
      if (assignment) return;
    }
    throw new ForbiddenException("You cannot edit this company's keywords.");
  }

  private async logCompanyUpdate(
    company: { companyId: string; companyName: string },
    reqUser?: any,
  ) {
    await this.activityLogService.log({
      actorType: reqUser?.roles?.[0] || 'COMPANY',
      actorId: reqUser?.sub || company.companyId,
      action: 'UPDATE_COMPANY',
      description: `Updated company: ${company.companyName}`,
      companyId: company.companyId,
    });
  }

  private async validateKeywordsAgainstMasterList(
    keywords: string[],
  ): Promise<string[]> {
    const cleaned = Array.from(
      new Set(keywords.map((k) => k.trim()).filter((k) => k.length > 0)),
    );
    if (cleaned.length === 0) return [];

    const existing = await this.prisma.keyword.findMany({
      where: { name: { in: cleaned } },
      select: { name: true },
    });
    const validNames = new Set(
      existing.map((e) => e.name.trim().toLowerCase()),
    );
    const invalid = cleaned.filter((k) => !validNames.has(k.toLowerCase()));

    if (invalid.length > 0) {
      throw new BadRequestException(
        `Invalid keyword(s): "${invalid.join(', ')}". You can only select keywords from the official admin keyword list.`,
      );
    }

    const nameMap = new Map(
      existing.map((e) => [e.name.toLowerCase(), e.name]),
    );
    return cleaned.map((k) => nameMap.get(k.toLowerCase()) || k);
  }
}
