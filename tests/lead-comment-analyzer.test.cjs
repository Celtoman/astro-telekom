const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const { analyzeLeadComment, LEAD_COMMENT_RULES_VERSION } = require('../apps/api/dist/lead-comment-analyzer.js');

test('comment analyzer skips absent comments and is deterministic for a fixed version', () => {
  assert.equal(analyzeLeadComment(undefined, 'new_connection'), null);
  assert.equal(analyzeLeadComment('   ', 'new_connection'), null);
  const first = analyzeLeadComment('Нужно подключить интернет, но списали деньги', 'new_connection');
  assert.equal(LEAD_COMMENT_RULES_VERSION, 2);
  assert.deepEqual(first, analyzeLeadComment('Нужно подключить интернет, но списали деньги', 'new_connection'));
  assert.equal(first.outcome, 'MANUAL_REVIEW');
  assert.deepEqual(first.evidence.map(({ category, fragment }) => [category, fragment]), [
    ['new_connection', 'подключить интернет'],
    ['billing', 'списали деньги'],
  ]);
  assert.match(first.explanation, /противореч/i);
});

test('all six approved categories report exact evidence fragments', () => {
  const cases = [
    ['Не работает интернет', 'technical_problem'],
    ['Неверное начисление', 'billing'],
    ['Хочу расторгнуть договор', 'cancellation'],
    ['Пишу жалобу', 'complaint'],
    ['У нас переезд', 'relocation'],
    ['Нужно подключить интернет', 'new_connection'],
  ];
  for (const [comment, category] of cases) {
    const result = analyzeLeadComment(comment, 'other');
    assert.equal(result.category, category);
    assert.equal(result.evidence[0].fragment, comment.slice(result.evidence[0].start, result.evidence[0].end));
  }
});

test('rules honor word boundaries, negations and approved neutral vocabulary', () => {
  for (const comment of ['Нужна цена тарифа и скорость', 'Это не жалоба', 'Не хочу отключить интернет', 'переподключительный вопрос']) {
    assert.deepEqual(analyzeLeadComment(comment, 'new_connection').evidence, []);
  }
  assert.equal(analyzeLeadComment('Не работает интернет', 'new_connection').category, 'technical_problem');
});

test('reason matrix distinguishes matching, conflicting and missing structured reasons', () => {
  assert.equal(analyzeLeadComment('Вопрос по оплате', 'billing').outcome, 'CLEAR');
  assert.equal(analyzeLeadComment('Вопрос по оплате', 'new_connection').outcome, 'MANUAL_REVIEW');
  assert.equal(analyzeLeadComment('Вопрос по оплате', undefined).outcome, 'MANUAL_REVIEW');
  assert.equal(analyzeLeadComment('Хочу подключить интернет', 'billing').outcome, 'MANUAL_REVIEW');
  assert.equal(analyzeLeadComment('Жалоба на качество связи', 'existing_subscriber_support').outcome, 'WARNING');
  assert.equal(analyzeLeadComment('Хочу подключить интернет', 'new_connection').outcome, 'CLEAR');
});

test('comment snapshot migration is additive and keeps old leads nullable', () => {
  const root = join(__dirname, '..');
  const schema = readFileSync(join(root, 'prisma', 'schema.prisma'), 'utf8');
  const migration = readFileSync(join(root, 'prisma', 'migrations', '0044_lead_comment_analysis', 'migration.sql'), 'utf8');
  for (const field of ['comment', 'commentAnalysisVersion', 'commentAnalysisOutcome', 'commentAnalysisCategory', 'commentAnalysisEvidence', 'commentAnalysisExplanation']) {
    assert.match(schema, new RegExp(`${field}\\s+(?:String|Int|Json)\\?`));
    assert.match(migration, new RegExp(`ADD COLUMN "${field}"`));
  }
  assert.doesNotMatch(migration, /\bUPDATE\s+"Lead"\b/i);
});

test('public DTO bounds optional customer comments and rejects non-strings', async () => {
  require('../apps/api/dist/public-leads.controller.js');
  const { CreateLeadDto } = require('../apps/api/dist/public.dto.js');
  const { createGlobalValidationPipe } = require('../apps/api/dist/security-options.js');
  const pipe = createGlobalValidationPipe();
  const metadata = { type: 'body', metatype: CreateLeadDto, data: undefined };
  const body = { citySlug: 'kazan', phone: '+79000000000', submissionKey: '11111111-1111-4111-8111-111111111111', consentVersion: 'lead-form-v1-2026-09-22', consentAccepted: true };
  assert.equal((await pipe.transform({ ...body, comment: 'Помогите с оплатой' }, metadata)).comment, 'Помогите с оплатой');
  const question = 'я'.repeat(499) + '🙂';
  assert.equal((await pipe.transform({ ...body, comment: question }, metadata)).comment, question);
  await assert.rejects(pipe.transform({ ...body, comment: question + '!' }, metadata), (error) => error.getStatus() === 400);
  await assert.rejects(pipe.transform({ ...body, comment: 42 }, metadata), (error) => error.getStatus() === 400);
});

