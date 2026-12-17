import { leadWindow } from './lead-launch';
import { reviewPolicy } from './lead-review-policy';
import { leadCutoff } from './lead-retention';
import { leadReference } from './lead-reference';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { canRetry, reconcileLead } from './lead-reconciliation.service';
import { createHash } from 'node:crypto';
import type { Lead, Prisma } from '../generated';
import { PrismaService } from './prisma.service';
import { compareVariants, finishGroup, lockedLead, readVariant } from './lead-group.service';
import { commands, type LeadReviewDto } from './lead-review.dto';
import { classifyContract, verifiedCoverage } from './lead-recheck.service';
import type { ContractCheckResult } from './domru-contract.service';
import { LEAD_CONSENT_VERSION } from './lead-consent';

interface Actor {
  id: string;
  channel: 'ADMIN' | 'TELEGRAM';
  generation?: string;
}
export function reviewVersion(lead: Lead, source: Lead | null, latest: number) {
  const part = (row: Lead | null) =>
    row && [
      row.id,
      row.updatedAt,
      row.groupVersion,
      row.groupOutcome,
      row.checkRevision,
      row.deliveryNextAttempt,
      row.externalLeadId,
      row.repeatCount,
      row.allowedCommands,
    ];
  return createHash('sha256')
    .update(JSON.stringify([part(lead), part(source), latest]))
    .digest('hex');
}

async function loadCard(tx: Prisma.TransactionClient, id: string, confirmation?: string) {
  const lead = await lockedLead(tx, id);
  if (lead.createdAt <= leadCutoff(new Date())) throw new ConflictException('Срок действий по заявке истёк');
  const primary = lead.duplicateOfId
    ? await tx.lead.findFirst({
        where: { id: lead.duplicateOfId, siteId: lead.siteId, phone: lead.phone, intakeGroupId: lead.intakeGroupId },
        include: { city: { select: { slug: true } }, addressCheck: { select: { houseKey: true } } },
      })
    : null;
  const last = await tx.lead.findFirst({
    where: { intakeGroupId: lead.intakeGroupId },
    orderBy: { groupVersion: 'desc' },
    select: { groupVersion: true },
  });
  const comparison = primary ? compareVariants(readVariant(lead), readVariant(primary)) : { changed: [], omitted: [] };
  const now = new Date();
  const issued = confirmation ? Number.parseInt(confirmation.slice(0,12),16) : 0;
  const valid = issued > 0 && issued <= +now && +now - issued < 900000;
  const stamp = (valid ? issued : +now).toString(16).padStart(12,'0');
  const policy = await reviewPolicy(tx,lead,now,valid ? Math.max(0, 15 - (+now - issued) / 60000) : 15);
  if (lead.launchWindow !== leadWindow()) policy.commands = [];
  const version = stamp + createHash('sha256')
    .update(JSON.stringify([stamp,reviewVersion(lead,primary,last?.groupVersion ?? 0),policy.later,policy.commands]))
    .digest('hex').slice(0,52);
  const channel =
    lead.groupOutcome === 'ready' ? await tx.leadChannel.findUnique({ where: { siteId: lead.siteId } }) : null;
  const state = channel?.state as { mode?: string; next?: number } | null;
  const deliveryAt =
    lead.deliveryDueAt && state?.mode !== 'config' ? new Date(Math.max(+lead.deliveryDueAt, state?.next ?? 0)) : null;
  const retryAt =
    lead.manualAttemptAt &&
    !canRetry(lead.manualAttemptAt, new Date()) &&
    lead.allowedCommands.includes('retry_delivery')
      ? new Date(+lead.manualAttemptAt + 1800000)
      : null;
  const attempts = await tx.leadDeliveryAttempt.count({ where: { leadId: id, channel: 'API' } });
  const profileCount = lead.profileIssue
    ? await tx.lead.count({
        where: { siteId: lead.siteId, launchWindow:lead.launchWindow, profileIssue: lead.profileIssue, groupOutcome: 'review', groupEndedAt: null },
      })
    : 0;
  return {
    lead,
    policy,
    card: {
      id,
      reference: leadReference(lead.number),
      primaryReference: primary ? leadReference(primary.number) : null,
      primaryTime: primary?.createdAt, primaryExternalId: primary?.externalLeadId,
      primaryAccepted: primary?.partnerAcceptedAt ?? primary?.deliveryConfirmedAt,
      previousAddress: primary?.address,
      version,
      attempts,
      profileCount,
      retryAt,
      channelMode: state?.mode,
      updatedAt: lead.updatedAt,
      ...comparison,
      primaryId: primary?.id ?? null,
      commands: policy.commands,
      laterReference: policy.later.length ? leadReference(policy.later[0].number) : null,
      laterIdentical: policy.identical,
      changes: policy.changes,
      remainingChanges: Math.max(0,policy.changeCount-policy.changes.length),
      manualAttemptAt: lead.manualAttemptAt,
      previousComment: primary?.comment,
      previousInterest: primary?.interestSnapshot,
      previousConfiguration: primary?.configurationSnapshot,
      reasons: lead.routingReasons,
      count: lead.repeatCount,
      lastAt: lead.lastRepeatAt,
      firstAt: lead.createdAt,
      nextAt: lead.groupOutcome === 'pending' ? lead.checkDueAt : lead.groupOutcome === 'ready' ? deliveryAt : null,
      outcome: lead.groupOutcome,
      sourceOutcome: primary?.groupOutcome ?? null,
    },
  };
}

