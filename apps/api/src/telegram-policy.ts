import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
type Identity = {owner:string;bot:string};
export type Binding=Identity & {mode:'reset'|'pending'|'approved'|'testing'|'verified'|'blocked';generation:string;at:number;until:number};
export function bindingTransition(before:Binding|null,action:string,actor:Identity,now:number):Binding {
  const prior=before && before.bot===actor.bot && before.owner===actor.owner ? before : null;
  const next=(mode:Binding['mode'],ttl=0):Binding=>({...actor,mode,at:now,until:ttl?now+ttl:0,generation:randomUUID()});
  if(action==='block') return next('blocked');
  if(before?.mode==='blocked') {
    if(action==='unblock') return next('reset');
    throw new ConflictException('Доступ запрещён');
  }
  if(action==='reset') return next('reset');
  if(action==='start') return prior && ['approved','testing','verified'].includes(prior.mode) ? prior : next('pending',900000);
  if(action==='approve' && prior?.mode==='pending' && prior.until>now) return next('approved');
  if(action==='test' && prior && ['approved','testing'].includes(prior.mode)) return next('testing',900000);
  if(action==='confirm' && prior?.mode==='testing' && prior.until>now) return next('verified');
  throw new ConflictException('Команда устарела. Начните заново.');
}
export function deliveryDelay(attempt:number) {
  return [10000,60000,300000][attempt-1]??null;
}
