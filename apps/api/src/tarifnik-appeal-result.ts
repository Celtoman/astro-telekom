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

export type VerifiedResult =
  | { kind: 'accepted'; id: string; status: 'created'|'created_duplicate' }
  | { kind: 'limited'; until: Date|null }
  | { kind: 'config'|'address'|'review'|'unknown'|'transient'|'offline'; code: string };

export const validAppealId=(value:unknown):value is string => typeof value==='string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
  && value!=='00000000-0000-0000-0000-000000000000';

export function classifyAppeal(status:number, body:unknown): VerifiedResult {
  const code='HTTP_'+status;
  if(status===200 && record(body) && validAppealId(body.appeal_id) &&
    (body.result==='created' || body.result==='created_duplicate') && !body.errors) {
    return {kind:'accepted',id:body.appeal_id.toLowerCase(),status:body.result};
  }
  if(status===429) return {kind:'limited',until:null};
  if(status===403 || status===401) return {kind:'config',code};
  if(status>=500) return {kind:'transient',code};
  if(status===422 && record(body) && record(body.errors) && !('appeal_id' in body) && !('result' in body)){
    const fields=Object.keys(body.errors);
    if(fields.length===1){
      const field=fields[0], messages=body.errors[field];
      if(Array.isArray(messages) && messages.length && messages.every(m=>typeof m==='string' && m.trim())){
        if(['suggestion','address','suggestion.data.house'].includes(field)) return {kind:'address',code:'ADDRESS_REJECTED'};
        if(field==='utm_campaign') return {kind:'config',code:'CAMPAIGN_REJECTED'};
      }
    }
    // No partner-confirmed permanent phone rejection code is available yet.
    return {kind:'review',code:fields.length===1 && fields[0]==='phone' ? 'PHONE_UNVERIFIED' : 'VALIDATION'};
  }
  if(status>=400 && status!==408) return {kind:'review',code};
  return {kind:'unknown',code};
}

export async function sendVerifiedAppeal(endpoint:string, key:string, payload:unknown, send=fetch, now?:Date):Promise<VerifiedResult>{
  try{
    const response=await send(endpoint,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(30000),
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify(payload)});
    if(response.status===429){
      const raw=response.headers.get('retry-after')?.trim() || '';
      const timestamp=/^\d+$/.test(raw) ? +(now??new Date())+Number(raw)*1000 : Date.parse(raw);
      await response.body?.cancel().catch(()=>undefined);
      return {kind:'limited',until:Number.isFinite(new Date(timestamp).getTime()) ? new Date(timestamp):null};
    }
    const body=await response.json().catch(()=>null);
    return classifyAppeal(response.status,body);
  }catch(error){
    const cause=error instanceof TypeError ? error.cause : null;
    if(record(cause) && cause.syscall==='connect' && cause.code==='ECONNREFUSED') return {kind:'offline',code:'REFUSED'};
    return {kind:'unknown',code:'TRANSPORT_UNKNOWN'};
  }
}
