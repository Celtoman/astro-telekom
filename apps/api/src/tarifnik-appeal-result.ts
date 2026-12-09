import type { Prisma } from '../generated';

export type AppealResult =
  | { kind: 'accepted'; id: string; status: 'created' | 'created_duplicate'; response: Prisma.InputJsonObject }
  | { kind: 'phone_rejected'; code: string }
  | { kind: 'pre_connect_failure'; code: string }
  | { kind: 'unknown'; code: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function submitAppeal(endpoint: string, apiKey: string, payload: unknown): Promise<AppealResult> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    // Only the connect syscall's refusal proves this direct request never reached the peer.
    const cause = error instanceof TypeError ? error.cause : undefined;
    if (record(cause) && cause.syscall === 'connect' && cause.code === 'ECONNREFUSED') {
      return { kind: 'pre_connect_failure', code: 'TARIFNIK_CONNECT_REFUSED' };
    }
    return { kind: 'unknown', code: 'TARIFNIK_TRANSPORT_OUTCOME_UNKNOWN' };
  }

  if (response.status !== 200 && response.status !== 422) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: 'unknown', code: `TARIFNIK_HTTP_${response.status}_OUTCOME_UNKNOWN` };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: 'unknown', code: 'TARIFNIK_UNREADABLE_RESPONSE' };
  }
  if (record(body) && response.status === 200 && (body.result === 'created' || body.result === 'created_duplicate')
    && typeof body.appeal_id === 'string' && body.appeal_id.trim()) {
    return { kind: 'accepted', id: body.appeal_id.trim(), status: body.result, response: body as Prisma.InputJsonObject };
  }
  if (record(body) && response.status === 422 && typeof body.message === 'string' && body.message.trim() && record(body.errors)
    && Array.isArray(body.errors.phone) && body.errors.phone.some(message => typeof message === 'string' && message.trim())
    && !('appeal_id' in body) && !('result' in body)) {
    return { kind: 'phone_rejected', code: 'TARIFNIK_PHONE_REJECTED_422' };
  }
  return { kind: 'unknown', code: 'TARIFNIK_UNEXPECTED_RESPONSE' };
}