test('D01: both intake reasons classify 42 audit phrases, 7 follow-ups and mixed cases without losing the source', () => {
  const cases = [
    ["Хочу подключить интернет", 'new_connection'],
    ["Хочу подключиться", 'new_connection'],
    ["Новое подключение", 'new_connection'],
    ["Нужно подключить интернет", 'new_connection'],
    ["Сколько стоит подключение?", 'new_connection'],
    ["Можно подключить в субботу?", 'new_connection'],
    ["Перезвоните после 18:00", 'new_connection'],
    ["Как получить роутер?", 'new_connection'],
    ["Как получить приставку?", 'new_connection'],
    ["Интересует тариф Гига+ 1000", 'new_connection'],
    ["Нужны интернет и ТВ", 'new_connection'],
    ["Есть рассрочка на роутер?", 'new_connection'],
    ["Не звоните", 'customer_refusal'],
    ["Не звоните мне", 'customer_refusal'],
    ["Прошу не звонить", 'customer_refusal'],
    ["Не перезванивайте", 'customer_refusal'],
    ["Отмените эту заявку", 'customer_refusal'],
    ["Заявку оставил по ошибке, не звоните", 'customer_refusal'],
    ["Не работает интернет", 'technical_problem'],
    ["Списали деньги", 'billing'],
    ["Хочу расторгнуть договор", 'cancellation'],
    ["Где оплатить счёт?", 'billing'],
    ["Как узнать номер лицевого счёта?", 'billing'],
    ["Сменить действующий тариф", 'support'],
    ["Я уже абонент, роутер сломался", 'technical_problem'],
    ["Нет сигнала на приставке", 'technical_problem'],
    ["У меня уже три дня не работает интернет", 'technical_problem'],
    ["Почему списали деньги?", 'billing'],
    ["Как вернуть оборудование?", 'support'],
    ["Подключите меня к техподдержке", 'support'],
    ["Не работает интернет у другого провайдера, хочу подключиться к Дом.ру", 'new_connection'],
    ["Хочу подключить интернет, но списали деньги", 'billing'],
    ["Переезжаю", 'relocation'],
    ["Переезжаю, хочу новое подключение", 'relocation'],
    ["Не звоните до 18:00", 'timing'],
    ["Не перезванивайте сегодня, лучше завтра", 'timing'],
    ["Не хочу подключить интернет", 'ambiguous'],
    ["У меня сейчас Ростелеком, интернет постоянно пропадает. Хочу подключить Дом.ру", 'new_connection'],
    ["Хочу сменить тариф", 'support'],
    ["Нужно подключить второй адрес", 'new_connection'],
    ["Не работает интернет, хочу сменить провайдера", 'new_connection'],
    ["Подключить интернет и расторгнуть договор у другого провайдера", 'new_connection'],
    ["Жду звонка", 'formal'],
    ["Мне не перезвонили", 'follow_up'],
    ["Когда со мной свяжутся?", 'follow_up'],
    ["Пропустил звонок, перезвоните ещё раз", 'follow_up'],
    ["Не перезванивайте", 'customer_refusal'],
    ["Не перезванивайте до 18:00", 'timing'],
    ["Мне не перезвонили. Больше не звоните.", 'customer_refusal'],
    ["  НЕ   звоните!  ", 'customer_refusal'],
    ["Я передумал, отмените заявку", 'customer_refusal'],
    ["Не отменяйте заявку", 'ambiguous'],
    ["Жду звонка, мне так и не перезвонили", 'follow_up'],
    ["Не звоните до 18:00, потом позвоните", 'timing'],
    ["Прошу не звонить до завтра", 'timing'],
    ["Не звaните", 'ambiguous'],
    ["Не звоните, но хочу подключиться", 'ambiguous'],
    ["Не работает интернет у другого провайдера, хочу подключиться к Дом.ру. Почему списали деньги?", 'billing'],
    ["Не хочу отключить интернет", null],
    ["Интернет не работает\nХочу подключиться", 'technical_problem'],
    ["Не звоните после 19", 'timing'],
    ["Не звоните?", 'ambiguous'],
    ["Не звоните, пожалуйста", 'customer_refusal'],
    ["Не звоните до 18:00. Отмените эту заявку", 'ambiguous'],
    ["Жду звонка 17 декабря в 18:10", 'timing'],
    ["Перезвоните, я пропустил ваш звонок", 'follow_up'],
    ["Я не хочу подключаться", 'ambiguous'],
    ["Не звоните, звоните завтра", 'ambiguous'],
    ["Жду звонка. Интернет не работает", 'technical_problem'],
  ];
  for (const reason of ['callback_consultation', 'new_connection']) {
    for (const [source, category] of cases) {
      const result = analyzeLeadComment(source, reason);
      const review = category && !['new_connection', 'formal', 'timing', 'follow_up'].includes(category);
      assert.equal(result.version, 2);
      assert.equal(result.category, category, source);
      assert.equal(result.outcome, review ? 'MANUAL_REVIEW' : 'CLEAR', source);
      if (category) assert.ok(result.evidence.some(item => item.category === category), source);
      for (const item of result.evidence) {
        assert.ok(item.fragment.length > 0);
        assert.equal(source.slice(item.start, item.end), item.fragment);
      }
    }
  }
});
