import { useEffect, useRef, useState } from "react"
import { requestJson } from "../lib/admin-api.mjs"
import { Button } from "./ui/button"

type Watch={revision:number;blocked:boolean;restarting:boolean;failures?:number;checked?:number}
type Binding={mode:string;generation:string;owner:string;bot:string;at:number;until:number}
const modes:Record<string,string>={pending:"Ожидает одобрения",approved:"Ожидает проверки",testing:"Тестирование",verified:"Связь подтверждена",blocked:"Доступ запрещён",reset:"Ожидает привязки"}
const labels:Record<string,string>={approve:"Одобрить запрос",test:"Отправить тест без данных клиента",reset:"Сбросить привязку",block:"Запретить доступ",unblock:"Снять запрет"}
export function TelegramAccess({apiUrl}:{apiUrl:string}){
  const [watch,setWatch]=useState<Watch>()
  const [restart,setRestart]=useState<number>()
  const [auth,setAuth]=useState<Binding|null>()
  const [choice,choose]=useState<{action:string;generation:string}|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const latest=useRef(0)
  async function load(){
    const seq=++latest.current
    try {
      const result=await requestJson<{binding:Binding|null;watch:Watch}>(apiUrl,"/admin/telegram")
      if(seq!==latest.current)return
      setWatch(result.watch);setAuth(result.binding);setError("")
      choose(old=>old?.generation===result.binding?.generation?old:null)
    } catch { if(seq===latest.current){setWatch(undefined);setAuth(undefined);choose(null);setError("Нет связи с сервером.")} }
  }
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void load()}
    refresh();const timer=setInterval(refresh,30000);window.addEventListener("focus",refresh)
    return ()=>{++latest.current;clearInterval(timer);window.removeEventListener("focus",refresh)}
  },[apiUrl])
  async function apply(){
    if(!choice||busy)return
    setBusy(true);++latest.current
    try {
      await requestJson(apiUrl,"/admin/telegram/"+choice.action,{method:"POST",body:{confirmed:true,generation:choice.generation}})
      choose(null);await load()
    } catch {await load();setError("Не удалось подтвердить действие. Проверьте текущее состояние.")}
    finally {setBusy(false)}
  }
  if(watch?.blocked)return <div className="space-y-2" role="status">
    <strong>Автоматический запуск остановлен</strong>
    <p>Три сбоя за 15 минут. Проверьте настройки и прокси перед перезапуском.</p>
    {watch.restarting?<p>Ожидаем ответа наблюдателя</p>:restart===undefined?
      <Button onClick={()=>setRestart(watch.revision)}>Разрешить запуск</Button>:
      <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={async()=>{
        setBusy(true)
        try {await requestJson(apiUrl,"/admin/telegram/restart",{method:"POST",body:{confirmed:true,revision:restart}});await load()}
        catch {setError("Проверьте состояние наблюдателя и повторите.")}
        finally {setBusy(false);setRestart(undefined)}
      }}>Подтвердить запуск</Button><Button variant="outline" onClick={()=>setRestart(undefined)}>Отмена</Button></div>}
    {error&&<p role="alert">{error}</p>}</div>
  if(!auth)return <p role="status">{error||(auth===null?"Подключение не настроено. Отправьте /start в личном чате с ботом.":"Запрашиваем состояние…")}</p>
  const expired=!!auth.until&&auth.until<=Date.now()
  const actions=auth.mode==="blocked"?["unblock"]:[
    ...(auth.mode==="pending"&&!expired?["approve"]:[]),
    ...(["approved","testing"].includes(auth.mode)?["test"]:[]),"reset","block"]
  return <div className="grid gap-3">
    <strong>{expired?"Срок подтверждения истёк":modes[auth.mode]}</strong>
    <p>Владелец · {auth.owner} · Бот · {auth.bot}</p>
    <p>{new Date(auth.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})} МСК</p>
    {error&&<p role="alert">{error}</p>}
    {choice?<div className="flex flex-wrap items-center gap-2">
      <span>{labels[choice.action]}?</span>
      <Button disabled={busy} onClick={()=>void apply()}>Подтвердить</Button>
      <Button variant="outline" disabled={busy} onClick={()=>choose(null)}>Назад</Button>
    </div>:<div className="flex flex-wrap gap-2">{actions.map(action=><Button variant="outline" key={action}
      onClick={()=>choose({action,generation:auth.generation})}>{labels[action]}</Button>)}</div>}
  </div>
}
