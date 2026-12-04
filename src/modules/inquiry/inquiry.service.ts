import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/core/database/database.service';
import { CreateInquiryDto } from './dto/create-inquiry.dto';
import { UpdateInquiryDto } from './dto/update-inquiry.dto';
import { GetInquiriesQueryDto } from './dto/get-inquiries-query.dto';
import { CreateInquiryResponseDto } from './dto/create-inquiry-response.dto';
import { createPaginatedResponse } from '../../shared/pagination/pagination.util';
import { NotificationService } from '../notification/notification.service';
import { NotificationGateway } from '../notification/notification.gateway';
import { InquiryStatus, CompanyStatus, OrderStatus, Prisma } from '@prisma/client';
import { checkInquiryCooldown, inquiryCooldownError } from './inquiry-cooldown';

const INQUIRY_LIMIT = 5;
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class InquiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  async create(partyId: string, createInquiryDto: CreateInquiryDto) {
    const party = await this.prisma.party.findUnique({
      where: { partyId },
    });
    if (!party) {
      throw new NotFoundException(`Party with ID "${partyId}" not found`);
    }

    // Auto-retrieve categoryId from Party profile if omitted
    const categoryId = createInquiryDto.categoryId || party.categoryId;

    if (!categoryId) {
      throw new BadRequestException(
        'Category ID must be provided or configured in the Party profile.',
      );
    }

    const category = await this.prisma.category.findUnique({
      where: { categoryId },
    });
    if (!category) {
      throw new NotFoundException(`Category with ID "${categoryId}" not found`);
    }

    const deadlineDate = createInquiryDto.deadline
      ? new Date(createInquiryDto.deadline)
      : null;

    const inquiryKeywords =
      createInquiryDto.keywords && createInquiryDto.keywords.length > 0
        ? await this.validateKeywordsAgainstMasterList(
            createInquiryDto.keywords,
          )
        : [];

    const result = await this.prisma.$transaction(async (tx) => {
      // Serialize inquiry submissions for the same party.
      await tx.$queryRaw`SELECT "party_id" FROM "parties" WHERE "party_id" = ${partyId} FOR UPDATE`;
      const currentParty = await tx.party.findUniqueOrThrow({
        where: { partyId },
        select: {
          isVerified: true,
          inquiryBlockedUntil: true,
          inquiryCount: true,
          inquiryCountSince: true,
        },
      });
      checkInquiryCooldown(currentParty);

      let blockedUntil: Date | undefined;
      if (!currentParty.isVerified) {
        const lastPurchase = await tx.order.findFirst({
          where: {
            partyId,
            status: OrderStatus.DELIVERED,
            deliveredAt: { not: null },
          },
          orderBy: { deliveredAt: 'desc' },
          select: { deliveredAt: true },
        });
        const cutoff = Math.max(
          currentParty.inquiryBlockedUntil?.getTime() ?? 0,
          lastPurchase?.deliveredAt?.getTime() ?? 0,
        );
        const inquiryCount =
          cutoff > (currentParty.inquiryCountSince?.getTime() ?? 0)
            ? 0
            : currentParty.inquiryCount;
        blockedUntil =
          inquiryCount >= INQUIRY_LIMIT - 1
            ? new Date(Date.now() + COOLDOWN_MS)
            : undefined;
        await tx.party.update({
          where: { partyId },
          data: {
            inquiryCount: Math.min(inquiryCount + 1, INQUIRY_LIMIT),
            inquiryCountSince: cutoff ? new Date(cutoff) : null,
            inquiryBlockedUntil: blockedUntil,
          },
        });
        if (inquiryCount >= INQUIRY_LIMIT && blockedUntil) {
          return { blockedUntil };
        }
      }

      const inquiry = await tx.inquiry.create({
        data: {
          title: createInquiryDto.title,
          productName: createInquiryDto.productName || null,
          description: createInquiryDto.description,
          quantity: createInquiryDto.quantity || null,
          deadline: deadlineDate,
          imageUrls: createInquiryDto.imageUrls || [],
          keywords: inquiryKeywords,
          partyId,
          categoryId,
          status: InquiryStatus.OPEN,
        },
        include: {
          category: {
            select: {
              categoryId: true,
              categoryName: true,
            },
          },
          party: {
            select: {
              partyId: true,
              partyName: true,
              businessName: true,
              phoneNumber: true,
              email: true,
              district: true,
              upozela: true,
              address: true,
            },
          },
        },
      });
      return { inquiry, blockedUntil };
    });

    if (result.blockedUntil) {
      this.notificationGateway.server
        ?.in(`user_${partyId}`)
        .disconnectSockets(true);
    }
    if (!result.inquiry) throw inquiryCooldownError(result.blockedUntil);
    const inquiry = result.inquiry;

    // 2. Find matching companies: ONLY companies that use these keywords
    let targetCompanies: { companyId: string; companyName: string }[] = [];
    if (inquiryKeywords.length > 0) {
      targetCompanies = await this.prisma.company.findMany({
        where: {
          keywords: { hasSome: inquiryKeywords },
          status: { not: CompanyStatus.BLOCKED },
        },
        select: { companyId: true, companyName: true },
      });
    } else {
      // Fallback: If no keywords were specified, notify companies in the category
      targetCompanies = await this.prisma.company.findMany({
        where: {
          categoryId,
          status: { not: CompanyStatus.BLOCKED },
        },
        select: { companyId: true, companyName: true },
      });
    }

    // 3. Automatically dispatch notifications to matching companies
    for (const company of targetCompanies) {
      await this.notificationService.sendNotification({
        title: 'নতুন ইনকোয়ারি জমা হয়েছে',
        message: `আপনার সেবার কীওয়ার্ড অনুযায়ী একটি নতুন ইনকোয়ারি এসেছে: "${inquiry.title}"`,
        companyId: company.companyId,
        inquiryId: inquiry.inquiryId,
        data: {
          type: 'NEW_INQUIRY',
          inquiryId: inquiry.inquiryId,
          categoryId: inquiry.categoryId,
        },
      });
    }

    return inquiry;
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
        `Invalid keyword(s): "${invalid.join(', ')}". Keywords must be selected from the official admin keyword list.`,
      );
    }

    const nameMap = new Map(
      existing.map((e) => [e.name.toLowerCase(), e.name]),
    );
    return cleaned.map((k) => nameMap.get(k.toLowerCase()) || k);
  }

  async respond(
    inquiryId: string,
    companyId: string,
    dto: CreateInquiryResponseDto,
  ) {
    const inquiry = await this.prisma.inquiry.findUnique({
      where: { inquiryId },
    });

    if (!inquiry) {
      throw new NotFoundException(`Inquiry with ID "${inquiryId}" not found`);
    }

    if (inquiry.status === InquiryStatus.CLOSED) {
      throw new BadRequestException(
        'This inquiry is closed. No new responses or comments can be submitted.',
      );
    }

    const company = await this.prisma.company.findUnique({
      where: { companyId },
    });
    if (!company) {
      throw new NotFoundException(`Company with ID "${companyId}" not found`);
    }

    if (dto.productId) {
      const product = await this.prisma.product.findUnique({
        where: { productId: dto.productId },
      });
      if (!product) {
        throw new NotFoundException(
          `Product with ID "${dto.productId}" not found`,
        );
      }
    }

    const response = await this.prisma.inquiryResponse.upsert({
      where: {
        inquiryId_companyId: {
          inquiryId,
          companyId,
        },
      },
      update: {
        comment: dto.comment ?? null,
        offeredPrice: dto.offeredPrice ?? null,
        productId: dto.productId ?? null,
      },
      create: {
        inquiryId,
        companyId,
        comment: dto.comment ?? null,
        offeredPrice: dto.offeredPrice ?? null,
        productId: dto.productId ?? null,
      },
      include: {
        company: {
          select: {
            companyId: true,
            companyName: true,
            companyType: true,
            priority: true,
            ownerName: true,
            phoneNumber: true,
            email: true,
            district: true,
            upozela: true,
            address: true,
            companyImage: true,
          },
        },
        product: {
          select: {
            productId: true,
            productName: true,
            regularPrice: true,
            offerPrice: true,
            productImage: true,
            unit: true,
          },
        },
      },
    });

    // Notify the party owner about the new response
    await this.notificationService.sendNotification({
      title: 'নতুন ইনকোয়ারি রেসপন্স পাওয়া গেছে',
      message: `কোম্পানি "${company.companyName}" আপনার ইনকোয়ারি "${inquiry.title}" এ একটি রেসপন্স পাঠিয়েছে।`,
      partyId: inquiry.partyId,
      inquiryId: inquiry.inquiryId,
      data: {
        type: 'INQUIRY_RESPONSE',
        inquiryId: inquiry.inquiryId,
      },
    });

    return response;
  }

  async closeInquiry(inquiryId: string, partyId: string) {
    const inquiry = await this.prisma.inquiry.findUnique({
      where: { inquiryId },
    });

    if (!inquiry) {
      throw new NotFoundException(`Inquiry with ID "${inquiryId}" not found`);
    }

    if (inquiry.partyId !== partyId) {
      throw new ForbiddenException(`You can only close your own inquiries`);
    }

    const updatedInquiry = await this.prisma.inquiry.update({
      where: { inquiryId },
      data: { status: InquiryStatus.CLOSED },
      include: {
        category: {
          select: {
            categoryId: true,
            categoryName: true,
          },
        },
      },
    });

    try {
      const responses = await this.prisma.inquiryResponse.findMany({
        where: { inquiryId },
        select: { companyId: true },
      });
      const uniqueCompanyIds = [...new Set(responses.map((r) => r.companyId))];

      for (const cId of uniqueCompanyIds) {
        await this.notificationService.sendNotification({
          title: 'ইনকোয়ারি সম্পন্ন হয়েছে',
          message: `ইনকোয়ারিটি ("${inquiry.title}") বায়ার কর্তৃক সম্পন্ন/বন্ধ করা হয়েছে।`,
          companyId: cId,
          inquiryId,
          data: {
            type: 'INQUIRY_CLOSED',
            inquiryId,
          },
        });
      }
    } catch {
      // Ignore notification failures on close inquiry
    }

    return updatedInquiry;
  }

  async findAll(query?: GetInquiriesQueryDto, userId?: string, role?: string) {
    const where: Prisma.InquiryWhereInput = {};
    if (query?.partyId) {
      where.partyId = query.partyId;
    }

    if (role === 'COMPANY' && userId) {
      const company = await this.prisma.company.findUnique({
        where: { companyId: userId },
        select: { categoryId: true, keywords: true },
      });

      if (company) {
        const companyKeywords = company.keywords || [];
        const matchConditions: any[] = [];
        if (companyKeywords.length > 0) {
          matchConditions.push({
            keywords: { hasSome: companyKeywords },
          });
        }
        matchConditions.push({
          AND: [
            { categoryId: company.categoryId },
            { keywords: { isEmpty: true } },
          ],
        });

        if (query?.categoryId) {
          where.AND = [
            { OR: matchConditions },
            { categoryId: query.categoryId },
          ];
        } else {
          where.OR = matchConditions;
        }
      } else if (query?.categoryId) {
        where.categoryId = query.categoryId;
      }
    } else if (query?.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (query?.companyType || query?.priority) {
      if (role === 'PARTY') where.partyId = userId;
      where.responses = {
        some: {
          ...(role === 'COMPANY' ? { companyId: userId } : {}),
          company: {
            companyType: query.companyType,
            priority: query.priority,
          },
        },
      };
    }

    const page = query?.page || 1;
    const limit = query?.limit || 10;
    const skip = (page - 1) * limit;

    const [total, inquiries] = await Promise.all([
      this.prisma.inquiry.count({ where }),
      this.prisma.inquiry.findMany({
        where,
        skip,
        take: limit,
        include: {
          category: {
            select: {
              categoryId: true,
              categoryName: true,
            },
          },
          party: {
            select: {
              partyId: true,
              partyName: true,
              businessName: true,
              phoneNumber: true,
              email: true,
              district: true,
              upozela: true,
              address: true,
            },
          },
          responses: {
            orderBy: [
              { company: { priority: { sort: 'asc', nulls: 'last' } } },
              { createdAt: 'asc' },
              { responseId: 'asc' },
            ],
            include: {
              company: {
                select: {
                  companyId: true,
                  companyName: true,
                  companyType: true,
                  priority: true,
                  ownerName: true,
                  phoneNumber: true,
                  email: true,
                  district: true,
                  upozela: true,
                  address: true,
                  companyImage: true,
                },
              },
              product: {
                select: {
                  productId: true,
                  productName: true,
                  regularPrice: true,
                  offerPrice: true,
                  productImage: true,
                  unit: true,
                },
              },
            },
          },
          _count: {
            select: { responses: true },
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      }),
    ]);

    const formattedData = inquiries.map((item) => {
      const responseCount = item._count.responses;
      let filteredResponses = item.responses;

      if (role === 'COMPANY') {
        // Companies only see their own response
        filteredResponses = item.responses.filter(
          (r) => r.companyId === userId,
        );
      } else if (role === 'PARTY') {
        // Party owner sees all responses if partyId matches, otherwise empty
        if (item.partyId !== userId) {
          filteredResponses = [];
        }
      }

      const hasResponded = filteredResponses.some(
        (r) => r.companyId === userId,
      );
      const { _count, responses, ...rest } = item;
      return {
        ...rest,
        responseCount,
        hasResponded,
        responses: filteredResponses,
      };
    });

    return createPaginatedResponse(formattedData, total, page, limit);
  }

  async findOne(id: string, userId?: string, role?: string) {
    const inquiry = await this.prisma.inquiry.findUnique({
      where: { inquiryId: id },
      include: {
        category: {
          select: {
            categoryId: true,
            categoryName: true,
          },
        },
        party: {
          select: {
            partyId: true,
            partyName: true,
            businessName: true,
            phoneNumber: true,
            email: true,
            district: true,
            upozela: true,
            address: true,
          },
        },
        responses: {
          orderBy: [
            { company: { priority: { sort: 'asc', nulls: 'last' } } },
            { createdAt: 'asc' },
            { responseId: 'asc' },
          ],
          include: {
            company: {
              select: {
                companyId: true,
                companyName: true,
                companyType: true,
                priority: true,
                ownerName: true,
                phoneNumber: true,
                email: true,
                district: true,
                upozela: true,
                address: true,
                companyImage: true,
              },
            },
            product: {
              select: {
                productId: true,
                productName: true,
                regularPrice: true,
                offerPrice: true,
                productImage: true,
                unit: true,
              },
            },
          },
        },
        _count: {
          select: { responses: true },
        },
      },
    });

    if (!inquiry) {
      throw new NotFoundException(`Inquiry with ID "${id}" not found`);
    }

    const responseCount = inquiry._count.responses;
    let filteredResponses = inquiry.responses;

    if (role === 'COMPANY') {
      // Companies only see their own response
      filteredResponses = inquiry.responses.filter(
        (r) => r.companyId === userId,
      );
    } else if (role === 'PARTY') {
      // Party owner sees all responses if partyId matches, otherwise empty
      if (inquiry.partyId !== userId) {
        filteredResponses = [];
      }
    }

    const hasResponded = filteredResponses.some((r) => r.companyId === userId);
    const { _count, responses, ...rest } = inquiry;
    return {
      ...rest,
      responseCount,
      hasResponded,
      responses: filteredResponses,
    };
  }

  async update(
    id: string,
    partyId: string,
    updateInquiryDto: UpdateInquiryDto,
  ) {
    const inquiry = await this.prisma.inquiry.findUnique({
      where: { inquiryId: id },
    });

    if (!inquiry) {
      throw new NotFoundException(`Inquiry not found`);
    }

    if (inquiry.partyId !== partyId) {
      throw new ForbiddenException(`You can only update your own inquiries`);
    }

    if (updateInquiryDto.categoryId) {
      const category = await this.prisma.category.findUnique({
        where: { categoryId: updateInquiryDto.categoryId },
      });
      if (!category) {
        throw new NotFoundException(`Category not found`);
      }
    }

    const deadlineDate = updateInquiryDto.deadline
      ? new Date(updateInquiryDto.deadline)
      : undefined;

    const dataToUpdate: any = { ...updateInquiryDto };
    if (updateInquiryDto.deadline) {
      dataToUpdate.deadline = deadlineDate;
    }

    if (updateInquiryDto.keywords && updateInquiryDto.keywords.length > 0) {
      dataToUpdate.keywords = await this.validateKeywordsAgainstMasterList(
        updateInquiryDto.keywords,
      );
    }

    return this.prisma.inquiry.update({
      where: { inquiryId: id },
      data: dataToUpdate,
      include: {
        category: {
          select: {
            categoryId: true,
            categoryName: true,
          },
        },
      },
    });
  }

  async remove(id: string, partyId: string) {
    const inquiry = await this.prisma.inquiry.findUnique({
      where: { inquiryId: id },
    });

    if (!inquiry) {
      throw new NotFoundException(`Inquiry not found`);
    }

    if (inquiry.partyId !== partyId) {
      throw new ForbiddenException(`You can only delete your own inquiries`);
    }

    return this.prisma.inquiry.delete({
      where: { inquiryId: id },
    });
  }
}
