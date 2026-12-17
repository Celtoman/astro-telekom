import { AlertRows, elapsed, serviceFor, type IncidentGroup } from "./IntegrationAlerts"
import { transferLabels } from "../../../api/src/lead-journal-labels"
import { Clock3, RotateCcw, ScanSearch, Send } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { TelegramAccess } from "./TelegramAccess"
import { ArrowRight, CheckCircle2, CircleAlert, CircleDashed, RefreshCw } from "lucide-react"
import { readSiteSettings, requestJson } from "../lib/admin-api.mjs"
import { AdminShell } from "./AdminShell"
import type { Administrator } from "./AdminWorkspaceContext"
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card"
import { Button } from "./ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table"
import { Input } from "./ui/input"
import { useUnsavedChanges } from "./useUnsavedChanges"
import type { Settings, FundsNotice } from "../../../api/src/integration-policy"

type Signal={level:string;checked?:number;lastSuccess?:number;until?:number;failures?:number}
type Overview={
  telegramDelivery?:{binding:string;enabled:boolean}
  settings:Settings;revision:number;checkedAt:number;capabilities:{tarifnik:boolean;dadata:boolean}
  signals:Record<string,Signal>;mode?:string;next?:number;processing:boolean;transfer:boolean
  latest?:string;alerts:IncidentGroup[]
  transfers:Record<keyof typeof transferLabels,number>&{waitingAt:string|null;reconcileAt:string|null}
  tasks:{reference:string;groupOutcome:string;createdAt:string}[]
  events:{reference:string;type:string;outcome:string;createdAt:string}[]
  incidents:{id:string;direction:string;level:string;openedAt:string;closedAt?:string}[]
  profiles:{city?:string;count:number}[]
  usage:{notice?:FundsNotice|null;balance:number|null;used:number|null;remaining:number|null;days:number|null;hours:number|null;
    week:{count:number;days:number|null};month:{count:number;days:number|null;noSpend:boolean};
    level:string;balanceAt:string|null;statisticsAt:string|null}
}
const tabs:Record<string,string[]>={
  tarifnik:["Обзор","Очередь","Профили","Инциденты","Настройки"],
  dadata:["Обзор","Расходы","Инциденты","Настройки"],
  telegram:["Обзор","Уведомления","Доступ","Инциденты","Настройки"],
}
const tabKeys:Record<string,string>={"Обзор":"overview","Очередь":"queue","Профили":"profiles","Инциденты":"incidents","Настройки":"settings","Расходы":"usage","Уведомления":"notifications","Доступ":"access"}
const eventLabels:Record<string,string>={RECEIPT_CONFLICT:"Расхождение подтверждений",LATE_API_RECEIPT:"Позднее подтверждение",DELIVERY_RECONCILIATION:"Сверка передачи",QUEUE_AGE:"Повторная проверка"}
const eventTitle=(e:Overview["events"][number])=>eventLabels[e.type]||(e.type==="CHANNEL"?(e.outcome==="PAUSED"?"Передача приостановлена":"Передача возобновлена"):e.outcome==="accepted"?"Заявка принята":"Передача не подтверждена")
const journal=(reference:string)=>"/leads?scope=queue&reference="+encodeURIComponent(reference)
const names:Record<string,string>={tarifnik:"Тарифник",dadata:"DaData",telegram:"Telegram","receipt-conflict":"Расхождение подтверждений","phone-unverified":"Номер требует проверки","telegram-card":"Доставка отдельных карточек","telegram-process":"Процесс и приём команд",metrika:"Яндекс Метрика",
  suggest:"Подсказки адреса",phone:"Проверка телефона",balance:"Баланс",statistics:"Статистика",funds:"Остаток и лимиты",
  coverage:"Покрытие",contract:"Договор",delivery:"Передача заявок"}
const methods:Record<string,string[]>={tarifnik:["tarifnik","coverage","contract","delivery"],dadata:["suggest","phone","statistics","balance","funds"],telegram:["telegram-process","telegram","telegram-card"]}
const labels:Record<string,string>={ok:"Работает",critical:"Недоступно",warning:"Требует внимания",empty:"Лимит исчерпан",
  low:"Низкий запас",restored:"Соединение восстановлено. Ждём реального обращения",connected:"Соединение установлено",
  stale:"Нет свежих данных",paused:"Приостановлено",config:"Проверьте настройки",recovering:"Восстанавливается",open:"Передача разрешена"}
