import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseSession, createHouseCheck } from '../apps/web/src/lib/verified-house.mjs';
import { sendCallbackRequest } from '../apps/web/src/lib/callback-request.mjs';

const memory = () => {
  const values = new Map();
  return { getItem: k => values.get(k), setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k), values };
};
const receipt = (now, id='A') => ({
  type:'business', outcome:'TARGET_AVAILABLE', checkId:id, address:'Test '+id, citySlug:'kazan',
  expiresAt:new Date(now + 3600000).toISOString(), addressProof:'a'.repeat(64),
  private:'hidden', phone:'private', suggestion:{ data:{ street:'secret' } },
});

test('one tab stores only verified house evidence until expiry or a city change', () => {
  const storage=memory(), now=Date.now();
  const a=createHouseSession(storage,'site','city-a');
  a.save(receipt(now));
  const b=createHouseSession(storage,'site','city-a');
  assert.equal(a.id,b.id);
  assert.equal(b.read(now+3599999).checkId,'A');
  assert.equal(createHouseSession(storage,'other','city-a').read(),null);
  assert.doesNotMatch([...storage.values.values()].join(''),/private|secret|phone|consent|comment/);
  assert.equal(b.read(now+3600000),null);
  a.save(receipt(now));
  assert.equal(createHouseSession(storage,'site','city-b').read(),null);
  assert.equal(a.read(),null);
  for (const patch of [{outcome:'NO_PROVIDERS'},{addressProof:null},{expiresAt:'bad'}]) {
    a.save({...receipt(now),...patch});
    assert.equal(a.read(),null);
  }
  const offline=createHouseSession(null,'site','city');
  offline.save(receipt(now));
  assert.equal(offline.read().checkId,'A');
});

test('new receipts use server duration once, regardless of client clock skew', async () => {
  for (const skew of [121000, -7200000]) {
    const now=Date.now(), storage=memory(), session=createHouseSession(storage,'site','city');
    const remote=now+skew, checkedAt=new Date(remote).toISOString();
    const raw={...receipt(remote),checkedAt};
    assert.ok(session.save(raw,now-3000));
    const resumed=createHouseSession(storage,'site','city');
    assert.equal(resumed.read(now+3596999)?.checkId,'A');
    assert.equal(resumed.read(now+3597000),null);
    const states=[];
    await createHouseCheck(session,async()=>raw,v=>states.push(v.state)).choose({data:{house:'1'}});
    assert.equal(states.at(-1),'available');
    for (const invalid of [{checkedAt:'bad'},{expiresAt:checkedAt},{...receipt(remote+1)}]) {
      assert.equal(session.save({...raw,...invalid}),null);
    }
  }
});

test('street never triggers coverage, selection B wins even when A resolves last', async () => {
  const pending=[], states=[];
  const session=createHouseSession(memory(),'site','city');
  const check=createHouseCheck(session, value=>new Promise(resolve=>pending.push({ resolve, value })), value=>states.push(value.state));
  await check.choose({value:'street',data:{}});
  assert.equal(pending.length,0);
  const a=check.choose({value:'A',data:{house:'1'}});
  const b=check.choose({value:'B',data:{house:'2'}});
  pending[1].resolve(receipt(Date.now(),'B')); await b;
  pending[0].resolve(receipt(Date.now(),'A')); await a;
  assert.equal(session.read().checkId,'B');
  assert.deepEqual(states,['street','checking','checking','available']);
  const c=check.choose({value:'C',data:{house:'3'}});
  check.reset(); pending[2].resolve(receipt(Date.now(),'C')); await c;
  assert.equal(session.read(),null);
  assert.equal(states.at(-1),'idle');
});

test('negative and technical results cannot reuse an earlier confirmation', async () => {
  for (const [outcome,expected] of [['NO_PROVIDERS','empty'],['ALTERNATIVES_AVAILABLE','alternatives'],['invalid','failure']]) {
    const session=createHouseSession(memory(),'site','city');
    session.save(receipt(Date.now()));
    const states=[];
    const check=createHouseCheck(session,async()=>({...receipt(Date.now()),outcome,
      actionUrl:'https://tarifnik.ru/',providers:[{id:'17',name:'Other'}]}),s=>states.push(s.state));
    await check.choose({value:'A',data:{house:'1'}});
    assert.equal(states.at(-1),expected);
    assert.equal(session.read(),null);
  }
});

test('verified callback adapter sends the proof, placement and selected model without browser prices',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({id:'lead'}));
  const payload = { consentAccepted:true, citySlug:'kazan', addressCheckId:'check', addressSession:'session',
    addressProof:'a'.repeat(64), placement:'page', routerModelKey:'wave',pageSlug:'wifi-router',pageScope:'GLOBAL',price:999 };
  await sendCallbackRequest('https://api.invalid',payload);
  const data=JSON.parse(fetch.mock.calls[0].arguments[1].body);
  for(const key of Object.keys(payload).filter(k=>k!=='price')) assert.equal(data[key],payload[key],key);
  assert.equal(data.price,undefined);
});

test('house selection separates 422, throttling and failures without automatic retries', async () => {
  const states=[];
  let requests=0;
  const check=createHouseCheck(createHouseSession(memory(),'site','city'),async item=>{
    requests++;
    throw Object.assign(new Error(),{status:item.status,retryAfter:13});
  },state=>states.push(state));
  for (const [status,state] of [[422,'select'],[429,'limited'],[503,'failure']]) {
    await check.choose({value:'A',data:{house:'1'},status});
    assert.equal(states.at(-1).state,state);
    if(status===429) assert.equal(states.at(-1).retryAfter,13);
  }
  assert.equal(requests,3);
});

test('countdown enables a manual retry only after the deadline and can be cancelled', async t => {
  const { retryCountdown, retryAfterSeconds }=await import('../apps/web/src/lib/public-form-messages.mjs');
  t.mock.timers.enable({apis:['Date','setTimeout'], now:1000});
  const button={}, label={};
  const stop=retryCountdown(button,label,3000,true);
  assert.equal(button.disabled,true);
  assert.match(label.textContent,/2 секунды/);
  t.mock.timers.tick(1000);
  assert.match(label.textContent,/1 секунду/);
  t.mock.timers.tick(1000);
  assert.equal(button.disabled,false);
  stop();
  assert.equal(retryAfterSeconds({headers:{get:()=>'-1'}}),null);
  assert.equal(retryAfterSeconds({headers:{get:()=>'21'}}),21);
});
