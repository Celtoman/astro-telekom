import { useEffect, useState } from "react"
import { requestJson } from "../lib/admin-api.mjs"
import { Button } from "./ui/button"
import { Badge } from "./ui/badge"

import type { FundsNotice } from "../../../api/src/integration-policy"

export type IncidentGroup={notice?:FundsNotice|null;id:string;directions:string[];level:string;openedAt:string}
const labels:Record<string,string>={
  tarifnik:"Соединение с Тарифником",delivery:"Передача заявок",coverage:"Проверка покрытия",contract:"Проверка договора",
  statistics:"Статистика DaData",balance:"Баланс DaData",funds:"Остаток и лимиты DaData",phone:"Проверка телефона",suggest:"Подсказки адреса",
  telegram:"Отправка в Telegram","telegram-process":"Процесс Telegram",retention:"Срок хранения заявок",
  "receipt-conflict":"Расхождение подтверждений","phone-unverified":"Номер требует проверки",
}
export const critical=(item:IncidentGroup)=>["critical","empty"].includes(item.level)
export function serviceFor(key:string){
  if(["statistics","balance","funds","phone","suggest"].includes(key))return "dadata"
  if(key.startsWith("telegram"))return "telegram"
  if(key==="retention")return "leads"
  return "tarifnik"
}
export function elapsed(from:string,now:number) {
  const mins=Math.max(0,Math.floor((now-Date.parse(from))/60000))
  if(!mins)return "меньше минуты"
  return [mins>=1440?Math.floor(mins/1440)+" дн.":"",mins>=60?Math.floor(mins/60)%24+" ч":"",mins%60+" мин"].filter(Boolean).join(" ")
}
export function AlertRows({items,now}:{items:IncidentGroup[];now:number}){
  return <ul className="grid min-w-0 gap-2 text-sm">{items.map(item=>{
    const service=serviceFor(item.directions[0])
    return <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Badge variant={critical(item)?"destructive":"warning"}>{critical(item)?"Критично":"Внимание"}</Badge>
      <a className="font-medium underline underline-offset-4" href={service==="leads"?"/leads":"/integrations/"+service+"?tab=incidents"}>
        {item.notice?.title||item.directions.map(k=>labels[k]||"Региональный профиль").join(" и ")}</a>
      {item.notice && <span>{item.notice.detail}</span>}
      <span>С {new Date(item.openedAt).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"})} МСК · {elapsed(item.openedAt,now)}</span>
    </li>
  })}</ul>
}

export function IntegrationAlerts({apiUrl}:{apiUrl:string}){
  const [items,setItems]=useState<IncidentGroup[]>([])
  const [failed,setFailed]=useState(false)
  const [dismissed,dismiss]=useState("")
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    let current=true,sequence=0
    const refresh=async()=>{
      if(document.hidden)return
      const version=++sequence
      try {
        const next=await requestJson<{items:IncidentGroup[]}>(apiUrl,"/admin/integration-alerts")
        if(!Array.isArray(next.items))throw new Error()
        if(current&&version===sequence){setItems(next.items);setFailed(false);setNow(Date.now())}
      }catch{if(current&&version===sequence)setFailed(true)}
    }
    void refresh()
    const timer=setInterval(refresh,30000)
    window.addEventListener("focus",refresh)
    document.addEventListener("visibilitychange",refresh)
    return ()=>{current=false;clearInterval(timer);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh)}
  },[apiUrl])
  const urgent=items.filter(critical)
  const signature=urgent.map(i=>[i.id,i.level,i.notice?.reason,...i.directions].join("/")).sort().join(",")
  const folded=dismissed===signature
  if(!items.length&&!failed)return null
  return <div role="status" className="grid gap-2 border-b bg-muted/40 px-4 py-2 text-sm sm:px-6">
    <div className="flex flex-wrap items-center gap-2">
      <a className="flex flex-wrap items-center gap-2 font-medium hover:underline" href="/integrations">Интеграции
        {!!urgent.length&&<Badge variant="destructive">Критические · {urgent.length}</Badge>}
        {items.length>urgent.length&&<Badge variant="warning">Предупреждения · {items.length-urgent.length}</Badge>}
      </a>
      {failed&&<span>Не удалось обновить состояние сервисов.{items.length?" Показаны последние данные.":""}</span>}
      {!!urgent.length&&<Button size="sm" className="sm:ml-auto" variant="ghost" aria-expanded={!folded} onClick={()=>dismiss(folded?"":signature)}>{folded?"Развернуть":"Свернуть"}</Button>}
    </div>
    {!folded&&<AlertRows items={urgent} now={now}/>}
  </div>
}
