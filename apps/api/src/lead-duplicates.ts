import { createHash } from 'node:crypto';
import type { Prisma } from '../generated';
import { readTarifnikCoverageSnapshot } from './coverage.service';
import { normalizeAddress, normalizePhone } from './lead-utils';

const ADDRESS_CANDIDATE_BATCH_SIZE = 500;
const RECENT_FIRST: Prisma.LeadOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

function premiseKey(data: Record<string, unknown> | undefined): string {
  if (!data) return '';
  const flat = typeof data.flat === 'string' ? normalizeAddress(data.flat) : '';
  if (flat) return `flat:${normalizeAddress(typeof data.flat_type === 'string' ? data.flat_type : '')}:${flat}`;
  const room = typeof data.room === 'string' ? normalizeAddress(data.room) : '';
  return room ? `room:${normalizeAddress(typeof data.room_type === 'string' ? data.room_type : '')}:${room}` : '';
}

type Duplicate = { id: string; reason: 'phone_24h' | 'address_24h' };

type LeadDuplicateIdentity = {
  siteId: string;
  phone: string;
  address?: string;
  premise?: Record<string, unknown>;
};

function addressIdentity(input: LeadDuplicateIdentity) {
  const address = normalizeAddress(input.address);
  const premise = premiseKey(input.premise);
  return address && premise ? { address, premise } : null;
}

function lockKey(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(['lead-dedup', ...parts])).digest().readBigInt64BE();
}

export async function lockLeadDuplicateKeys(tx: Prisma.TransactionClient, input: LeadDuplicateIdentity) {
  const keys = [lockKey([input.siteId, 'phone', input.phone])];
  const address = addressIdentity(input);
  if (address) keys.push(lockKey([input.siteId, 'premise', address.address, address.premise]));

  // Pick a deterministic order even when requests share only one key.
  await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
  for (const key of [...new Set(keys)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(${key}::bigint)`;
  }
}

/** Keep the historical JavaScript normalization and the site's newest matching lead. */
export async function findRecentLeadDuplicate(
  tx: Pick<Prisma.TransactionClient, 'lead'>,
  input: LeadDuplicateIdentity & { cutoff: Date; isSales: boolean },
): Promise<Duplicate | null> {
  const { siteId, cutoff, phone } = input;
  const where: Prisma.LeadWhereInput = { siteId, createdAt: { gte: cutoff } };
  if (input.isSales) {
    // Historical leads may have no reason code and still count as duplicates.
    where.OR = [{ reasonCode: null }, { reasonCode: { not: 'callback_consultation' } }];
  }
  const address = addressIdentity(input);
  const phoneMatch = (rows: Array<{ id: string; phone: string }>): Duplicate | null => {
    const match = rows.find(row => normalizePhone(row.phone) === phone);
    return match ? { id: match.id, reason: 'phone_24h' } : null;
  };

  if (!address) {
    return phoneMatch(await tx.lead.findMany({ where, orderBy: RECENT_FIRST, select: { id: true, phone: true } }));
  }

  const recent = await tx.lead.findMany({ where, orderBy: RECENT_FIRST, select: { id: true, phone: true, address: true } });
  const phoneDuplicate = phoneMatch(recent);
  if (phoneDuplicate) return phoneDuplicate;

  // Read provider JSON only for matching addresses from the captured candidate list.
  const ids = recent.filter(row => normalizeAddress(row.address) === address.address).map(row => row.id);
  for (let offset = 0; offset < ids.length; offset += ADDRESS_CANDIDATE_BATCH_SIZE) {
    const candidates = await tx.lead.findMany({
      where: { id: { in: ids.slice(offset, offset + ADDRESS_CANDIDATE_BATCH_SIZE) } },
      orderBy: RECENT_FIRST,
      select: { id: true, apiResult: true },
    });
    const match = candidates.find(candidate => {
      const result = candidate.apiResult as { response?: unknown } | null;
      const candidateCoverage = readTarifnikCoverageSnapshot(result?.response);
      return premiseKey(candidateCoverage?.suggestion.data) === address.premise;
    });
    if (match) return { id: match.id, reason: 'address_24h' };
  }
  return null;
}
