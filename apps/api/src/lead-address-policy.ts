import { createHash, randomBytes } from 'node:crypto';
import type { AddressCheck } from '../generated';
import { readTarifnikCoverageSnapshot, type DadataSuggestion } from './coverage.service';
import { normalizeAddress } from './lead-utils';

const lifetime = 60 * 60 * 1000;
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export function isHouse(suggestion: DadataSuggestion | null): suggestion is DadataSuggestion {
  const data = suggestion?.data;
  return !!data && typeof data.house === 'string' && !!data.house.trim()
    && ![data.flat, data.room, data.flat_fias_id, data.room_fias_id].some(value => String(value ?? '').trim());
}

export function houseKey(cityId: string, objectType: string, suggestion: DadataSuggestion) {
  const field = (name: string) => normalizeAddress(String(suggestion.data[name] ?? ''));
  const location = field('house_fias_id') || field('street_fias_id') || normalizeAddress(suggestion.unrestricted_value);
  return digest('house-v1', cityId, objectType, location, field('house_type'), field('house'),
    field('block_type'), field('block'), field('building_type'), field('building'));
}

type BoundAddress = Pick<AddressCheck, 'siteId' | 'cityId' | 'address'> & { objectType: string };
export function addressEvidence(context: BoundAddress, suggestion: DadataSuggestion, session: string, available: boolean) {
  const completedAt = new Date();
  const sessionHash = digest('session-v1', context.siteId, session);
  const key = houseKey(context.cityId, context.objectType, suggestion);
  const addressProof = available ? randomBytes(32).toString('hex') : null;
  return {
    stored: {
      completedAt, checkKind: 'USER', sessionHash, houseKey: key,
      reuseHash: addressProof && digest('proof-v1', sessionHash, key, context.address, addressProof),
    },
    receipt: addressProof ? { addressProof, checkedAt: completedAt.toISOString(), expiresAt: new Date(completedAt.getTime() + lifetime).toISOString() } : {},
  };
}

type Submission = {
  siteId: string; cityId: string; targetProviderId?: string; addressCheckId?: string;
  addressSession?: string; addressProof?: string;
};

/** Call only after resolving the destination page independently of the original check. */
export function acceptsAddressProof(check: AddressCheck, input: Submission, now = Date.now()): boolean {
  if (check.id !== input.addressCheckId || check.siteId !== input.siteId || check.cityId !== input.cityId
    || check.checkKind !== 'USER' || check.status !== 'AVAILABLE' || !check.completedAt || !check.objectType
    || !input.addressSession || !input.addressProof || !input.targetProviderId) return false;
  const age = now - check.completedAt.getTime();
  if (!Number.isFinite(age) || age < 0 || age >= lifetime) return false;
  const coverage = readTarifnikCoverageSnapshot(check.response);
  if (!coverage?.hasTargetProvider || coverage.targetProviderId !== input.targetProviderId
    || !isHouse(coverage.suggestion)) return false;
  const sessionHash = digest('session-v1', input.siteId, input.addressSession);
  const key = houseKey(check.cityId, check.objectType, coverage.suggestion);
  return check.houseKey === key && check.sessionHash === sessionHash
    && check.reuseHash === digest('proof-v1', sessionHash, key, check.address, input.addressProof);
}
