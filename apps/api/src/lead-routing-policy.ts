import type { LeadCommentAnalysis } from './lead-comment-analyzer';

type History = 'first' | 'pending' | 'same' | 'changed' | 'closed' | 'unconfirmed';
type Check<T> = T | 'pending' | 'failed';
type Command = 'recheck_house' | 'recheck_phone' | 'recheck_contract' | 'approve_exception' | 'approve' | 'finish';
export interface RoutingFacts {
  comment: LeadCommentAnalysis | null;
  history: History;
  house: Check<'available' | 'unavailable'>;
  phone: Check<'valid' | 'invalid'>;
  contract: Check<'not_found' | 'active' | 'regional_not_found' | 'missing_profile'>;
  nextAt?: Date | null;
}

export interface RoutingDecision {
  action: 'stop' | 'wait' | 'review' | 'deliver';
  reasons: string[];
  commands: Command[];
  resumeAt: Date | null;
}

// For a new, unresolved intake only. The caller owns locking, command versions
// and delivery leases. An eligible result is never itself permission to send.
export function routeLead(facts: RoutingFacts, now: Date): RoutingDecision {
  const { comment, history, house, phone, contract, nextAt } = facts;
  const reasons: string[] = [];
  function result(action: RoutingDecision['action'], commands: Command[] = []): RoutingDecision {
    return { action, reasons, commands, resumeAt: action === 'wait' && nextAt && nextAt > now ? nextAt : null };
  }
  if (comment?.category === 'customer_refusal') reasons.push('customer_refusal');
  if (house === 'unavailable') reasons.push('no_coverage');
  if (phone === 'invalid') reasons.push('invalid_phone');
  if (contract === 'active') reasons.push('active_contract');
  const blocked = reasons.length > 0;
  if (comment?.outcome === 'MANUAL_REVIEW' && comment.category !== 'customer_refusal') reasons.push('comment');
  if (blocked) return result('stop');

  if (history === 'pending') {
    reasons.push('primary_pending');
    return result('wait');
  }
  if (history === 'same') {
    if (comment?.category !== 'follow_up') {
      reasons.push('duplicate');
      return result('stop');
    }
    reasons.push('follow_up');
  } else if (history === 'changed' || history === 'closed' || history === 'unconfirmed') {
    reasons.push(history);
  } else if (history !== 'first') {
    reasons.push('unknown_history');
    return result('wait');
  }

  const exception = contract === 'regional_not_found' || contract === 'missing_profile';
  const checks = [
    ['house', house, 'available'],
    ['phone', phone, 'valid'],
    ['contract', contract, 'not_found'],
  ] as const;
  const retry: Command[] = [];
  let pending = false;
  for (const [field, value, clear] of checks) {
    if (value === clear || (field === 'contract' && exception)) continue;
    if (value === 'failed') {
      reasons.push(field + '_failed');
      retry.push(`recheck_${field}`);
    } else {
      pending = true;
      reasons.push(field + '_pending');
    }
  }
  if (exception) reasons.push(contract);
  if (retry.length) return result('review', [...retry, 'finish']);
  if (pending) return result('wait');
  if (exception) return result('review', ['recheck_contract', 'approve_exception', 'finish']);
  return reasons.length ? result('review', ['approve', 'finish']) : result('deliver');
}