@Injectable()
export class LeadReviewService {
  constructor(private readonly db: PrismaService) {}

  async card(id: string) {
    return this.db
      .$transaction(async (tx) => (await loadCard(tx, id)).card)
      .catch((error) => {
        if (error?.code === 'P2025') throw new NotFoundException('Заявка не найдена');
        throw error;
      });
  }

  async execute(id: string, body: LeadReviewDto, actor: Actor) {
    if (!actor?.id || !['ADMIN', 'TELEGRAM'].includes(actor.channel)) throw new ForbiddenException();
    if (body.confirmed !== true || !body.key || !commands.includes(body.command))
      throw new BadRequestException('Подтвердите действие');
    const digest = createHash('sha256')
      .update(JSON.stringify([body.command, body.version, body.externalId, body.acceptedAt, body.acknowledgeDuplicate]))
      .digest('hex');
    return this.db
      .$transaction(async (tx) => {
        if (actor.channel==='TELEGRAM') {
          if (!actor.generation) throw new ForbiddenException();
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
          const auth=await tx.integrationState.findUnique({where:{key:'telegram:owner'}});
          const access=auth?.data as {generation?:string;mode?:string;owner?:string}|null;
          if(access?.generation!==actor.generation || access.mode!=='verified' || actor.id!=='telegram:'+access.owner)
            throw new ForbiddenException();
        }
        const { lead, card, policy } = await loadCard(tx, id, body.version);
        const prior = await tx.leadDecisionEvent.findUnique({ where: { commandKey: body.key } });
        if (prior) {
          const priorDigest = (prior.evidence as { digest?: string } | null)?.digest;
          if (
            prior.leadId !== id ||
            prior.actorId !== actor.id ||
            prior.decisionSource !== actor.channel ||
            prior.outcome !== body.command ||
            digest !== priorDigest
          )
            throw new ConflictException('Ключ уже использован');
          return { id, eventId: prior.id, command: prior.outcome };
        }
        if (body.version !== card.version || !card.commands.includes(body.command)) {
          throw new ConflictException({ message: 'Заявка изменилась. Проверьте актуальные действия.', card });
        }
        const now = new Date();
        const resolution = { reviewResolvedAt: now, reviewResolution: body.command };
        if (body.command === 'reopen_duplicate' || body.command === 'refresh_checks') {
          const reopening = body.command === 'reopen_duplicate';
          await tx.lead.update({
            where: { id },
            data: {
              groupOutcome:'pending',groupEndedAt:null,activeVariantKey:lead.variantKey,
              routingReasons:[reopening || policy.reopened ? 'reopened' : 'refresh'],
              processingStatus:'DECISION_PENDING',checkDueAt:now,checkRevision:{increment:1},
              phoneCheckAttempt:0,contractAttempt:0,manualCheckStage:null,
              bypassPhoneCache:policy.refresh.includes('phone'),
              recheckHouse:policy.refresh.includes('house'),
              allowedCommands:[],profileIssue:null,reviewResolution:null,reviewResolvedAt:null,
            },
          });
        } else if (
          body.command === 'confirm_delivery' ||
          body.command === 'close_unknown' ||
          body.command === 'retry_delivery'
        ) {
          await reconcileLead(tx, lead, body, now);
        } else if (body.command === 'finish') {
          await finishGroup(tx, id, 'closed', now, resolution);
        } else if (body.command === 'approve' || body.command === 'approve_exception') {
          const contract =
            lead.contractResult && classifyContract(lead.contractResult as unknown as ContractCheckResult);
          const permitted =
            body.command === 'approve'
              ? contract === 'not_found'
              : contract === 'missing_profile' || contract === 'regional_not_found';
          if (
            !permitted ||
            !verifiedCoverage(lead) ||
            !lead.consentAcceptedAt ||
            lead.consentVersion !== LEAD_CONSENT_VERSION ||
            lead.phoneCheckStatus !== 'PASSED' ||
            lead.phoneCheckNormalized !== lead.phone ||
            lead.phoneCheckQc !== 0 ||
            !lead.activeVariantKey ||
            lead.recheckHouse ||
            lead.commentAnalysisCategory === 'customer_refusal'
          ) {
            throw new ConflictException('Обязательные проверки не пройдены');
          }
          await tx.lead.update({
            where: { id },
            data: {
              ...resolution,
              groupOutcome: 'ready',
              processingStatus: 'PENDING',
              deliveryReadyAt: now,
              deliveryDueAt: now,
              deliveryNextAttempt: lead.deliveryNextAttempt ?? 1,
              deliveryNextRetryNumber: lead.deliveryNextRetryNumber ?? 1,
              deliveryRetryBasis: lead.deliveryRetryBasis ?? 'V2_APPROVED',
              allowedCommands: [],
              profileIssue: null,
              duplicateReviewBasis: card.primaryId ? JSON.stringify(card.changed) : null,
            },
          });
        } else {
          const stage = body.command.slice('recheck_'.length);
          await tx.lead.update({
            where: { id },
            data: {
              groupOutcome: 'pending',
              processingStatus: 'DECISION_PENDING',
              checkDueAt: now,
              checkRevision: { increment: 1 },
              manualCheckStage: stage,
              bypassPhoneCache: stage === 'phone',
              recheckHouse: stage === 'house',
              allowedCommands: [],
              profileIssue: null,
            },
          });
        }
        const event = await tx.leadDecisionEvent.create({
          data: {
            leadId: id,
            actorId: actor.id,
            type: 'OWNER_DECISION',
            ruleVersion: 2,
            decisionSource: actor.channel,
            commandKey: body.key,
            outcome: body.command,
            fromStatus: lead.processingStatus,
            evidence: {
              digest,
              version: card.version,
              revision: lead.checkRevision,
              reasons: card.reasons,
              changed: card.changed,
              omitted: card.omitted,
              primaryId: card.primaryId,
            },
          },
        });
        return { id, eventId: event.id, command: body.command };
      })
      .catch((error) => {
        if (error?.code === 'P2025') throw new NotFoundException('Заявка не найдена');
        if (error?.code === 'P2002') throw new ConflictException('Ключ уже использован');
        throw error;
      });
  }
}
