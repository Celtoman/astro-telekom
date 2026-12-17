import type { Lead, Prisma } from '../generated';

const minute = 60_000;
const day = 1440 * minute;
export function freshness(house: Date | null, contract: Date | null, phone: Date | null, now: Date, margin = 15) {
  const stale = (value: Date | null, ttl: number) => !value || +now - +value > ttl - margin * minute;
  return [
    ...(stale(house, 60 * minute) ? ['house'] : []),
    ...(stale(contract, 60 * minute) ? ['contract'] : []),
    ...(stale(phone, day) ? ['phone'] : []),
  ];
}

export function canReopen(lead: Pick<Lead,'groupOutcome'|'variantKey'|'createdAt'>, now: Date, used: boolean, blocked: boolean) {
  return lead.groupOutcome === 'duplicate' && !!lead.variantKey && +now - +lead.createdAt < 7 * day && !used && !blocked;
}

type Row = Lead & { addressCheck: { createdAt: Date; houseKey: string | null } | null };
export async function reviewPolicy(tx: Prisma.TransactionClient, lead: Row, now: Date, margin: number) {
  const id = lead.id;
  const duplicate = lead.groupOutcome === 'duplicate';
  const review = lead.groupOutcome === 'review' && !lead.groupEndedAt;
  const approvals = ['approve', 'approve_exception'];
  const events = await tx.leadDecisionEvent.findMany({
    where: { leadId: id, type: { in: ['HOUSE_RECHECK','CONTRACT_CHECK','OWNER_DECISION','ROUTE_DECISION'] } },
    orderBy: [{createdAt:'desc'}, {id:'desc'}],
    select: { createdAt:true, type:true, outcome:true, id:true },
  });
  const commandsUsed = new Set(events.filter(e=>e.type === 'OWNER_DECISION').map(e=>e.outcome));
  const reopened = commandsUsed.has('reopen_duplicate');
  const samePhone = { siteId:lead.siteId, phone:lead.phone, launchWindow:lead.launchWindow, id:{ not:id } };
  const later = duplicate || review ? await tx.lead.findMany({
    where: { ...samePhone, groupOutcome:'delivered', OR:[
      { partnerAcceptedAt:{gt:lead.createdAt} },
      { partnerAcceptedAt:null,deliveryConfirmedAt:{gt:lead.createdAt} },
    ] },
    orderBy:[{deliveryConfirmedAt:'desc'},{id:'desc'}],
    select:{number:true,variantKey:true,deliveryConfirmedAt:true},
  }) : [];
  const identical = later.some(l=>l.variantKey === lead.variantKey);
  const conflict = duplicate && lead.variantKey ? await tx.lead.findFirst({
    where:{...samePhone, OR:[
      {activeVariantKey:lead.variantKey},
      {groupEndedAt:{gt:new Date(+now-day)},groupOutcome:'invalid_phone'},
      {groupEndedAt:{gt:new Date(+now-day)},groupOutcome:{in:['active_contract','no_coverage']},
        addressCheck:{houseKey:lead.addressCheck?.houseKey ?? ''}},
    ]}, select:{id:true},
  }) : null;
  let commands: string[] = lead.groupOutcome === 'unconfirmed' ? ['confirm_delivery']
    : (review || lead.groupOutcome === 'reconcile') && !lead.groupEndedAt ? [...lead.allowedCommands] : [];
  const house = events.find(e=>e.type==='HOUSE_RECHECK');
  const contract = events.find(e=>e.type==='CONTRACT_CHECK');
  const refresh = freshness(house ? (house.outcome==='available' ? house.createdAt : null)
    : lead.addressCheck?.createdAt ?? null, contract?.createdAt ?? null, lead.phoneCheckCheckedAt, now, margin);
  if (canReopen(lead,now,reopened,identical || !!conflict)) commands = ['reopen_duplicate'];
  if (review) {
    commands = commands.filter(c=>!c.startsWith('recheck_') || !commandsUsed.has(c));
    if (reopened && identical) commands = ['finish'];
    else if (refresh.length && commands.some(c=>approvals.includes(c))) commands = ['refresh_checks','finish'];
  }
  return {commands,refresh,later,identical,reopened,
    changeCount:events.length,changes:events.slice(0,3).map(({type,outcome,createdAt})=>({type,outcome,createdAt}))};
}
