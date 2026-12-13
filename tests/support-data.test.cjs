const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const {supportPageDefaults}=require('../apps/api/dist/support-page-defaults');
test('SUPPORT migration starts with the approved content and immutable image metadata',()=>{
 const sql=readFileSync('prisma/migrations/0076_support_page/migration.sql','utf8');
 const content=JSON.parse(sql.match(/\$support\$([\s\S]*?)\$support\$::jsonb/)[1]);
 const upgrade=readFileSync('prisma/migrations/0092_tariff_h1_support_faq/migration.sql','utf8');
 const before=JSON.parse(upgrade.match(/\$old_faq\$([\s\S]*?)\$old_faq\$::jsonb/)[1]);
 const after=JSON.parse(upgrade.match(/\$new_faq\$([\s\S]*?)\$new_faq\$::jsonb/)[1]);
 assert.deepEqual(content.faq,before);
 assert.deepEqual({...content,faq:after},supportPageDefaults());
 assert.doesNotMatch(sql,/figma\.com\/api\/mcp/);
});
test('PostgreSQL SUPPORT rollout preserves authored text and old snapshots and reports incomplete drafts',{timeout:240000},()=>{
 const result=spawnSync(process.execPath,['scripts/rehearse-support-page.mjs'],{encoding:'utf8',timeout:230000,windowsHide:true});
 assert.equal(result.status,0,[result.stdout,result.stderr,result.error?.message].filter(Boolean).join('\n'));
 assert.match(result.stdout,/"passed":true/);
});
