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
    w.dataLayer=w.dataLayer||[];
    var pageUrl=new URL(settings.path,location.origin);
    var referrer='';
    try{
      var current=new URL(location.href);
      for(var key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','yclid']){
        var value=current.searchParams.get(key);
        if(value && /^[a-z0-9а-яё_. -]{1,128}$/i.test(value) && !/(?:^|[^0-9])[78][0-9]{10}(?:$|[^0-9])/.test(value)){
          pageUrl.searchParams.set(key,value);
        }
      }
    }catch{}
    try{
      var source=new URL(d.referrer);
      if(source.protocol==='https:'||source.protocol==='http:')referrer=source.origin+'/';
    }catch{}
    w.ym(settings.counterId,'init',{clickmap:true,ecommerce:"dataLayer",referrer:referrer,url:pageUrl.href,accurateTrackBounce:true,trackLinks:true,webvisor:false});
    var src='https://mc.yandex.ru/metrika/tag.js';
    for(var j=0;d.scripts && j<d.scripts.length;j++)if(d.scripts[j].src===src)return;
    var s=d.createElement('script');s.async=true;s.src=src;
    s.onerror=function(){pending.a.length=0;settings.failed=true};
    setTimeout(function(){if(w.ym===pending)pending.a.length=0},30000);
    d.head.appendChild(s);
  })(window,document,${settings});`;
}
