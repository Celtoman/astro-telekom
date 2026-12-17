import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { statusPresentation } from '../apps/admin/src/lib/status-presentation.mjs';
import { adminNavigation } from '../apps/admin/src/lib/admin-navigation.mjs';

const adminRoot = join(import.meta.dirname, '..', 'apps', 'admin', 'src');

test('leads route mounts the authenticated React workspace and is linked from the shell', () => {
  const routePath = join(adminRoot, 'pages', 'leads.astro');
  assert.equal(existsSync(routePath), true, 'leads route must exist');
  assert.match(readFileSync(routePath, 'utf8'), /<AdminWorkspace[^>]+client:load/);

  const leadNavigation = adminNavigation.find((item) => item.id === 'leads');
  assert.deepEqual({ href: leadNavigation?.href, label: leadNavigation?.label }, { href: '/leads', label: 'Заявки' });
});

test('lead workspace uses real journal and manual review endpoints without unsafe browser credentials', () => {
  const componentPath = join(adminRoot, 'components', 'LeadsApp.tsx');
  assert.equal(existsSync(componentPath), true, 'lead workspace must exist');
  const source = readFileSync(componentPath, 'utf8');

  assert.ok(source.includes('/crm/leads'));
  assert.match(source, /encodeURIComponent\(id\).*\/journal/);
  assert.match(source, /duplicate-review\/recheck/);
  assert.match(source, /duplicate-review\/send/);
  assert.match(source, /review\/resolve/);
  assert.doesNotMatch(source, /lead-next-status/);
  assert.doesNotMatch(source, /x-admin-token|Authorization|sessionStorage|localStorage|dangerouslySetInnerHTML|\.innerHTML/);
  assert.match(source, /URLSearchParams/);
  assert.match(source, /nextCursor/);
  assert.match(source, /ServerPagination/);
  assert.doesNotMatch(source, /state\.leads\.filter/);
});

test('lead journal filters and explains the immutable reason without offering to edit it', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  assert.match(source, /\/crm\/leads\/reasons/);
  assert.match(source, /reasonCode/);
  assert.match(source, /reasonLabel/);
  assert.match(source, /Причина обращения/);
  assert.match(source, /Несбытовое обращение/);
  assert.doesNotMatch(source, /method:\s*["']PATCH["'][\s\S]{0,120}reasonCode/);
});

test('lead detail explains versioned comment evidence without automatic rejection', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  assert.match(source, /commentAnalysisVersion/);
  assert.match(source, /commentAnalysisEvidence/);
  assert.match(source, /Комментарий пользователя/);
  assert.match(source, /Найденный фрагмент/);
  assert.match(source, /commentAnalysisExplanation/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
});

test('lead detail renders the stored tariff snapshot before the mutable tariff relation', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  assert.match(source, /configurationSnapshot\?: ConfigurationSnapshot/);
  assert.match(source, /configuration\?\.tariff\.name \|\| lead\.tariff\?\.name/);
  assert.match(source, /Комплектация при отправке/);
  assert.match(source, /configuration\.charges\.monthly/);
  assert.match(source, /configuration\.charges\.oneTime/);
  assert.match(source, /configuration\.totals\.oneTime === null/);
});

test('lead workspace retains historical operator status changes and comments', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  for (const status of ['NEW', 'IN_PROGRESS', 'CALL_LATER', 'CONNECTED', 'REJECTED']) {
    assert.ok(source.includes(status), `missing supported status ${status}`);
  }
  assert.match(source, /comment/);
  assert.match(source, /history/);
  assert.match(source, /deliveryAttempts/);
  assert.match(source, /activityEvents/);
});

test('lead workspace distinguishes the page source city from the submitted address', () => {
  const leadsSource = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  const accessSource = readFileSync(join(adminRoot, 'components', 'LeadAccessCard.tsx'), 'utf8');

  assert.match(leadsSource, /Город страницы/);
  assert.doesNotMatch(leadsSource, /Город и адрес/);
  assert.match(accessSource, /Город страницы/);
});

