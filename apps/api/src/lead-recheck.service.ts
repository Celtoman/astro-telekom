import { leadWindow } from './lead-launch';
import { Optional } from '@nestjs/common';
import { IntegrationMonitor } from './integration-monitor.service';
import { leadCutoff } from './lead-retention';
import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../generated';
import { PrismaService } from './prisma.service';
import {
  CoverageService,
  readTarifnikCoverageSnapshot,
  type CoverageResult,
  type TarifnikCoverageSnapshot,
} from './coverage.service';
import { DadataService, type DadataPhoneCheck } from './dadata.service';
import { DomruContractService, type ContractCheckResult } from './domru-contract.service';
import { houseKey, isHouse } from './lead-address-policy';
import { finishGroup, lockedLead } from './lead-group.service';
import { routeLead, type RoutingFacts } from './lead-routing-policy';
import { analyzeLeadComment } from './lead-comment-analyzer';
import { defaultDomruProfileCatalog } from './domru-profile-catalog';

const minute = 60_000;
const day = 1440 * minute;
export function checkRetry(stage: 'phone' | 'contract' | 'house', count: number, now: Date, manual = false) {
  const minutes = (stage === 'phone' ? [5, 30] : [1, 5])[count - 1];
  return !manual && minutes ? new Date(+now + minutes * minute) : null;
}

export function classifyContract(result: ContractCheckResult): RoutingFacts['contract'] {
  if (result.active === true || (result.status === 'ACTIVE' && result.active !== null)) return 'active';
  if (result.status === 'NOT_FOUND' && result.active === false) return 'not_found';
  if (result.status === 'REGIONAL_NOT_FOUND' && result.active === null) return 'regional_not_found';
  if (result.status === 'NOT_CONFIGURED' && result.reason === 'PROFILE_MISSING') return 'missing_profile';
  return 'failed';
}

export function profileKey(data: Record<string, unknown>) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        data.region_fias_id || data.region_with_type || data.region,
        data.area_fias_id || data.area,
        data.city_fias_id || data.city,
        data.settlement_fias_id || data.settlement,
      ]),
    )
    .digest('hex');
}

export function assessHouse(
  original: TarifnikCoverageSnapshot,
  result: CoverageResult,
  target: string,
): RoutingFacts['house'] {
  const next = readTarifnikCoverageSnapshot(result.providerResponse);
  if (
    !target ||
    original.targetProviderId !== target ||
    !next ||
    next.targetProviderId !== target ||
    !isHouse(next.suggestion) ||
    houseKey('', '', next.suggestion) !== houseKey('', '', original.suggestion)
  )
    return 'failed';
  if (result.status === 'AVAILABLE' && result.available === true && next.hasTargetProvider) return 'available';
  if (result.status === 'UNAVAILABLE' && result.available === false && !next.hasTargetProvider) return 'unavailable';
  return 'failed';
}

type LeadRow = Awaited<ReturnType<typeof lockedLead>>;
export function verifiedCoverage(lead: LeadRow) {
  const check = lead.addressCheck;
  const snapshot = readTarifnikCoverageSnapshot(check?.response);
  if (
    !snapshot?.hasTargetProvider ||
    snapshot.targetProviderId !== process.env.TARIFNIK_TARGET_PROVIDER_ID?.trim() ||
    !isHouse(snapshot.suggestion) ||
    check?.status !== 'AVAILABLE' ||
    check.siteId !== lead.siteId ||
    !lead.cityId ||
    check.cityId !== lead.cityId ||
    !lead.objectType ||
    check.objectType !== lead.objectType ||
    check.address !== lead.address ||
    check.houseKey !== houseKey(lead.cityId, lead.objectType, snapshot.suggestion)
  )
    return null;
  return snapshot;
}

@Injectable()
export class LeadRecheckService {
  constructor(
    private readonly db: PrismaService,
    private readonly phone: DadataService,
    private readonly contract: DomruContractService,
    private readonly coverage: CoverageService,
    @Optional() private readonly monitor?: IntegrationMonitor,
  ) {}

