import { useEffect, useRef, useState } from "react"
import { TelegramAccess } from "./TelegramAccess"
import { ArrowRight, CheckCircle2, CircleAlert, CircleDashed, RefreshCw } from "lucide-react"
import { readSiteSettings, requestJson } from "../lib/admin-api.mjs"
import { AdminShell } from "./AdminShell"
import type { Administrator } from "./AdminWorkspaceContext"
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { useUnsavedChanges } from "./useUnsavedChanges"
import type { Settings } from "../../../api/src/integration-policy"

type Signal={level:string;checked?:number;lastSuccess?:number;until?:number;failures?:number}
type Overview={
  settings:Settings;revision:number;checkedAt:number;capabilities:{tarifnik:boolean;dadata:boolean}
  signals:Record<string,Signal>;mode?:string;next?:number;processing:boolean;transfer:boolean
  latest?:string;groups:{groupOutcome:string;_count:number;_min:{createdAt:string}}[]
  incidents:{id:string;direction:string;level:string;openedAt:string;closedAt?:string}[]
  profiles:{city?:string;count:number}[]
  usage:{balance:number|null;used:number|null;remaining:number|null;days:number|null;hours:number|null;
    week:{count:number;days:number|null};month:{count:number;days:number|null;noSpend:boolean};
    level:string;balanceAt:string|null;statisticsAt:string|null}
}
const tabs:Record<string,string[]>={
  tarifnik:["Обзор","Очередь","Профили","Инциденты","Настройки"],
  dadata:["Обзор","Расходы","Инциденты","Настройки"],
  telegram:["Обзор","Уведомления","Доступ","Инциденты","Настройки"],
}
const names:Record<string,string>={tarifnik:"Тарифник",dadata:"DaData",telegram:"Telegram","telegram-process":"Процесс и приём команд",metrika:"Яндекс Метрика",
  suggest:"Подсказки адреса",phone:"Проверка телефона",balance:"Баланс",statistics:"Статистика",funds:"Остаток и лимиты",
  coverage:"Покрытие",contract:"Договор",delivery:"Передача заявок"}
const methods:Record<string,string[]>={tarifnik:["tarifnik","coverage","contract","delivery"],dadata:["suggest","phone","statistics","balance","funds"],telegram:["telegram-process","telegram"]}
const labels:Record<string,string>={ok:"Работает",critical:"Недоступно",warning:"Требует внимания",empty:"Лимит исчерпан",
  low:"Низкий запас",restored:"Соединение восстановлено. Ждём реального обращения",connected:"Соединение установлено",
  stale:"Нет свежих данных",paused:"Приостановлено",config:"Проверьте настройки",recovering:"Восстанавливается",open:"Передача разрешена"}
