import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initializeCallbackDialog} from '../apps/web/src/lib/callback-client.mjs';
import {bindContactPhone, readLeadPhone} from '../apps/web/src/lib/contact-phone.mjs';
import {runInNewContext} from 'node:vm';
import {metrikaBootstrap} from '../apps/web/src/lib/metrika-bootstrap.mjs';
import {initializeMetrikaLinks} from '../apps/web/src/lib/metrika-links.mjs';

// Small event/DOM fixture: exercises the shipped client without a browser dependency
// and without sending any request to the project's API.
class Node extends EventTarget {
  dataset = {}; hidden = false; disabled = false; value = ''; checked = false; textContent = ''; attributes = new Map(); nodes = new Map();
  querySelector(selector) { return this.nodes.get(selector); }
  querySelectorAll(selector) { return this.nodes.get(selector) || []; }
  setAttribute(name, value) { this.attributes.set(name,value); }
  focus() { globalThis.document.activeElement = this; }
  closest(selector) { return (selector === '[data-callback-trigger]' && this.trigger) || (selector === 'a[href]' && this.href) || selector === this.placement ? this : null; }
  getAttribute(name) { return this.attributes.get(name); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
}
const node = () => new Node();

test('telephone editing keeps the selected digit, skips separators and bounds pasted input', () => {
  const phone = node(), error = node(), consent = node();
  phone.setSelectionRange = (start, end) => { phone.selectionStart = start; phone.selectionEnd = end; };
  phone.focus = () => {};
  bindContactPhone(phone, error, () => {});
  const edit = (start, end, inputType, data) => {
    phone.setSelectionRange(start, end);
    const event = new Event('beforeinput', { cancelable: true });
    Object.assign(event, { inputType, data });
    assert.equal(phone.dispatchEvent(event), false);
  };
  const paste = (text) => {
    phone.setSelectionRange(0, phone.value.length);
    const event = new Event('paste', { cancelable: true });
    event.clipboardData = { getData: () => text };
    assert.equal(phone.dispatchEvent(event), false);
  };
  edit(0, 0, 'insertText', '8');
  assert.equal(phone.value, '+7 (');
  assert.equal(error.hidden, true);
  edit(4, 4, 'insertText', '4');
  assert.equal(error.textContent, 'После +7 введите 9.');
  edit(4, 5, 'insertText', '9');
  assert.equal(error.hidden, true);
  assert.equal(readLeadPhone(phone, error, consent), null);
  assert.equal(error.textContent, 'Введите номер телефона полностью.');

  for (const number of ['89123456789', '+7 (912) 345-67-89', '9123456789']) {
    paste(number);
    assert.equal(phone.value, '+7 (912) 345-67-89');
    assert.equal(phone.selectionStart, 18);
  }
  edit(5, 5, 'insertText', '0');
  assert.equal(phone.value, '+7 (912) 345-67-89');
  edit(8, 8, 'deleteContentBackward');
  assert.equal(phone.value, '+7 (913) 456-78-9');
  assert.equal(phone.selectionStart, 6);
  edit(7, 7, 'deleteContentForward');
  assert.equal(phone.value, '+7 (913) 567-89');
  edit(0, phone.value.length, 'deleteContentBackward');
  assert.equal(phone.value, '');
  assert.equal(error.hidden, true);
});
test('tariff and router callbacks keep the submission on error and restore the generic dialog on reopen', async t => {
  const previous = Object.fromEntries(['document','Element','location','fetch','window'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor] of Object.entries(previous)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
  const document=node(),dialog=node(),form=node(),phone=node(),question=node(),consent=node(),submit=node(),label=node(),error=node(),phoneError=node(),spinner=node(),audience=node(),title=node(),icon=node(),iconImage=node(),success=node(),successButton=node(),support=node(),trigger=node();
  trigger.trigger=true; trigger.dataset={callbackTariffSlug:'internet-500',callbackTariffName:'Интернет 500',callbackCitySlug:'kazan',callbackCityName:'Казань'};
  const context=node(),intro=node(),successCopy=node();
  intro.textContent='Оставьте номер телефона.';
  successCopy.textContent='Специалист позвонит на указанный номер и ответит на вопросы';
  question.placeholder='Например: можно ли подключить интернет и ТВ?';
  form.nodes.set('[data-callback-context]',context);
  const questionError=node();
  form.nodes.set('[data-question-error]',questionError);
  form.nodes.set('[data-callback-intro]',intro);
  dialog.nodes.set('[data-callback-success-copy]',successCopy);
  const newButton=node(),existingButton=node();newButton.dataset.callbackMode='new';existingButton.dataset.callbackMode='existing';
  audience.querySelectorAll=()=>[newButton,existingButton];
  document.referrer='';document.nodes.set('[data-callback-dialog]',dialog);document.nodes.set('[data-callback-trigger]',trigger);
  dialog.dataset={apiUrl:'https://local-fixture.invalid/api/v1',siteSlug:'domru-site',citySlug:'',successIcon:'/success.svg',callIcon:'/call.svg',supportIcon:'/support.svg'};
  form.dataset.consentVersion='lead-form-v1-2026-09-22';form.elements={phone,comment:question,consent,website:node()};
  form.reset=()=>{phone.value='';question.value='';consent.checked=false;};
  for(const [selector,value] of [['[data-callback-form]',form],['[data-callback-audience]',audience],['[data-callback-support]',support],['[data-callback-success]',success],['[data-callback-success] button',successButton],['#callback-title',title],['[data-callback-icon]',icon]])dialog.nodes.set(selector,value);
  for(const [selector,value] of [['[type=submit]',submit],['[data-callback-submit-label]',label],['[data-callback-error]',error],['[data-callback-phone-error]',phoneError],['[data-callback-spinner]',spinner]])form.nodes.set(selector,value);
  icon.nodes.set('img',iconImage);error.hidden=phoneError.hidden=spinner.hidden=success.hidden=support.hidden=true;
  const goals = [];
  globalThis.window = { __siteMetrika: { counterId: 321, events: ['tariff_connect_click','lead_form_open','lead_phone_completed','lead_created'], pageType: 'CITY_HOME', path: '/kazan' }, ym: (...args) => goals.push(args[2]) };
  const requests=[];
  Object.assign(globalThis,{document,Element:Node,location:{href:'https://local-fixture.invalid/'},fetch:async (_url,options)=>{
    requests.push(JSON.parse(options.body));
    const ok = requests.length % 2 === 0;
    return { ok, json: async () => ok ? {id:'saved-consultation'} : {message:'Временный сбой'} };
  }});
  initializeCallbackDialog();
  const open=()=>{const event=new Event('click',{cancelable:true});Object.defineProperty(event,'target',{value:trigger});document.dispatchEvent(event);};
  const send=async()=>{form.dispatchEvent(new Event('submit',{cancelable:true}));await new Promise(resolve=>setImmediate(resolve));};
  open();assert.equal(context.hidden,false);assert.match(context.textContent,/Интернет 500.*Казань/);phone.value='+7 (999) 123-45-67';phone.dispatchEvent(new Event('input'));question.value='Нужна консультация';consent.checked=true;consent.dispatchEvent(new Event('change'));
  assert.equal(submit.disabled,false);
  existingButton.dispatchEvent(new Event('click'));await send();assert.equal(requests.length,0);assert.equal(support.hidden,false);assert.equal(form.hidden,true);
  newButton.dispatchEvent(new Event('click'));assert.equal(consent.checked,true);assert.equal(question.value,'Нужна консультация');
  const fullQuestion='Я'.repeat(499)+'🙂';
  question.value=fullQuestion+'!';
  question.dispatchEvent(new Event('input'));
  await send();
  assert.equal(requests.length,0);
  assert.equal(document.activeElement,question);
  assert.equal(question.value,fullQuestion+'!');
  assert.match(questionError.textContent,/500/);
  assert.equal(question.getAttribute('aria-invalid'),'true');
  question.value=fullQuestion;
  question.dispatchEvent(new Event('input'));
  assert.equal(questionError.hidden,true);
  assert.equal(question.getAttribute('aria-invalid'),'false');
  await send();assert.equal(error.hidden,false);assert.equal(document.activeElement,error);assert.equal(label.textContent,'Попробовать ещё раз');assert.equal(consent.checked,true);assert.equal(phone.disabled,false);
  assert.deepEqual(goals, ['tariff_connect_click','lead_form_open','lead_phone_completed']);
  assert.equal(requests[0].comment,fullQuestion);
  await send();assert.equal(requests.length,2);assert.equal(requests[0].submissionKey,requests[1].submissionKey);assert.equal(requests[0].phone,requests[1].phone);assert.equal(requests[0].citySlug,'kazan');assert.equal(requests[0].tariffSlug,'internet-500');assert.equal(requests[0].configuration,undefined);assert.equal(requests[0].reasonCode,'callback_consultation');assert.equal(requests[0].consentAccepted,true);assert.equal(requests[0].addressCheckId,undefined);assert.equal(success.hidden,false);
  assert.equal(goals.filter(id => id === 'lead_created').length, 1);
  dialog.close();trigger.dataset={};open();assert.equal(context.hidden,true);assert.equal(context.textContent,'');assert.equal(label.textContent,'Заказать звонок');assert.equal(phone.value,'');assert.equal(consent.checked,false);assert.equal(submit.disabled,false);assert.equal(success.hidden,true);assert.equal(form.hidden,false);assert.equal(title.textContent,'Заказать звонок');

  dialog.close();
  trigger.dataset={callbackRouterName:'Wave Mesh Plus AX3000'};
  open();
  assert.equal(document.activeElement,title);
  assert.equal(title.textContent,'Консультация по роутеру');
  assert.equal(audience.hidden,true);
  assert.equal(context.hidden,false);
  assert.match(context.textContent,/Wave Mesh Plus AX3000/);
  assert.equal(label.textContent,'Оставить заявку');
  assert.match(intro.textContent,/условиях покупки/);
  assert.match(question.placeholder,/роутер/);
  existingButton.dispatchEvent(new Event('click'));
  assert.equal(form.hidden,false);
  phone.value='+7 (999) 123-45-67';
  phone.dispatchEvent(new Event('input'));
  assert.equal(submit.disabled,false);
  await send();
  assert.equal(requests.length, 2);
  assert.equal(document.activeElement, consent);
  consent.checked=true;
  consent.dispatchEvent(new Event('change'));
  await send();
  assert.equal(label.textContent,'Попробовать ещё раз');
  await send();
  assert.equal(requests.length,4);
  for (const field of ['submissionKey','phone','comment','consentVersion','consentAccepted','reasonCode']) {
    assert.equal(requests[2][field],requests[3][field],field);
  }
  assert.equal(requests[3].reasonCode,'callback_consultation');
  assert.equal(requests[3].consentAccepted,true);
  assert.equal(requests[3].tariffSlug,undefined);
  assert.equal(requests[3].citySlug,undefined);
  assert.doesNotMatch(JSON.stringify(requests[3]),/Wave Mesh Plus AX3000/);
  assert.equal(success.hidden,false);
  assert.match(successCopy.textContent,/условиях покупки роутера/);
  dialog.close();
  assert.equal(document.activeElement,trigger);
  trigger.dataset={};
  open();
  assert.equal(audience.hidden,false);
  assert.equal(context.hidden,true);
  assert.equal(title.textContent,'Заказать звонок');
  assert.equal(intro.textContent,'Оставьте номер телефона.');
  assert.equal(question.placeholder,'Например: можно ли подключить интернет и ТВ?');
  assert.doesNotMatch(successCopy.textContent,/роутера/);

  const tariffPath='/kazan/internet-500', cityPath='/kazan', origin='https://local-fixture.invalid';
  document.body=node();
  initializeMetrikaLinks();
  const details=node();
  details.href=origin+tariffPath;
  details.dataset.metrikaTariff='internet-500';
  details.placement='[data-collection-card]';
  const events=['tariff_details_click','tariff_connect_click','lead_form_open','lead_phone_completed','lead_created'];
  const sharedTail=['lead_form_open','lead_phone_completed','lead_created'];
  const visits=[
    {name:'list to detail',path:cityPath,details:true,tariff:true,placement:'[data-tariff-quote-panel]',source:'configurator',steps:[cityPath,'tariff_details_click',tariffPath,'tariff_connect_click',...sharedTail]},
    {name:'list to form',path:cityPath,tariff:true,placement:'[data-collection-card]',source:'tariff_card',steps:[cityPath,'tariff_connect_click',...sharedTail]},
    {name:'detail from search',path:tariffPath,tariff:true,placement:'[data-tariff-fixed-quote]',source:'sticky_panel',steps:[tariffPath,'tariff_connect_click',...sharedTail]},
    {name:'header callback',path:cityPath,placement:'[data-site-header]',source:'header',steps:[cityPath,...sharedTail]},
    {name:'footer callback',path:cityPath,placement:'[data-general-home-footer]',source:'footer',steps:[cityPath,...sharedTail]},
  ];
  for (const visit of visits) {
    dialog.close();
    const steps=[], goals=[];
    const navigate=path=>{
      globalThis.location={href:origin+path,origin};
      globalThis.window={ym(_id,method,value,params){
        assert.notEqual(method,'hit','init already tracks the page view');
        if(method==='init')steps.push(new URL(value.url).pathname);
        if(method==='reachGoal'){steps.push(value);goals.push({name:value,params});}
      }};
      runInNewContext(metrikaBootstrap({counterId:653,events},{pageType:path===cityPath?'CITY_HOME':'CITY_TARIFF_DETAIL',path}),{
        window,location,URL,document:{createElement:()=>({}),head:{appendChild(){}}},setTimeout(){},
      });
    };
    navigate(visit.path);
    if(visit.details){
      const click=new Event('click');Object.defineProperty(click,'target',{value:details});document.dispatchEvent(click);
      navigate(tariffPath);
    }
    trigger.dataset=visit.tariff?{callbackTariffSlug:'internet-500',callbackTariffName:'Интернет 500'}:{};
    trigger.placement=visit.placement;
    globalThis.fetch=async()=>({ok:true,json:async()=>({id:'receipt-'+visit.name})});
    open();phone.value='79991234567';phone.dispatchEvent(new Event('input'));
    consent.checked=true;consent.dispatchEvent(new Event('change'));
    await send();
    assert.deepEqual(steps,visit.steps,visit.name);
    for (const goal of goals.filter(g=>sharedTail.includes(g.name))) {
      assert.equal(goal.params.placement,visit.source,visit.name);
      assert.equal(goal.params.tariff_slug,visit.tariff?'internet-500':undefined,visit.name);
    }
  }
});
