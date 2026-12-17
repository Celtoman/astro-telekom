import { ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '../generated';
import type { PrismaService } from './prisma.service';

const partner = 'https://dealers-api.tarifnik.ru/api/v3.0/appeal/create';
const launchKey = 'domru:leads:live';

export function partnerFlow() {
  return process.env.LEAD_INTAKE_V2 === 'true' && process.env.LEAD_PROCESSING_V2 === 'true' &&
    process.env.LEAD_TRANSFER_V2 === 'true' && process.env.TARIFNIK_API_URL?.trim() === partner;
}

export function leadWindow() {
  if (!partnerFlow()) return 'PRELAUNCH';
  const campaign = process.env.TARIFNIK_UTM_CAMPAIGN?.trim();
  if (!campaign || campaign.length > 255) throw new ServiceUnavailableException('Проверьте кампанию Тарифника');
  return campaign.toLowerCase() === 'test' ? 'PARTNER_TEST' : 'LIVE';
}

export function transferEndpoint() {
  if (partnerFlow()) return process.env.TARIFNIK_TARGET_PROVIDER_ID?.trim() === '8' ? partner : null;
  if (process.env.NODE_ENV !== 'test') return null;
  try {
    const url = new URL(process.env.TARIFNIK_API_URL || '');
    return ['127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:' && !url.username && !url.password
      ? url.href : null;
  } catch {
    return null;
  }
}

// A deployment can restart or overlap the preceding API. Only the first live
// bootstrap sets the UTC boundary. Never derive it from a browser or request.
export async function initializeLeadFlow(db: PrismaService) {
  const active = partnerFlow();
  if (process.env.NODE_ENV === 'production' && !active &&
      [process.env.LEAD_INTAKE_V2,process.env.LEAD_PROCESSING_V2,process.env.LEAD_TRANSFER_V2].includes('true')) {
    throw new Error('Incomplete V2 configuration or invalid partner endpoint');
  }
  if (active && (!transferEndpoint() || !process.env.TARIFNIK_API_KEY?.trim())) {
    throw new Error('Missing partner credentials or incorrect Dom.ru provider');
  }
  if (!active && process.env.NODE_ENV !== 'production') return null;
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${launchKey}))`;
    const saved = await tx.integrationState.findUnique({where:{key:launchKey}});
    if (leadWindow() !== 'LIVE') {
      if (saved) throw new Error('Refusing to revert a live lead flow');
      return null;
    }
    if (saved) return saved.updatedAt;
    const [{at}] = await tx.$queryRaw<{at:Date}[]>`SELECT clock_timestamp() AS at`;
    await tx.integrationState.create({data:{key:launchKey,data:{utc:at.toISOString()},updatedAt:at}});
    return at;
  });
}

export async function intakeBoundary(tx: Prisma.TransactionClient) {
  if (!partnerFlow()) return null;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${launchKey}))`;
  const live = await tx.integrationState.findUnique({where:{key:launchKey}});
  if (!!live !== (leadWindow() === 'LIVE')) {
    throw new ServiceUnavailableException('Приём обновляется. Повторите отправку.');
  }
  return live?.updatedAt ?? null;
}