const time=(v?:string|number|null)=>v?new Date(v).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"}):"Нет данных"
const fmt=(n:number|null,unit="")=>n==null?"н/д":n.toLocaleString("ru-RU",{maximumFractionDigits:2})+unit
const endpoint=(id:string)=>"/admin/sites/"+encodeURIComponent(id)+"/integrations/"
const level=(data:Overview,key:string)=>{
  const items=methods[key]?.map(m=>data.signals[m]?.level)
  return ["critical","empty","config","low","warning","restored","paused"].find(x=>items?.includes(x))
    || data.signals[key]?.level || (items?.every(x=>x==="ok")?"ok":"")
}
function SignalLabel({status,empty="Нет данных"}:{status?:string;empty?:string}) {
  const fine=status==="ok", issue=status && ["critical","config","warning","low","empty","paused"].includes(status)
  const Icon=fine?CheckCircle2:issue?CircleAlert:CircleDashed
  return <span className={"inline-flex items-center gap-1.5 text-sm "+(fine?"text-emerald-700":issue?["critical","empty"].includes(status!)?"text-red-700":"text-amber-700":"text-muted-foreground")}>
    <Icon className="size-4 shrink-0" aria-hidden />{labels[status||""]||empty}
  </span>
}
const titleFor=(m:string)=>m.startsWith("profile:")?"Региональный профиль":names[m]||"Сервис"
export function IntegrationApp({apiUrl}:{apiUrl:string}) {
  const part=window.location.pathname.split("/")[2]||""
  const [user,setUser]=useState<Administrator|null>(null)
  const [site,setSite]=useState("")
  const [data,setData]=useState<Overview|null>(null)
  const [tab,setTab]=useState("Обзор")
  const [draft,setDraft]=useState<Settings|null>(null)
  const [revision,setRevision]=useState(0)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [notice,setNotice]=useState("")
  const [confirm,setConfirm]=useState(false)
  const generation=useRef(0)
  useUnsavedChanges(!!draft)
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
      if(seq===generation.current){setError(caught instanceof Error?caught.message:"Нет связи с API");setData(null)}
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
  function edit(patch:Partial<Settings>){
    if(!draft)setRevision(state.revision)
    setDraft({...prefs,...patch});setNotice("");setConfirm(false)
  }
  async function act(save=false){
    if(busy||!data)return
    if(save&&!confirm&&((!prefs.first&&state.settings.first)||(!prefs.sound&&state.settings.sound)||prefs.pauseUntil!==state.settings.pauseUntil)){
      setConfirm(true);return
    }
    setBusy(true);setNotice("")
    try{
      await requestJson(apiUrl,endpoint(site)+(save?"settings":"check/"+part),{
        method:save?"PATCH":"POST",body:save?{revision,settings:prefs,confirmed:confirm}:{}
      })
      if(save){setDraft(null);setConfirm(false)}
      setNotice(save?"Настройки сохранены":"Проверка завершена")
      await load()
    }catch(e){setNotice(e instanceof Error?e.message:"Не удалось выполнить действие");await load()}
    finally{setBusy(false)}
  }
  const incidents=data.incidents.filter(x=>methods[part]?.includes(x.direction)||(part==="tarifnik"&&x.direction.startsWith("profile:")))
  const u=data.usage
  const queues=[["pending","Проверяем","processing","checking"],["ready","Ожидают отправки","processing","delivery_pending"],["review","Требуют решения","review","manual"],["reconcile","Нужна сверка","review","unknown_delivery"]]
  const monitor=part==="dadata"||part==="tarifnik"?part:null
  const panel=(name:string,children:React.ReactNode)=><Card><CardHeader><CardTitle>{name}</CardTitle></CardHeader><CardContent className="grid gap-4 text-sm">{children}</CardContent></Card>
  const summary=(rows:string[][])=><dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{rows.map(([k,v])=><div key={k} className="min-w-0 rounded-xl border bg-card p-4"><dt className="text-sm text-muted-foreground">{k}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{v}</dd></div>)}</dl>
  const buttons=<div className="flex flex-wrap items-center gap-2">
    {confirm&&<span role="alert">Подтвердите изменение режима уведомлений.</span>}
    {draft&&revision!==data.revision&&<span role="alert">Настройки уже изменились. Отмените правки, чтобы увидеть новую версию.</span>}
    <Button disabled={!draft||busy||revision!==data.revision} onClick={()=>void act(true)}>{confirm?"Подтвердить изменение":"Сохранить"}</Button>
    <Button variant="outline" disabled={busy||!draft} onClick={()=>{setDraft(null);setConfirm(false)}}>Отменить</Button>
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
      {!part&&<div className="grid gap-4 md:grid-cols-2">{["tarifnik","dadata","telegram","metrika"].map((key,i)=>
        <a key={key} href={"/integrations/"+key} className="rounded-xl border bg-card p-5 shadow-sm hover:border-primary focus-visible:ring-2">
          <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">{names[key]}</h2><ArrowRight className="size-4"/></div>
          {key!=="metrika"&&<SignalLabel status={level(data,key)} empty={key==="telegram"?"Не настроен":"Нет данных"}/>}
          <p className="mt-2 text-sm text-muted-foreground">{["Последняя передача · "+time(data.latest),"Баланс · "+fmt(u.balance," ₽"),"Доставка уведомлений и доступ владельца","Счётчик, цели и публикация настроек"][i]}</p>
        </a>)}</div>}
      {part&&<nav aria-label="Разделы интеграции" className="flex flex-wrap gap-1 border-b pb-2">{tabs[part]?.map(t=>
        <Button key={t} variant={tab===t?"secondary":"ghost"} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}{t==="Инциденты"&&incidents.length?" · "+incidents.length:""}</Button>)}</nav>}
      {part==="tarifnik"&&["Обзор","Очередь"].includes(tab)&&<>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{queues.map(([key,title,outcome,reason])=>{
          const group=data.groups.find(g=>g.groupOutcome===key)
          return <a key={key} className="rounded-xl border bg-card p-4 hover:border-primary" href={"/leads?outcome="+outcome+"&outcomeReason="+reason+"&scope=queue"}>
            <p className="text-sm text-muted-foreground">{title}</p><p className="text-2xl font-semibold">{group?._count??0}</p>
            {group&&<p className="mt-1 text-xs text-muted-foreground">С {time(group._min.createdAt)}</p>}</a>
        })}</div>
        {panel("Передача заявок",<><p>Последняя успешная передача · {time(data.latest)}</p>
          <p>{!data.transfer?"Передача v2 выключена":labels[data.mode||""]||"Нет данных о состоянии канала"}</p>
          {!!data.next&&<p>Следующая попытка · {time(data.next)}</p>}</>)}
      </>}
      {part==="tarifnik"&&tab==="Профили"&&panel("Региональные профили",data.profiles.length?data.profiles.map((p,i)=><p key={i}>{p.city||"Город не указан"} · {p.count}</p>):"Нет заявок с отсутствующим профилем.")}
      {part==="tarifnik"&&tab==="Настройки"&&panel("Режим обработки",<>
        <p>Проверки v2 · {data.processing?"включены":"выключены"}</p><p>Плановая проверка соединения · {data.capabilities.tarifnik?"до одного раза в час":"выключена"}</p>
        <p>Проверка соединения не подтверждает работу API. Её результат сам по себе не останавливает передачу.</p></>)}
      {part==="dadata"&&["Обзор","Расходы"].includes(tab)&&<>
        {summary([["Баланс",fmt(u.balance," ₽")],["Запас",u.month.noSpend?"Нет расхода":fmt(u.days," дн.")],["Подсказок сегодня",fmt(u.used)],["Осталось подсказок",fmt(u.remaining)]])}
        {panel("Расходы и прогноз",<>
          <p>Баланс · {time(u.balanceAt)}. Статистика · {time(u.statisticsAt)}</p>
          {(!u.balanceAt||Date.now()-Date.parse(u.balanceAt)>7200000)&&<p>Свежего баланса нет. Показатели не влияют на приём заявок.</p>}
          <p>Запас по расходу за 7 дней · {fmt(u.week.days," дн.")} · за 30 дней · {fmt(u.month.days," дн.")}</p>
          <p>{u.month.count<3?"Для прогноза нужны трое полных суток.":u.month.count<30?"Предварительная оценка по доступной истории.":"Для предупреждений используем меньший из двух прогнозов."}</p>
          <p>Запас подсказок при текущей скорости · {fmt(u.hours," ч")}</p></>)}
      </>}
      {tab==="Обзор"&&part&&panel("Состояние сервисов",methods[part].map(key=><div key={key} className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 last:border-0">
        <div><p className="font-medium">{key==="tarifnik"?"Соединение":names[key]}</p>
          <p className="text-muted-foreground">Последний успех · {time(data.signals[key]?.lastSuccess)}</p></div>
        <SignalLabel status={data.signals[key]?.level} empty={key==="telegram"?"Не настроен":"Нет данных"}/></div>))}
      {tab==="Инциденты"&&panel("История инцидентов",incidents.length?incidents.map(x=>
        <div className="flex flex-wrap justify-between gap-2 border-b pb-3" key={x.id}><div>
          <p className="font-medium">{titleFor(x.direction)}</p><p>{time(x.openedAt)} — {x.closedAt?time(x.closedAt):"сейчас"}</p></div>
          <SignalLabel status={x.closedAt?"ok":x.level}/></div>):"Инцидентов не зарегистрировано.")}
      {part==="dadata"&&tab==="Настройки"&&panel("Пороги предупреждений",<>
        <p>Укажите значения для трёх уровней от предупреждения до критического.</p>
        {(["money","reserve","usage"] as const).map((key,i)=><fieldset key={key} className="grid grid-cols-3 gap-3">
          <legend className="mb-2 font-medium">{["Остаток, ₽","Запас, дней","Использовано подсказок, %"][i]}</legend>
          {prefs[key].map((v,j)=><label key={j} className="grid gap-1">{["Внимание","Мало","Критично"][j]}
            <Input type="number" min={1} value={v||""} onChange={e=>edit({[key]:prefs[key].map((n,k)=>j===k?Number(e.target.value):n)})}/></label>)}</fieldset>)}
        {buttons}</>)}
      {part==="telegram"&&tab==="Доступ"&&panel("Владелец",<>
        <TelegramAccess apiUrl={apiUrl}/>
        <p>Только личный чат владельца. Доступ проверяется по числовому Telegram ID.</p>
        <p>После отзыва доступа новые данные не выдаются. Уже отправленные сообщения сохраняются в чате.</p></>)}
      {part==="telegram"&&tab==="Настройки"&&panel("Пауза уведомлений",<>
        <p>{prefs.pauseUntil===253402214400000?"До ручного возобновления":prefs.pauseUntil>Date.now()?"До "+time(prefs.pauseUntil)+" МСК":"Уведомления не приостановлены"}</p>
        <p>Во время паузы остаются обязательные решения и критические предупреждения.</p>
        <div className="flex flex-wrap gap-2">{[1,3,6,12,24,72,168].map(h=><Button variant="outline" key={h}
          onClick={()=>edit({pauseUntil:Date.now()+h*3600000})}>{h<24?h+" ч":h/24+" дн."}</Button>)}
          <Button variant="outline" onClick={()=>edit({pauseUntil:253402214400000})}>До возобновления</Button>
          <Button variant="outline" onClick={()=>edit({pauseUntil:0})}>Возобновить</Button></div>
        <label>До даты и времени по Москве<Input type="datetime-local" onChange={event=>{
          const when=Date.parse(event.target.value+":00+03:00")
          if(Number.isFinite(when)&&when>Date.now())edit({pauseUntil:when})
        }}/></label>
        {buttons}</>)}
      {part==="telegram"&&tab==="Уведомления"&&panel("Уведомления и напоминания",<>
        {(["sound","night","nightCritical","nightBalance"] as const).map((key,i)=><label key={key} className="flex min-h-10 items-center gap-2">
          <input type="checkbox" checked={prefs[key]} onChange={e=>edit({[key]:e.target.checked})}/>
          {["Звук уведомлений","Ночной режим по Москве","Критические сбои ночью","Критический остаток DaData ночью"][i]}</label>)}
        <fieldset className="grid gap-1">
          <legend className="mb-1 font-medium">Звук по категориям</legend>
          {(["accepted","decision","blocked","duplicate","reminder","technical","recovery"] as const).map((key,i)=>
            <label key={key} className="flex min-h-10 items-center gap-2"><input type="checkbox" checked={prefs.sounds?.[key]??false}
              disabled={!prefs.sound} onChange={e=>edit({sounds:{...prefs.sounds,[key]:e.target.checked}})}/>
              {["Успешные передачи","Обязательные решения","Блокировки","Дубли","Напоминания","Технические проблемы","Восстановление"][i]}</label>)}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">{(["nightStart","nightEnd"] as const).map((key,i)=>
          <label key={key}>{i?"До":"С"}<Input type="time" value={prefs[key]} onChange={e=>edit({[key]:e.target.value})}/></label>)}
          {(["first","repeat"] as const).map((key,i)=><label key={key} className="grid gap-1">{i?"Повтор":"Первое напоминание"}
            <select className="h-10 rounded-md border bg-background px-2" value={prefs[key]} onChange={e=>edit({[key]:Number(e.target.value)})}>
              {(i?[0,15,30,60,120,180,360]:[0,5,10,15,30,45,60]).map(n=><option key={n} value={n}>{n?n+" мин":"Выключено"}</option>)}
            </select></label>)}</div>{buttons}</>)}
    </div>
  </AdminShell>
}