const time=(v?:string|number|null)=>v?new Date(v).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"}):"Нет данных"
const fmt=(n:number|null,unit="")=>n==null?"н/д":n.toLocaleString("ru-RU",{maximumFractionDigits:2})+unit
const endpoint=(id:string)=>"/admin/sites/"+encodeURIComponent(id)+"/integrations/"
const bindingText=(data:Overview)=>{
  const mode=data.telegramDelivery?.binding
  if(!mode)return "Нет данных о привязке"
  if(mode==="verified")return "Чат подтверждён"
  if(mode==="blocked")return "Доступ запрещён"
  return mode==="none"||mode==="reset"?"Чат не привязан":"Ожидает подтверждения"
}
const deliveryText=(data:Overview)=>!data.telegramDelivery?"Нет данных об отправке"
  :!data.telegramDelivery.enabled?"Автоматическая отправка выключена"
  :data.telegramDelivery.binding!=="verified"?"Отправка приостановлена до подтверждения чата"
  :data.settings.pauseUntil>data.checkedAt?"Уведомления на паузе":"Автоматическая отправка включена"
const level=(data:Overview,key:string)=>{
  const items=[...(methods[key]?.map(m=>data.signals[m]?.level)||[]),...data.alerts.filter(i=>serviceFor(i.directions[0])===key).map(i=>i.level)]
  return ["critical","empty","config","low","warning","restored","paused"].find(x=>items?.includes(x))
    || (items.includes("stale")?"stale":data.signals[key]?.level) || (items.length&&items.every(x=>x==="ok")?"ok":"")
}
function SignalLabel({status,empty="Нет данных",text}:{status?:string;empty?:string;text?:string}) {
  const fine=status==="ok", issue=status && ["critical","config","warning","low","empty","paused","restored"].includes(status)
  const Icon=fine?CheckCircle2:issue?CircleAlert:CircleDashed
  return <span className={"inline-flex items-center gap-1.5 text-sm "+(fine?"text-success":issue?["critical","empty"].includes(status!)?"text-destructive":"text-warning":"text-muted-foreground")}>
    <Icon className="size-4 shrink-0" aria-hidden />{text||labels[status||""]||empty}
  </span>
}
const titleFor=(m:string)=>m.startsWith("profile:")?"Региональный профиль":names[m]||"Сервис"
const queueKinds=["wait","retry","reconcile"] as const
function TransferQueue({apiUrl,data}:{apiUrl:string;data:Overview}){
  const search=new URLSearchParams(location.search)
  const selected=queueKinds.find(key=>key===search.get("queue"))||queueKinds.find(key=>data.transfers[key])||"wait"
  type Row={reference:string;cityName?:string;createdAt:string;nextAt?:string}
  const [rows,setRows]=useState<Row[]|null>(null)
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    let current=true
    const day=(offset:number)=>new Date(data.checkedAt+10800000-offset*86400000).toISOString().slice(0,10)
    const params=new URLSearchParams({from:day(365),to:day(0),sort:"asc",transfer:selected,limit:"10"})
    requestJson<{items:Row[]}>(apiUrl,"/crm/leads?"+params).then(result=>{
      if(current){setRows(result.items);setFailed(false)}
    }).catch(()=>{if(current){setRows(null);setFailed(true)}})
    return ()=>{current=false}
  },[apiUrl,data.checkedAt,selected])
  return <>
    <nav aria-label="Выборка очереди" className="flex flex-wrap gap-2">
      {queueKinds.map(key=>{
        const target=new URLSearchParams(search)
        target.set("queue",key)
        return <Button key={key} asChild size="sm" variant={key===selected?"secondary":"outline"}>
          <a aria-current={key===selected?"page":undefined} href={"?"+target}>{transferLabels[key]} · {data.transfers[key]}</a>
        </Button>
      })}
    </nav>
    {failed?<p role="alert">Не удалось загрузить очередь. Обновите данные.</p>:!rows?<p role="status">Загружаем очередь…</p>:
      !rows.length?<p>В этой очереди заявок нет.</p>:<Table>
        <TableHeader><TableRow><TableHead>Заявка</TableHead><TableHead className="hidden sm:table-cell">Город</TableHead>
          <TableHead>Поступила</TableHead><TableHead className="hidden md:table-cell">Следующий шаг</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(row=><TableRow key={row.reference}>
          <TableCell><a className="font-medium underline" href={journal(row.reference)}>{row.reference}</a></TableCell>
          <TableCell className="hidden whitespace-normal sm:table-cell">{row.cityName||"Не указан"}</TableCell>
          <TableCell className="whitespace-normal">{time(row.createdAt)}</TableCell>
          <TableCell className="hidden md:table-cell">{selected==="reconcile"?"Сверить передачу":time(row.nextAt)}</TableCell>
        </TableRow>)}</TableBody>
      </Table>}
    <a className="inline-flex items-center gap-2 underline" href={"/leads?scope=queue&transfer="+selected}>Открыть выборку в журнале<ArrowRight className="size-4"/></a>
  </>
}

