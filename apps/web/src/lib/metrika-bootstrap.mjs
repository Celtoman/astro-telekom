/** Only published settings may take precedence over the historical build-time ID. */
export function resolveMetrikaConfig(published, legacyId, eventIds) {
  const counterId = String(published === undefined ? legacyId || '' : published?.counterId || '');
  if (!/^[1-9]\d{0,14}$/.test(counterId) || (published !== undefined && !published?.enabled)) return null;
  const events = eventIds.filter(id => published === undefined || published.events?.[id] === true);
  return { counterId: Number(counterId), events };
}

export function metrikaBootstrap(config, page) {
  if (!config) return undefined;
  const settings = JSON.stringify({ ...config, ...page }).replace(/</g, '\\u003c');
  return `(function(w,d,settings){
    if(w.__siteMetrika)return;
    w.__siteMetrika=settings;
    var start=Date.now();
    function pending(){if(pending.a.length<65 && Date.now()-start<30000)pending.a.push(arguments)}
    pending.a=[];pending.l=start;
    w.ym=w.ym||pending;
    w.ym(settings.counterId,'init',{clickmap:true,trackLinks:false,accurateTrackBounce:true,webvisor:false,defer:true});
    var pageUrl=location.origin+settings.path;
    var referer='';
    try{if(d.referrer)referer=new URL(d.referrer).origin}catch{}
    w.ym(settings.counterId,'hit',pageUrl,{referer:referer});
    var s=d.createElement('script');s.async=true;s.src='https://mc.yandex.ru/metrika/tag.js';
    s.onerror=function(){pending.a.length=0;settings.failed=true};
    setTimeout(function(){if(w.ym===pending)pending.a.length=0},30000);
    d.head.appendChild(s);
  })(window,document,${settings});`;
}