  async due(now: Date) {
    return this.db.lead.findMany({
      where: {
        intakeVersion: 2, launchWindow: leadWindow(),
        groupOutcome: 'pending',
        groupEndedAt: null,
        createdAt: { gt: leadCutoff(now) },
        site: { slug: 'domru-site' },
        OR: [{ checkDueAt: { lte: now } }, { decisionLeaseUntil: { lte: now } }],
      },
      select: { id: true, checkRevision: true },
      orderBy: [{ checkDueAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
  }

  async resumeProfiles() {
    const rows = await this.db.lead.findMany({
      where: { intakeVersion: 2, launchWindow: leadWindow(), createdAt: { gt: leadCutoff(new Date()) }, groupOutcome: 'review', profileIssue: { not: null }, site: { slug: 'domru-site' } },
      select: { id: true, profileIssue: true, addressCheck: { select: { response: true } } },
    });
    const issues = new Map<string, number>();
    for (const row of rows) {
      const data = readTarifnikCoverageSnapshot(row.addressCheck?.response)?.suggestion.data;
      if (!data || !row.profileIssue) continue;
      if (!defaultDomruProfileCatalog.resolve(data, { regionalFallback: true })) {
        issues.set(row.profileIssue, (issues.get(row.profileIssue) ?? 0) + 1);
        continue;
      }
      await this.db.$transaction(async (tx) => {
        const current = await lockedLead(tx, row.id);
        if (current.groupOutcome !== 'review' || current.profileIssue !== row.profileIssue) return;
        await tx.lead.update({
          where: { id: row.id },
          data: {
            groupOutcome: 'pending',
            profileIssue: null,
            allowedCommands: [],
            processingStatus: 'DECISION_PENDING',
            checkDueAt: new Date(),
            checkRevision: { increment: 1 },
            contractAttempt: 0,
          },
        });
        await tx.leadDecisionEvent.create({
          data: { leadId: row.id, type: 'PROFILE_RESOLVED', outcome: 'RECHECK', ruleVersion: 2 },
        });
      });
    }
    return issues;
  }

  async run(id: string, revision: number, time: () => Date = () => new Date()) {
    const token = randomUUID();
    const lead = await this.db.$transaction(async (tx) => {
      const row = await lockedLead(tx, id);
      const now = time();
      if (
        row.launchWindow !== leadWindow() ||
        row.createdAt <= leadCutoff(now) ||
        row.groupOutcome !== 'pending' ||
        row.groupEndedAt ||
        row.checkRevision !== revision ||
        (row.decisionLeaseUntil ? row.decisionLeaseUntil > now : !row.checkDueAt || row.checkDueAt > now)
      )
        return null;
      await tx.lead.update({
        where: { id },
        data: {
          processingStatus: 'DECISION_RUNNING',
          checkLeaseKey: token,
          checkDueAt: null,
          decisionLeaseUntil: new Date(+now + 2 * minute),
        },
      });
      return row;
    });
    if (!lead) return { skipped: true };
    const started = time();
    const manual = lead.manualCheckStage;
    const comment = analyzeLeadComment(lead.comment, lead.reasonCode ?? undefined);
    const history = lead.routingReasons.find((x) => ['changed', 'same', 'closed', 'unconfirmed', 'first','reopened','refresh'].includes(x));
    const facts: RoutingFacts = {
      comment,
      history: (history === 'reopened' || history === 'refresh' ? 'changed' : history || 'pending') as RoutingFacts['history'],
      house: 'failed',
      phone: 'pending',
      contract: 'pending',
    };
    const snapshot = verifiedCoverage(lead);
    const patch: Prisma.LeadUncheckedUpdateInput = {};
    const evidence: Prisma.LeadDecisionEventCreateManyInput[] = [];
    const log = (type: string, outcome: string, attemptNumber?: number) => {
      evidence.push({
        leadId: id,
        type,
        outcome,
        attemptNumber,
        ruleVersion: 2,
        createdAt: time(),
        decisionSource: 'SYSTEM',
      });
    };
    const defer = async (direction:string) => {
      const until = await this.monitor?.waitUntil(direction);
      if (!until) return false;
      await this.db.$transaction(async tx => {
        const updated=await tx.lead.updateMany({
          where:{id,checkRevision:revision,checkLeaseKey:token,groupOutcome:'pending',decisionLeaseUntil:{gt:time()}},
          data:{...patch,checkDueAt:until,checkLeaseKey:null,decisionLeaseUntil:null,processingStatus:'DECISION_PENDING'},
        });
        if (updated.count) {
          log('CHECK_DEFERRED',direction.split(':')[0]);
          await tx.leadDecisionEvent.createMany({data:evidence});
        }
      });
      return true;
    };
    if (snapshot) {
      facts.house = 'available';
      if (lead.recheckHouse || manual === 'house') {
        if(await defer('coverage')) return {skipped:true};
        let retryAfter:number|null|undefined;
        try {
          const result = await this.coverage.check({
            suggestion: snapshot.suggestion,
            citySlug: lead.city!.slug,
            objectType: lead.objectType!,
          });
          retryAfter=result.retryAfter;
          facts.house = assessHouse(snapshot, result, snapshot.targetProviderId);
        } catch {
          facts.house = 'failed';
        }
        await this.monitor?.record('coverage',id,facts.house!=='failed',retryAfter!==undefined,
          retryAfter ? Date.now()+retryAfter*1000 : 0);
        patch.recheckHouse = facts.house !== 'available';
        const count = lead.routingReasons.includes('house_retry_2') ? 3 :
          lead.routingReasons.includes('house_retry_1') ? 2 : 1;
        log('HOUSE_RECHECK', facts.house,count);
        if(facts.house==='failed' && await defer('coverage')) return {skipped:true};
        if (facts.house === 'failed' && !lead.addressRefusedAt && !manual) {
          facts.nextAt = checkRetry('house',count,time());
          if (facts.nextAt) facts.house = 'pending';
        }
      }
    }
    if (facts.house === 'available' && snapshot) {
      // A checked lead keeps its own phone result through exactly one day in the queue.
      // The independent cache shared with other submissions still expires at 24 hours.
      const queueAge = lead.deliveryReadyAt ? +started - +lead.deliveryReadyAt : null;
      const own =
        lead.phoneCheckStatus === 'PASSED' &&
        lead.phoneCheckQc === 0 &&
        lead.phoneCheckNormalized === lead.phone &&
        lead.phoneCheckCheckedAt &&
        lead.phoneCheckCheckedAt <= started;
      const cached =
        lead.bypassPhoneCache || manual === 'phone'
          ? null
          : own && queueAge !== null && queueAge >= 0 && queueAge <= day
            ? lead
            : await this.db.lead.findFirst({
                where: {
                  siteId: lead.siteId,
                  phone: lead.phone,
                  launchWindow: lead.launchWindow,
                  phoneCheckStatus: { in: ['PASSED', 'REJECTED'] },
                  phoneCheckQc: { not: null },
                  phoneCheckCheckedAt: { gt: new Date(+time() - day), lte: time() },
                },
                orderBy: { phoneCheckCheckedAt: 'desc' },
                select: { phoneCheckQc: true, phoneCheckNormalized: true, phoneCheckCheckedAt: true },
              });
      const number = (lead.phoneCheckAttempt ?? 0) + 1;
      let phone: DadataPhoneCheck;
      if (cached) phone = { kind: 'FINAL', qc: cached.phoneCheckQc!, normalizedPhone: cached.phoneCheckNormalized };
      else {
        if(await defer('phone')) return {skipped:true};
        try {
          phone = await this.phone.cleanPhone(lead.phone);
        } catch {
          phone = { kind: 'TECHNICAL_ERROR', errorCode: 'PHONE_CHECK_FAILED' };
        }
      }
      if(!cached) {
        await this.monitor?.record('phone',id,phone.kind!=='TECHNICAL_ERROR');
        if(phone.kind==='TECHNICAL_ERROR') {
          log('PHONE_ERROR',phone.errorCode);
          if(await defer('phone')) return {skipped:true};
        }
      }
      patch.phoneCheckAttempt = cached ? lead.phoneCheckAttempt : number;
      patch.phoneCheckSource = cached ? 'CACHE' : 'API';
      if (phone.kind === 'TECHNICAL_ERROR') {
        facts.nextAt = checkRetry('phone', number, time(), !!manual);
        facts.phone = facts.nextAt ? 'pending' : 'failed';
        patch.phoneCheckStatus = facts.nextAt ? 'RETRYING' : 'FAILED';
        patch.phoneCheckErrorCode = phone.errorCode;
        patch.phoneCheckQc = null;
        patch.phoneCheckNormalized = null;
        patch.phoneCheckCheckedAt = null;
      } else {
        facts.phone = phone.qc === 0 && phone.normalizedPhone === lead.phone ? 'valid' : 'invalid';
        patch.phoneCheckStatus = facts.phone === 'valid' ? 'PASSED' : 'REJECTED';
        patch.phoneCheckQc = phone.qc;
        patch.phoneCheckNormalized = phone.normalizedPhone;
        patch.phoneCheckErrorCode = null;
        patch.phoneCheckCheckedAt = cached?.phoneCheckCheckedAt || time();
        patch.bypassPhoneCache = false;
      }
      patch.phoneCheckNextAttemptAt = facts.nextAt ?? null;
      log(cached ? 'PHONE_CACHE' : 'PHONE_CHECK', facts.phone, cached ? undefined : number);
      if (facts.phone === 'valid') {
        const profile=defaultDomruProfileCatalog.resolve(snapshot.suggestion.data,{regionalFallback:true});
        const region='profile:'+(profile?.key || profileKey(snapshot.suggestion.data));
        if(manual==='phone'||manual==='house') patch.manualCheckStage='contract';
        if(await defer('contract') || await defer(region)) return {skipped:true};
        let result: ContractCheckResult;
        try {
          result = await this.contract.check(lead.phone, snapshot.suggestion.data);
        } catch {
          result = { status: 'ERROR', active: null };
        }
        const count = (lead.contractAttempt ?? 0) + 1;
        facts.contract = classifyContract(result);
        if(facts.contract!=='missing_profile') {
          const success=facts.contract!=='failed';
          const failure=result.failure??result.status;
          const until=result.retryAfter ? Date.now()+result.retryAfter*1000 : 0;
          const immediate=['HTTP_401','HTTP_403','HTTP_429','NOT_CONFIGURED'].includes(failure);
          if (!success) log('CONTRACT_ERROR', failure);
          if (!['HTTP_400','HTTP_422'].includes(failure)) {
            await this.monitor?.record(region,id,success,immediate,until);
            await this.monitor?.record('contract',region,success,immediate,until,failure);
          }
          if(!success && (await defer(region)||await defer('contract'))) return {skipped:true};
        }
        patch.contractAttempt = count;
        patch.contractResult = result as unknown as Prisma.InputJsonObject;
        patch.profileIssue = facts.contract === 'missing_profile' ? profileKey(snapshot.suggestion.data) : null;
        log('CONTRACT_CHECK', facts.contract, count);
        if (facts.contract === 'failed') {
          facts.nextAt = checkRetry('contract', count, time(), !!manual);
          if (facts.nextAt) facts.contract = 'pending';
        }
      }
    }
    const now = time(),
      decision = routeLead(facts, now);
    if (
      lead.addressRefusedAt &&
      decision.action !== 'stop' &&
      decision.action !== 'wait' &&
      facts.house === 'available'
    ) {
      decision.action = 'review';
      decision.reasons.push('address_refused');
      decision.commands = ['finish'];
    }
    return this.db.$transaction(async (tx) => {
      const current = await lockedLead(tx, id);
      if (
        current.checkLeaseKey !== token ||
        current.groupOutcome !== 'pending' ||
        current.checkRevision !== revision ||
        !current.decisionLeaseUntil ||
        current.decisionLeaseUntil <= now
      )
        return { skipped: true };
      if (evidence.length) await tx.leadDecisionEvent.createMany({ data: evidence });
      const { action, reasons, commands, resumeAt } = decision;
      const routingReasons = [...new Set([...(history ? [history] : []), ...reasons])];
      if (facts.house === 'pending') {
        routingReasons.push(lead.routingReasons.includes('house_retry_1') ? 'house_retry_2' : 'house_retry_1');
      }
      if (action === 'stop') {
        const reason =
          facts.phone === 'invalid' ? 'invalid_phone' : facts.contract === 'active' ? 'active_contract' : 'no_coverage';
        await finishGroup(tx, id, reason, now, { ...patch, routingReasons });
      } else {
        const processingStatus =
          action === 'wait' ? 'DECISION_PENDING' : action === 'review' ? 'MANUAL_CHECK' : 'PENDING';
        await tx.lead.update({
          where: { id },
          data: {
            ...patch,
            processingStatus,
            groupOutcome: action === 'wait' ? 'pending' : action === 'deliver' ? 'ready' : 'review',
            decisionLeaseUntil: null,
            checkLeaseKey: null,
            manualCheckStage: null,
            checkRevision: { increment: 1 },
            checkDueAt: resumeAt,
            ...(action === 'deliver'
              ? {
                  deliveryReadyAt: now,
                  deliveryDueAt: now,
                  deliveryNextAttempt: lead.deliveryNextAttempt ?? 1,
                  deliveryNextRetryNumber: lead.deliveryNextRetryNumber ?? 1,
                  deliveryRetryBasis: lead.deliveryRetryBasis ?? 'V2_AUTO',
                }
              : {}),
            routingReasons,
            allowedCommands: commands,
          },
        });
        await tx.leadDecisionEvent.create({
          data: {
            leadId: id,
            type: 'ROUTE_DECISION',
            outcome: action,
            ruleVersion: 2,
            fromStatus: 'DECISION_RUNNING',
            toStatus: processingStatus,
            evidence: { reasons, commands, nextAt: resumeAt?.toISOString() ?? null },
          },
        });
      }
      return decision;
    });
  }
}