export function IntegrationApp({apiUrl}:{apiUrl:string}) {
  const part=window.location.pathname.split("/")[2]||""
  const [user,setUser]=useState<Administrator|null>(null)
  const [site,setSite]=useState("")
  const [data,setData]=useState<Overview|null>(null)
  const search=new URLSearchParams(location.search)
  const tab=tabs[part]?.find(t=>tabKeys[t]===search.get("tab"))||"Обзор"
  const tabUrl=(t:string)=>{
    const params=new URLSearchParams(search)
    params.set("tab",tabKeys[t])
    return location.pathname+"?"+params.toString()
  }
  const [draft,setDraft]=useState<Settings|null>(null)
  const [patch,setPatch]=useState<Record<string,unknown>>({})
  const [revision,setRevision]=useState(0)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [notice,setNotice]=useState("")
  const [confirm,setConfirm]=useState(false)
  const generation=useRef(0)
  useUnsavedChanges(!!draft||busy)
  async function load(){
    const seq=++generation.current
    try {
      const result=await readSiteSettings(apiUrl,(rows:{id:string;name:string;slug?:string}[])=>rows.find(s=>s.slug==="domru-site")??rows[0]??null,
        id=>requestJson<Overview>(apiUrl,endpoint(id)+"overview"))
      if(seq!==generation.current)return
      setUser(result.user)
      if(!result.current)throw new Error("Сайт не найден")
      setSite(result.current.site.id);setData(result.current.data);setError("")
    }catch(caught){
      if(seq===generation.current){setError(caught instanceof Error?caught.message:"Нет связи с API");setData(null);setDraft(null);setConfirm(false)}
    }
  }
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void load()}
    refresh()
    const timer=setInterval(refresh,30000)
    document.addEventListener("visibilitychange",refresh);window.addEventListener("focus",refresh)
    return ()=>{++generation.current;clearInterval(timer);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh)}
  },[apiUrl])
  const retry=<Button variant="outline" onClick={()=>void load()} disabled={busy}><RefreshCw className="size-4"/>Обновить</Button>
  const unavailable=<div className="grid justify-items-start gap-3 p-6" role="status">{error||"Загружаем состояние сервисов…"}{error&&retry}</div>
  if(!user)return unavailable
  if(!data)return <AdminShell user={user} apiUrl={apiUrl} active="integrations">{unavailable}</AdminShell>
  const state=data
  const prefs=draft||data.settings
  function cancel(){
    setDraft(null);setPatch({});setConfirm(false)
  }
  function edit(change:Partial<Settings>){
    if(busy)return
    if(!draft)setRevision(state.revision)
    const next={...prefs,...change}
    const field=Object.keys(change)[0]
    setPatch(field==="nightStart"||field==="nightEnd"?{nightStart:next.nightStart,nightEnd:next.nightEnd}:change)
    setDraft(next);setNotice("");setConfirm(false)
  }
  async function act(change?:Record<string,unknown>,confirmed=false){
    if(busy)return
    if(change&&!confirmed&&(change.first===0||change.sound===false||"pauseUntil" in change)){
      setPatch(change);setRevision(state.revision);setDraft({...state.settings,...change});setConfirm(true);return
    }
    setBusy(true);setNotice("")
    try{
      await requestJson(apiUrl,endpoint(site)+(change?"settings":"check/"+part),{
        method:change?"PATCH":"POST",body:change?{revision:draft?revision:state.revision,patch:change,confirmed}:{}
      })
      setNotice(change?"Настройка сохранена":"Проверка завершена")
    }catch(e){setNotice(e instanceof Error?e.message:"Не удалось выполнить действие")}
    finally{cancel();await load();setBusy(false)}
  }
  const u=data.usage
  // A real method failure takes priority over a simultaneous reserve warning.
  const fundsTitle=u.notice?.title || "Проверьте остаток DaData"
  const fundsLevel=data.signals.funds?.level
  const warnFunds=["critical","empty","low","warning"].includes(fundsLevel||"")
  const dadataSummary=warnFunds && level(data,"dadata")===fundsLevel
    && !methods.dadata.some(m=>m!=="funds" && ["critical","config"].includes(data.signals[m]?.level))
    ? fundsTitle : undefined
  const incidents=data.incidents.filter(x=>serviceFor(x.direction)===part)
  const openCount=data.alerts.filter(x=>serviceFor(x.directions[0])===part).length
  const monitor=part==="dadata"||part==="tarifnik"?part:null
  const panel=(name:string,children:React.ReactNode)=><Card><CardHeader><CardTitle>{name}</CardTitle></CardHeader><CardContent className="grid gap-4 text-sm">{children}</CardContent></Card>
  const summary=(rows:string[][])=><dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{rows.map(([k,v])=><div key={k} className="min-w-0 rounded-xl border bg-card p-4"><dt className="text-sm text-muted-foreground">{k}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{v}</dd></div>)}</dl>
  const locked=(key:string)=>busy||!!draft&&!(key in patch)
  const buttons = draft&&<div className="flex flex-wrap items-center gap-2">
    {confirm&&<span role="alert">{"pauseUntil" in patch?(prefs.pauseUntil===253402214400000?"Приостановить до ручного возобновления?":prefs.pauseUntil?"Приостановить до "+time(prefs.pauseUntil)+" МСК?":"Возобновить уведомления?"):"sound" in patch?"Отключить звук уведомлений?":"Отключить напоминания?"}</span>}
    {confirm&&revision!==data.revision&&<span role="alert">Настройки уже изменились. Отмените правки, чтобы увидеть новую версию.</span>}
    <Button disabled={!draft||busy||(confirm&&revision!==data.revision)} onClick={()=>void act(patch,confirm)}>{confirm?"Подтвердить изменение":"Сохранить"}</Button>
    <Button variant="outline" disabled={busy||!draft} onClick={cancel}>Отменить</Button>
  </div>
  return <AdminShell user={user} apiUrl={apiUrl} active="integrations">
    <div className="mx-auto grid w-full max-w-7xl min-w-0 gap-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><div>
        {part&&<a href="/integrations" className="text-sm text-muted-foreground hover:underline">Все интеграции</a>}
        <h1 className="text-2xl font-semibold tracking-tight">{names[part]||"Интеграции"}</h1>
        <p className="text-sm text-muted-foreground">Обновлено {time(data.checkedAt)} МСК</p>
      </div><div className="flex flex-wrap gap-2">{retry}
        {monitor&&data.capabilities[monitor]&&<Button disabled={busy} onClick={()=>void act()}>{part==="tarifnik"?"Проверить соединение":"Запросить баланс"}</Button>}
      </div></div>
      {notice&&<p role="status" className="text-sm">{notice}</p>}
      {!part&&!!data.alerts.length&&panel("Требуют внимания",<AlertRows items={data.alerts} now={data.checkedAt}/>)}
      {!part&&<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{["tarifnik","dadata","telegram","metrika"].map((key,i)=>
        <a key={key} href={"/integrations/"+key} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm hover:border-primary focus-visible:ring-2">
          <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">{names[key]}</h2><ArrowRight className="size-4"/></div>
          {key!=="metrika"&&<SignalLabel text={key==="dadata"?dadataSummary:undefined} status={level(data,key)} empty={key==="telegram"?bindingText(data):"Нет данных"}/>}
          <p className="mt-2 text-sm text-muted-foreground">{["Последняя передача · "+time(data.latest),"Баланс · "+fmt(u.balance," ₽"),deliveryText(data),"Счётчик, цели и публикация настроек"][i]}</p>
        </a>)}</div>}
      {part==="tarifnik"&&<>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {(Object.keys(transferLabels) as (keyof typeof transferLabels)[]).map((key,i)=>{
            const Icon=[Send,Clock3,RotateCcw,ScanSearch][i]
            return <a key={key} className="grid content-between gap-2 rounded-xl border bg-card p-3 hover:border-primary sm:p-4" href={"/leads?scope=queue&transfer="+key}>
              <span className="flex items-start justify-between gap-1 text-sm text-muted-foreground">{transferLabels[key]}<Icon className="hidden size-4 shrink-0 sm:block"/></span>
              <strong className="text-2xl tabular-nums">{fmt(data.transfers[key])}</strong>
            </a>
          })}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <span className="mr-auto">Последняя передача · {time(data.latest)}</span>
          <span>Ожидание отправки · {data.transfers.waitingAt?elapsed(data.transfers.waitingAt,data.checkedAt):"нет очереди"}</span>
          <span>Сверка · {data.transfers.reconcileAt?elapsed(data.transfers.reconcileAt,data.checkedAt):"нет очереди"}</span>
        </div>
      </>}
      {part&&<nav aria-label="Разделы интеграции" className="flex flex-wrap gap-1 border-b pb-2">{tabs[part]?.map(t=>
        <Button key={t} asChild variant={tab===t?"secondary":"ghost"}><a href={tabUrl(t)} aria-current={tab===t?"page":undefined}>{t}{t==="Инциденты"&&openCount?" · "+openCount:""}</a></Button>)}</nav>}
      {part==="tarifnik"&&tab==="Очередь"&&panel("Передача заявок",<>
        <p>{!data.transfer?"Передача отключена": labels[data.mode||""]||"Нет данных о состоянии канала"}</p>
        {!!data.next&&<p>Следующая попытка · {time(data.next)}</p>}
        <TransferQueue apiUrl={apiUrl} data={data}/>
      </>)}
      {part==="tarifnik"&&tab==="Профили"&&panel("Региональные профили",data.profiles.length?data.profiles.map((p,i)=><p key={i}>{p.city||"Город не указан"} · {p.count}</p>):"Нет заявок с отсутствующим профилем.")}
      {part==="tarifnik"&&tab==="Настройки"&&panel("Режим обработки",<>
        <p>Проверки заявок · {data.processing?"включены":"выключены"}</p><p>Плановая проверка соединения · {data.capabilities.tarifnik?"до одного раза в час":"выключена"}</p>
        <p>Проверка соединения не подтверждает работу API. Её результат сам по себе не останавливает передачу.</p></>)}
      {part==="dadata"&&["Обзор","Расходы"].includes(tab)&&<>
        {summary([["Баланс",fmt(u.balance," ₽")],["Запас",u.month.noSpend?"Нет расхода":fmt(u.days," дн.")],[(u.statisticsAt&&Math.floor((Date.parse(u.statisticsAt)+10800000)/86400000)===Math.floor((data.checkedAt+10800000)/86400000))?"Подсказок сегодня":"Подсказок на момент замера",fmt(u.used)],["Осталось подсказок",fmt(u.remaining)]])}
        {panel("Расходы и прогноз",<>
          {warnFunds && u.notice && <p className="font-medium">{fundsTitle} · {u.notice.detail}</p>}
          <p>Баланс · {time(u.balanceAt)}. Статистика · {time(u.statisticsAt)}</p>
          {(data.signals.statistics?.level==="stale"||!!data.signals.statistics?.failures||!u.statisticsAt||data.checkedAt-Date.parse(u.statisticsAt)>7200000)&&<p>Нет свежей статистики подсказок. Приём заявок продолжается.</p>}
          {(!u.balanceAt||!!data.signals.balance?.failures||data.checkedAt-Date.parse(u.balanceAt)>7200000)&&<p>Свежего баланса нет. Показатели не влияют на приём заявок.</p>}
          <p>Запас по расходу за 7 дней · {fmt(u.week.days," дн.")} · за 30 дней · {fmt(u.month.days," дн.")}</p>
          <p>{u.month.noSpend?"За полные дни расхода нет. Дату исчерпания не рассчитываем.":u.month.count<3?"Для прогноза нужны трое полных суток.":u.month.count<30?"Предварительная оценка по доступной истории.":"Для предупреждений используем меньший из двух прогнозов."}</p>
          <p>Запас подсказок при текущей скорости · {fmt(u.hours," ч")}</p></>)}
      </>}
      {tab==="Обзор"&&part&&<div className={part==="tarifnik"?"grid items-start gap-4 lg:grid-cols-2":"grid gap-4"}>
        <div className="grid gap-4">
          {part==="tarifnik"&&!!data.tasks.length&&panel("Требуют внимания",data.tasks.map(row=>
            <a key={row.reference} href={journal(row.reference)} className="flex flex-wrap justify-between gap-2 hover:underline">
              <strong>{row.reference} · {row.groupOutcome==="reconcile"?"Сверить передачу":"Принять решение"}</strong>{time(row.createdAt)}</a>))}
          {part==="telegram"&&panel("Личный чат",<>
            <p className="font-medium">{bindingText(data)}</p><p>{deliveryText(data)}</p>
            <a className="underline" href={tabUrl("Доступ")}>Управление доступом и отправкой</a>
          </>)}
          {panel("Состояние сервисов",methods[part].map(key=><div key={key} className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 last:border-0">
        <div><p className="font-medium">{key==="tarifnik"?"Соединение":key==="telegram"?"Доставка карточек":names[key]}</p>
          {key==="funds"?<p className="text-muted-foreground">{warnFunds && u.notice?u.notice.detail:"Проверено · "+time(data.signals.funds?.checked)}</p>:(key!=="telegram"||data.signals[key]?.lastSuccess)&&<p className="text-muted-foreground">Последний успех · {time(data.signals[key]?.lastSuccess)}</p>}</div>
        <SignalLabel text={key==="funds"&&warnFunds?fundsTitle:undefined} status={key==="suggest"&&u.remaining===0?"empty":data.signals[key]?.level} empty={key==="telegram"?"Пока нет данных о доставке":"Нет данных"}/></div>))}
          {part==="tarifnik"&&<p className="text-sm">{!data.transfer?"Передача отключена":labels[data.mode||""]||"Нет данных о состоянии канала"}</p>}
        </div>
        {part==="tarifnik"&&panel("Последние события",<>
          {!data.events.length&&<p>Событий пока нет.</p>}
          {data.events.map((row,i)=><a key={i} href={journal(row.reference)} className="grid gap-1 border-b pb-3 hover:underline">
            <strong>{eventTitle(row)} · {row.reference}</strong><span className="text-muted-foreground">{time(row.createdAt)}</span></a>)}
          <a className="underline" href={tabUrl("Инциденты")}>Открыть инциденты</a>
        </>)}
      </div>}
      {tab==="Инциденты"&&panel("История инцидентов",incidents.length?incidents.map(x=>
        <div className="flex flex-wrap justify-between gap-2 border-b pb-3" key={x.id}><div>
          <p className="font-medium">{titleFor(x.direction)}</p><p>{time(x.openedAt)} — {x.closedAt?time(x.closedAt):"сейчас"}</p></div>
          <SignalLabel text={!x.closedAt&&x.direction==="funds"?fundsTitle:undefined} status={x.closedAt?"ok":x.level}/></div>):"Инцидентов не зарегистрировано.")}
      {part==="dadata"&&tab==="Настройки"&&panel("Пороги предупреждений",<>
        <p>Укажите значения для трёх уровней от предупреждения до критического.</p>
        {(["money","reserve","usage"] as const).map((key,i)=><fieldset key={key} className="grid grid-cols-3 gap-3">
          <legend className="mb-2 font-medium">{["Остаток, ₽","Запас, дней","Использовано подсказок, %"][i]}</legend>
          {prefs[key].map((v,j)=><label key={j} className="grid gap-1">{["Внимание","Мало","Критично"][j]}
            <Input type="number" disabled={locked(key)} min={1} value={v||""} onChange={e=>edit({[key]:prefs[key].map((n,k)=>j===k?Number(e.target.value):n)})}/></label>)}</fieldset>)}
        {buttons}</>)}
      {part==="telegram"&&tab==="Доступ"&&panel("Владелец",<>
        <TelegramAccess apiUrl={apiUrl} onChange={()=>void load()}/>
        <p>Только личный чат владельца. Доступ проверяется по числовому Telegram ID.</p>
        <p>После отзыва доступа новые данные не выдаются. Уже отправленные сообщения сохраняются в чате.</p></>)}
      {part==="telegram"&&tab==="Настройки"&&panel("Пауза уведомлений",<>
        <p>{data.settings.pauseUntil===253402214400000?"До ручного возобновления":data.settings.pauseUntil>Date.now()?"До "+time(data.settings.pauseUntil)+" МСК":"Уведомления не приостановлены"}</p>
        <p>Во время паузы остаются обязательные решения и критические предупреждения.</p>
        <div className="flex flex-wrap gap-2">{[1,3,6,12,24,72,168].map(h=><Button variant="outline" key={h}
          disabled={busy||confirm} onClick={()=>void act({pauseUntil:Date.now()+h*3600000})}>{h<24?h+" ч":h/24+" дн."}</Button>)}
          <Button variant="outline" disabled={busy||confirm} onClick={()=>void act({pauseUntil:253402214400000})}>До возобновления</Button>
          <Button variant="outline" disabled={busy||confirm} onClick={()=>void act({pauseUntil:0})}>Возобновить</Button></div>
        <label>До даты и времени по Москве<Input disabled={busy||confirm} type="datetime-local" onChange={event=>{
          const when=Date.parse(event.target.value+":00+03:00")
          if(Number.isFinite(when)&&when>Date.now())edit({pauseUntil:when});else cancel()
        }}/></label>
        {buttons}
        <a className="underline" href="/leads?scope=queue&outcome=review">Открыть заявки, требующие решения</a></>)}
      {part==="telegram"&&tab==="Уведомления"&&panel("Уведомления и напоминания",<>
        {(["sound","night","nightCritical","nightBalance"] as const).map((key,i)=><label key={key} className="flex min-h-10 items-center gap-2">
          <input type="checkbox" disabled={busy||!!draft} checked={prefs[key]} onChange={e=>void act({[key]:e.target.checked})}/>
          {["Звук уведомлений","Ночной режим по Москве","Критические сбои ночью","Критический остаток DaData ночью"][i]}</label>)}
        <fieldset className="grid gap-1">
          <legend className="mb-1 font-medium">Звук по категориям</legend>
          {(["accepted","decision","blocked","duplicate","reminder","technical","recovery"] as const).map((key,i)=>
            <label key={key} className="flex min-h-10 items-center gap-2"><input type="checkbox" checked={prefs.sounds?.[key]??false}
              disabled={!prefs.sound||busy||!!draft} onChange={e=>void act({sounds:{[key]:e.target.checked}})}/>
              {["Успешные передачи","Обязательные решения","Блокировки","Дубли","Напоминания","Технические проблемы","Восстановление"][i]}</label>)}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">{(["nightStart","nightEnd"] as const).map((key,i)=>
          <label key={key}>{i?"До":"С"}<Input disabled={locked(key)} type="time" value={prefs[key]} onChange={e=>edit({[key]:e.target.value})}/></label>)}
          {(["first","repeat"] as const).map((key,i)=><label key={key} className="grid gap-1">{i?"Повтор":"Первое напоминание"}
            <select disabled={busy||!!draft} className="h-10 rounded-md border bg-background px-2" value={prefs[key]} onChange={e=>void act({[key]:Number(e.target.value)})}>
              {(i?[0,15,30,60,120,180,360]:[0,5,10,15,30,45,60]).map(n=><option key={n} value={n}>{n?n+" мин":"Выключено"}</option>)}
            </select></label>)}</div>{buttons}</>)}
    </div>
  </AdminShell>
}
