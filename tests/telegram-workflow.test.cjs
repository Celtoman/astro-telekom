const test=require('node:test');
const assert=require('node:assert/strict');
const { bindingTransition, deliveryDelay }=require('../apps/api/dist/telegram-policy.js');
test('owner binding, approval, two-way proof, expiry, reset and replacement are separate',()=>{
  const actor={owner:'42',bot:'101'};
  const start=bindingTransition(null,'start',actor,1000);
  assert.equal(start.mode,'pending');
  assert.throws(()=>bindingTransition(start,'approve',actor,901000));
  const ok=bindingTransition(start,'approve',actor,3000);
  assert.equal(ok.mode,'approved');
  const sent=bindingTransition(ok,'test',actor,4000);
  assert.throws(()=>bindingTransition(sent,'confirm',actor,904000));
  const verified=bindingTransition(sent,'confirm',actor,5000);
  assert.equal(verified.mode,'verified');
  assert.equal(bindingTransition(verified,'start',{...actor,bot:'102'},6000).mode,'pending');
  const blocked=bindingTransition(verified,'block',actor,6000);
  assert.throws(()=>bindingTransition(blocked,'start',actor,6100));
  assert.equal(bindingTransition(blocked,'unblock',actor,6200).mode,'reset');
  assert.deepEqual([1,2,3,4].map(n=>deliveryDelay(n)),[10000,60000,300000,null]);
});

test('technical notice carries no applicant fields or login links',async t=>{
  const {NotificationsService}=require('../apps/api/dist/notifications.service.js');
  const before=process.env;
  process.env={...before,ADMIN_URL:'https://admin.example.test',RESEND_API_KEY:'synthetic',LEADS_EMAIL:'owner@example.test'};
  t.after(()=>{process.env=before});
  const sender=new NotificationsService({});
  sender.send=async(url,channel,options)=>{
    const text=JSON.parse(options.body).text;
    assert.match(text,/https:\/\/admin.example.test\/integrations\/telegram/);
    assert.doesNotMatch(text,/token=|lead-access|\d{10}/);
    assert.equal(options.headers['idempotency-key'],'telegram-incident-id');
    return {ok:true};
  };
  await sender.notifyBotIncident('id');
});

test('search resolves ordinary numbers, phone formats and the independent external id',()=>{
  const { lookup,range }=require('../apps/api/dist/telegram-search.js');
  const now=new Date('2026-12-31T21:15:00Z');
  for(const s of ['DR-0159','DR0159','№159','#159','0159','159']) assert.deepEqual(lookup(s),{number:159});
  for(const s of ['+7 (900) 000-00-01','89000000001','9000000001']) assert.deepEqual(lookup(s),{phone:'79000000001'});
  assert.deepEqual(lookup('00000000-0000-4000-8000-000000000022'),{external:'00000000-0000-4000-8000-000000000022'});
  assert.equal(range('month',now).start.toISOString(),'2026-12-31T21:00:00.000Z');
  assert.equal(range('last',now).start.toISOString(),'2026-11-30T21:00:00.000Z');
  assert.throws(()=>range(['2026-02-31','2026-03-01'],now));
});
