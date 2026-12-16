import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Lead, Prisma } from '../generated';
import { finishGroup } from './lead-group.service';
import { validAppealId } from './tarifnik-appeal-result';
import type { LeadReviewDto } from './lead-review.dto';

export function canRetry(last: Date | null, now: Date) {
  return !last || +now - +last >= 30 * 60000;
}

export function manualReceipt(body: LeadReviewDto, now: Date) {
  const partnerAcceptedAt = body.acceptedAt ? new Date(body.acceptedAt) : null;
  if (
    (body.externalId !== undefined && !validAppealId(body.externalId)) ||
    (partnerAcceptedAt && (!Number.isFinite(+partnerAcceptedAt) || partnerAcceptedAt > now))
  ) {
    throw new BadRequestException('Проверьте ID и время приёма в Тарифнике');
  }
  return {
    externalLeadId: body.externalId?.toLowerCase() ?? null,
    externalStatus: 'operator_verified',
    partnerAcceptedAt,
    deliveryConfirmedAt: now,
  };
}

// The legacy trigger clears reviewResolution when a transfer becomes uncertain.
// Recover only an approval for this exact revision, never an exception from an older check.
export function authorizeReplay(approval: { outcome: string; createdAt: Date } | null) {
  if (!approval || !['approve', 'approve_exception'].includes(approval.outcome)) return {};
  return { reviewResolution: approval.outcome, reviewResolvedAt: approval.createdAt };
}

export async function reconcileLead(tx: Prisma.TransactionClient, lead: Lead, body: LeadReviewDto, now: Date) {
  if (body.command === 'close_unknown') {
    await finishGroup(tx, lead.id, 'unconfirmed', now);
  } else if (body.command === 'confirm_delivery') {
    const receipt = manualReceipt(body, now);
    if (receipt.partnerAcceptedAt && receipt.partnerAcceptedAt < lead.createdAt)
      throw new BadRequestException('Приём раньше заявки');
    // Accept a supplied reference from an older client only after the existing conflict checks.
    if (receipt.externalLeadId) {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'appeal:' + receipt.externalLeadId},0))`;
      const matches = await tx.lead.findMany({
        where: { externalLeadId: { equals: receipt.externalLeadId, mode: 'insensitive' }, id: { not: lead.id } },
        select: { phone: true },
      });
      if (matches.some((m) => m.phone !== lead.phone))
        throw new ConflictException('Этот ID относится к другому телефону');
      if (matches.length && !body.acknowledgeDuplicate)
        throw new BadRequestException('Этот ID уже есть у заявки с тем же номером. Подтвердите совпадение.');
    }
    await finishGroup(tx, lead.id, 'delivered', now, receipt);
  } else {
    if (!body.acknowledgeDuplicate) throw new BadRequestException('Подтвердите риск повторной передачи');
    if (!canRetry(lead.manualAttemptAt, now)) throw new ConflictException('Ручной повтор возможен через 30 минут');
    const last = await tx.leadDeliveryAttempt.findFirstOrThrow({
      where: { leadId: lead.id, channel: 'API' },
      orderBy: { attemptNumber: 'desc' },
    });
    if (last.status === 'SUCCEEDED') throw new ConflictException('Приём уже подтверждён');
    const approval = await tx.leadDecisionEvent.findFirst({
      where: {
        leadId: lead.id,
        type: 'OWNER_DECISION',
        outcome: { in: ['approve', 'approve_exception'] },
        evidence: { path: ['revision'], equals: lead.checkRevision ?? -1 },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    await tx.lead.update({
      where: { id: lead.id },
      data: {
        ...authorizeReplay(approval),
        deliveryDueAt: now,
        deliveryNextAttempt: last.attemptNumber + 1,
        deliveryNextRetryNumber: 1,
        deliveryRetryBasis: 'V2_MANUAL',
        manualAttemptAt: now,
        groupOutcome: 'ready',
        processingStatus: 'PENDING',
        allowedCommands: [],
      },
    });
  }
}
