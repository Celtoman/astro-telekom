const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID,createHash} = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const {RobotsSettingsService} = require('../apps/api/dist/robots-settings.service.js');
const {prepareRobots,defaultRobotsRules} = require('../apps/api/dist/robots-policy.js');
const origin = 'https://partner.example.test';
process.env.PUBLIC_SITE_URL = origin;
process.env.PUBLIC_SITE_SLUG = 'domru-site';
const fileFor = rules => prepareRobots(rules,origin).file;
const sha = value => createHash('sha256').update(value).digest('hex');
const good = defaultRobotsRules()+'\n# Правка';
function fixture() {
  let row = null;
  const store = {
    findUnique: async () => row && {...row},
    async create({data}) {
      if(row) throw Object.assign(new Error(),{code:'P2002'});
      row={pendingId:null,publishedDigest:null,...data};
      return {...row};
    },
    async updateMany({where,data}) {
      if (!row || Object.entries(where).some(([k,v])=>row[k]!==v)) return {count:0};
      Object.assign(row,data);
      return {count:1};
    }
  };
  const db = {site:{findUnique:async({where})=>where.id==='demo'?{id:'demo',slug:'domru-site',domain:origin}:null},robotsSettings:store};
  const web = {
    writes:0,file:fileFor(defaultRobotsRules()),fallback:true,
    async read() {
      if(this.offline)throw new Error('unavailable');
      return {file:this.file,digest:sha(this.file),testMode:true,fallback:this.fallback};
    },
    async write(target,file,expected) {
      this.writes++;
      assert.equal(expected,sha(this.file));
      if(this.before)throw new Error('unknown');
      this.file=file;this.fallback=false;
      if(this.lost)throw new Error('lost');
      return this.read();
    }
  };
  const service=new RobotsSettingsService(db,web);
  return {web,service,read:()=>service.workspace('demo'),row:()=>row,
    save:(text,expectedDraftRevision=0)=>service.save('demo',{text,expectedDraftRevision}),
    publish:(state,override={})=>service.publish('demo',{expectedDraftRevision:state.draft.revision,expectedPublishedDigest:state.published.digest,previewDigest:state.preview.digest,operationId:randomUUID(),...override})};
}
test('first read, preview and invalid drafts never change the live file',async()=>{
  const f=fixture();
  const first=await f.read();
  assert.equal(first.draft.revision,0);
  assert.equal(first.published.file,f.web.file);
  await f.service.preview('demo',{text:good});
  assert.equal(f.row(),null);
  await assert.rejects(f.service.workspace('other'),{status:404});
  const saved=await f.save('bad');
  assert.ok(saved.preview.errors.length);
  await assert.rejects(f.publish(saved),{status:400});
  await assert.rejects(f.save(good),{status:409});
  await assert.rejects(f.save('я'.repeat(260000),1),{status:413});
  assert.equal(f.web.writes,0);
});

test('complete pasted robots file can be saved and published with an advisory warning', async () => {
  const f = fixture();
  const sitemap = origin + '/sitemap.xml';
  const originalSitemap = 'https://tarify-dom.ru/sitemap.xml';
  const file = readFileSync(join(__dirname, 'fixtures', 'robots-domru-original.txt'), 'utf8')
    .replaceAll('\r\n', '\n').replace(originalSitemap, sitemap);
  const draft = await f.save(file.replace(sitemap, `[${sitemap}](${sitemap})`));
  assert.deepEqual(draft.preview.errors, []);
  assert.equal(draft.preview.warnings[0]?.code, 'LEGACY_AGENT');
  assert.equal(f.web.writes, 0);
  const published = await f.publish(draft);
  assert.ok(published.published.file === file, 'Publishing must preserve all original directives');
  assert.equal(f.web.writes, 1);
});
test('CAS and digests reject stale clients, repeated confirmation is idempotent',async()=>{
  const f=fixture();
  const state=await f.save(good);
  for(const override of [{expectedDraftRevision:0},{expectedPublishedDigest:'a'.repeat(64)},{previewDigest:'b'.repeat(64)}]){
    await assert.rejects(f.publish(state,override),{status:409});
  }
  const operationId=randomUUID();
  const result=await f.publish(state,{operationId});
  assert.equal(result.published.file,fileFor(good));
  await f.publish(state,{operationId});
  assert.equal(f.web.writes,1);
  assert.equal(f.row().pendingId,null);
});
test('loss of acknowledgement resolves by reading the same file',async()=>{
  const f=fixture(),state=await f.save(good);
  f.web.lost=true;
  await f.publish(state);
  assert.equal((await f.read()).pending,false);
  assert.equal(f.web.writes,1);
  assert.equal(f.row().publishedDigest,state.preview.digest);
});
test('unfinished operation blocks competing saves, then recovers',async()=>{
  const f=fixture(),state=await f.save(good);
  f.web.before=true;
  const result=await f.publish(state);
  assert.equal(result.pending,true);
  await assert.rejects(f.save('other',1),{status:409});
  f.web.before=false;
  assert.equal((await f.read()).published.file,fileFor(good));
});
test('unavailable file, drift and restoration use only the last confirmed bytes',async()=>{
  const f=fixture();
  f.web.offline=true;
  assert.equal((await f.save(good)).published,null);
  f.web.offline=false;
  await f.publish(await f.read());
  await f.save('private draft',1);
  f.web.file=fileFor('# unrelated\n'+defaultRobotsRules());
  assert.equal((await f.read()).published,null);
  f.web.fallback=true; f.web.file=fileFor(defaultRobotsRules());
  assert.equal((await f.read()).published.file,fileFor(good));
  assert.equal(f.row().draftText,'private draft');
});

test('parallel saves and publication reserve a single revision',async()=>{
  const f=fixture();
  const state=await f.save(good);
  const saves=await Promise.allSettled([f.save(good+' 1',1),f.save(good+' 2',1)]);
  assert.equal(saves.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(saves.find(r=>r.status==='rejected').reason.status,409);
  await assert.rejects(f.publish(state),{status:409});
  const fresh=await f.read();
  const runs=await Promise.allSettled([f.publish(fresh),f.publish(fresh)]);
  assert.equal(runs.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(f.web.writes,1);
});
test('controller requests use the active site, machine token and the verified digest',async t=>{
  const {RobotsPublicationService}=require('../apps/api/dist/robots-publication.service.js');
  const web=new RobotsPublicationService();
  const target={siteId:'demo',origin};
  const file=fileFor(good),digest=sha(file);
  process.env.STATIC_PUBLICATION_URL='http://web:8081';
  process.env.ADMIN_API_TOKEN=randomUUID();
  const id=randomUUID();
  let status=200;
  t.mock.method(global,'fetch',async(url,options)=>{
    assert.equal(url,'http://web:8081/robots');
    assert.equal(options.headers['x-admin-token'],process.env.ADMIN_API_TOKEN);
    assert.equal(options.headers['x-site-id'],target.siteId);
    assert.equal(options.headers['x-site-origin'],origin);
    assert.equal(options.redirect,'error');
    if(options.method==='PUT'){
      assert.equal(options.headers['x-operation-id'],id);
      assert.equal(options.headers['x-expected-digest'],sha('previous'));
      assert.equal(options.body,file);
    }
    return Response.json({file,digest,testMode:true,fallback:false},{status});
  });
  assert.equal((await web.read(target)).digest,digest);
  assert.equal((await web.write(target,file,sha('previous'),id)).digest,digest);
  status=202;
  await assert.rejects(web.write(target,file,sha('previous'),id),{status:503});
  status=409;
  await assert.rejects(web.read(target),{status:409});
});
