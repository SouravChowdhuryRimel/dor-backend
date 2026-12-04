import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from 'src/core/database/database.service';

export function inquiryCooldownError(blockedUntil: Date) {
  return new ForbiddenException({
    statusCode: 403,
    message:
      'This party account is temporarily blocked due to inquiries without a purchase.',
    blockedUntil: blockedUntil.toISOString(),
  });
}

export function checkInquiryCooldown(party: {
  isVerified: boolean;
  inquiryBlockedUntil: Date | null;
}) {
  if (
    !party.isVerified &&
    party.inquiryBlockedUntil &&
    party.inquiryBlockedUntil > new Date()
  ) {
    throw inquiryCooldownError(party.inquiryBlockedUntil);
  }
}

export async function checkPartyInquiryCooldown(
  prisma: PrismaService,
  partyId: string,
) {
  const party = await prisma.party.findUnique({
    where: { partyId },
    select: { isVerified: true, inquiryBlockedUntil: true },
  });
  if (party) checkInquiryCooldown(party);
}