test('lead workspace translates technical statuses through the shared presentation layer and reads real external lead fields', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');

  for (const [kind, value] of [
    ['addressCheckStatus', 'AVAILABLE'],
    ['contractStatus', 'NOT_FOUND'],
    ['deliveryChannel', 'QUEUE'],
    ['deliveryAttemptStatus', 'SUCCEEDED'],
    ['leadProcessingStatus', 'DELIVERY_QUEUE_ERROR'],
    ['externalLeadStatus', 'created'],
  ]) {
    assert.equal(statusPresentation(kind, value).known, true, `missing understandable label: ${kind}.${value}`);
  }
  assert.match(source, /StatusBadge/);
  assert.match(source, /presentationText/);
  assert.match(source, /externalLeadId/);
  assert.match(source, /externalStatus/);
  assert.doesNotMatch(source, /recordText\(lead\.apiResult,\s*["']id["']\)/);
  assert.doesNotMatch(source, /processingLabels\[lead\.processingStatus\]\s*\|\|\s*lead\.processingStatus/);
});

test('lead detail explains phone check without rendering the provider response', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  assert.match(source, /Проверка телефона/);
  assert.match(source, /phoneCheckQc/);
  assert.match(source, /phoneCheckAttempt/);
  assert.match(source, /phoneCheckErrorCode/);
  assert.match(source, /StatusBadge kind="phoneCheckStatus"/);
  assert.equal(statusPresentation('phoneCheckStatus', 'REJECTED').known, true);
});

test('lead detail displays the saved explanation for an inconclusive subscriber check', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  assert.match(source, /lead\.subscriberCheck\.message/);
  assert.match(source, /Адрес по данным Дом.ру/);
  assert.match(source, /c\.maskedId/);
});

test('lead detail exposes decision history and only safe manual phone and comment retries', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  assert.match(source, /История решений/);
  assert.match(source, /decisionEvents/);
  assert.match(source, /"retry-phone-check"/);
  assert.match(source, /"reanalyze-comment"/);
  assert.match(source, /PHONE_CHECK_FAILED/);
  assert.match(source, /Повторить проверку телефона/);
  assert.match(source, /Повторно проанализировать комментарий/);
  assert.doesNotMatch(source, /forceSuccess|skipPhoneCheck/);
});

test('lead workspace offers a safe delivery retry for recoverable processing states', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');

  assert.match(source, /"retry-delivery"/);
  assert.match(source, /"reconcile-delivery"/);
  assert.match(source, /expectedUpdatedAt:\s*updatedAt/);
  for (const outcome of ['FOUND', 'ABSENT', 'UNRESOLVED']) assert.ok(source.includes('value="' + outcome + '"'));
  assert.match(source, /delivery-review-reason/);
  assert.doesNotMatch(source, /delivery-external-id|ID обращения в Тарифнике|setExternalId/);
  assert.match(source, /Заявка есть в Тарифнике/);
  assert.match(source, /event.actorId/);
  assert.match(source, /disabled=\{!review.allowResend\}/);
  assert.match(source, /Сверьте доставку с получателем/);
  assert.doesNotMatch(source, /confirmUnknownOutcome/);
});

test('lead journal makes processing problems visible before opening a card', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');

  assert.match(source, /summary\.counts/);
  assert.match(source, /Ожидает решения об отправке/);
  assert.match(source, /"notificationFailed"/);
  assert.match(source, /aria-pressed/);
  assert.doesNotMatch(source, /scrollIntoView/);
  assert.match(source, /<TableHead>Проверки<\/TableHead>/);
});

test('lead workspace exposes notification status, safe technical details and manual retry', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');

  assert.match(source, /notification/);
  assert.match(source, /Оповещение оператора/);
  assert.match(source, /Повторить оповещение/);
  assert.match(source, /"retry-notification"/);
  assert.match(source, /Техническая информация/);
});

test('journal shows mobile sorting, original delivery and confirms versioned decisions', () => {
  const source = readFileSync(join(adminRoot, 'components', 'LeadsApp.tsx'), 'utf8');
  for(const label of ['Сначала новые','Сначала старые','Доставка исходной заявки','operator-review','Подтвердить передачу','Завершить без подтверждения','Подтвердить действие'])assert.ok(source.includes(label),label);
});

test('integration overview, queue and journal share URL-backed transfer filters and never display internal return keys',()=>{
  const read=name=>readFileSync(join(adminRoot,'components',name+'.tsx'),'utf8');
  const app=read('IntegrationApp'),journal=read('LeadsApp'),alerts=read('IntegrationAlerts');
  assert.match(app,/tabKeys\[t\]===search.get\("tab"\)/);
  assert.match(app,/target.set\("queue",key\)/);
  for(const key of ['wait','retry','reconcile'])assert.ok(app.includes('"'+key+'"'));
  assert.ok(app.includes('transferLabels[key]'));
  assert.ok(journal.includes('query.set("transfer", transfer)'));
  assert.ok(journal.includes('sourceReturn.reference'));
  assert.ok(journal.includes('listError ? null : leadPage.items.length'));
  assert.ok(alerts.includes('setFailed(true)'));
  assert.doesNotMatch(alerts,/catch[^}]*setItems/);
  assert.doesNotMatch(app,/settings:prefs/);
});
