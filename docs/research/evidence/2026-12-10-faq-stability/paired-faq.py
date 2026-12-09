"""Read-only paired FAQ QA for published directories or existing loopback origins."""
import argparse
import contextlib
import csv
import gzip
import hashlib
import json
import mimetypes
import re
import statistics
import threading
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright


OBSERVER = """(() => {
  const box = window.faqQA = {shifts: [], frames: [], mutation: [], phase: 'cold'};
  new PerformanceObserver(entries => {
    for (const e of entries.getEntries()) box.shifts.push({
      ms:e.startTime, value:e.value, input:e.hadRecentInput, lastInputMs:e.lastInputTime, phase:box.phase,
      nodes:e.sources?.map(s => String(s.node?.className || s.node?.nodeName || ''))
    });
  }).observe({type:'layout-shift',buffered:true});
  new MutationObserver(records => {
    for(const r of records) if(r.target.closest('.faq-index')) box.mutation.push({
      t:performance.now(), attribute:r.attributeName, opened:r.target.open, phase:box.phase
    });
  }).observe(document,{subtree:true,attributes:true,attributeFilter:['open','hidden']});
  window.readFaq = () => {
    const nav=document.querySelector('.faq-index'),topics=document.querySelector('.faq-topics');
    if(!nav||!topics) return null;
    const visible=n=>!!(n.checkVisibility?.() && n.getBoundingClientRect().width && n.getBoundingClientRect().height);
    const links=[...nav.querySelectorAll('a[href^="#"]')].filter(visible);
    const summary=[...nav.querySelectorAll('summary,button[aria-expanded]')].find(visible);
    return {linkCount:links.length, disclosureVisible:!!summary, navHeight:Math.round(nav.getBoundingClientRect().height),
            topicsTop:Math.round(topics.getBoundingClientRect().top+scrollY), width:innerWidth};
  };
  function sample(t) {
    const g=window.readFaq();
    if(g) box.frames.push({t,...g});
    const paint=performance.getEntriesByName('first-contentful-paint')[0];
    if(!paint || !g || t<paint.startTime+200) requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
})();"""


def cls(entries):
    start = None
    last = -10000
    total = peak = 0
    for event in entries:
        if event["input"]:
            continue
        t = event["ms"]
        if start is None or t-last >= 1000 or t-start >= 5000:
            start, total = t, 0
        total += event["value"]
        peak = max(peak, total)
        last = t
    return round(peak, 7)


class BuildServer:
    def __init__(self, source):
        self.server = None
        if source.startswith('http://'):
            u=urlsplit(source)
            if u.hostname not in ['127.0.0.1','localhost'] or u.path not in ('','/') or u.query or u.fragment or u.username:
                raise ValueError('Expected bare loopback origin')
            self.origin=source.rstrip('/')
            self.document_hash=None
            return
        root=Path(source).resolve(strict=True)
        doc=root/'faq/index.html'
        if not doc.is_file(): raise ValueError('Missing faq/index.html at '+str(root))
        raw=doc.read_bytes()
        self.document_hash=hashlib.sha256(raw).hexdigest()
        ids=set(re.findall(rb'/__publication_assets/([a-f0-9]{64})/',raw))
        if len(ids)>1:raise ValueError('Mixed publication references')
        prefix='/__publication_assets/'+next(iter(ids)).decode()+'/' if ids else None
        @lru_cache(maxsize=256)
        def body(path):
            mime=mimetypes.guess_type(str(path))[0] or 'application/octet-stream'
            zipped=mime.startswith('text/') or path.suffix in {'.svg','.js','.json','.xml'}
            b=path.read_bytes()
            return gzip.compress(b,compresslevel=5,mtime=0) if zipped else b,mime,zipped
        class Handler(BaseHTTPRequestHandler):
            def do_GET(handler):
                route=unquote(urlsplit(handler.path).path)
                if prefix and route.startswith(prefix):route=route[len(prefix):]
                path=(root/route.lstrip('/')).resolve()
                if not path.is_relative_to(root):return handler.send_error(403)
                if path.is_dir():path=path/'index.html'
                if not path.is_file():return handler.send_error(404)
                data,mime,zipped=body(path)
                handler.send_response(200)
                handler.send_header('Content-Type',mime)
                handler.send_header('Content-Length',str(len(data)))
                if zipped:handler.send_header('Content-Encoding','gzip')
                handler.end_headers()
                with contextlib.suppress(ConnectionAbortedError,ConnectionResetError,BrokenPipeError):
                    handler.wfile.write(data)
            def log_message(self,*args):pass
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.origin='http://127.0.0.1:'+str(self.server.server_port)

    def close(self):
        if self.server:self.server.shutdown();self.server.server_close()


def open_page(context,origin,fragment=''):
    p=context.new_page()
    p.set_default_timeout(5000)
    p.add_init_script(OBSERVER)
    session=context.new_cdp_session(p)
    session.send('Network.enable')
    session.send('Network.setCacheDisabled',{'cacheDisabled':True})
    session.send('Network.emulateNetworkConditions',{'offline':False,'latency':150,'downloadThroughput':200000,'uploadThroughput':93750})
    session.send('Emulation.setCPUThrottlingRate',{'rate':4})
    failures=[]
    p.on('response', lambda r: failures.append([urlsplit(r.url).path,r.status]) if r.status>=400 and urlsplit(r.url).path.endswith(('.js','.css','.woff2','.html')) else None)
    response=p.goto(origin+'/faq'+fragment,wait_until='load',timeout=45000)
    if response is None or response.status!=200:raise ValueError('FAQ response is not 200')
    # Leave initial navigation free of automation evaluations and user activation.
    p.wait_for_timeout(1250)
    return p,failures


def nav_links(p):return p.locator('.faq-index a[href^="#"]:visible')


def measured(p):
    data=p.evaluate("""() => ({
      s:window.faqQA.shifts, m:window.faqQA.mutation, frames:window.faqQA.frames,
      fcp:performance.getEntriesByName('first-contentful-paint')[0].startTime,
      stable:window.readFaq(),groups:[...document.querySelectorAll('.faq-topic[id]')].map(e=>[e.id,e.querySelector('h2')?.textContent]),
      questions:[...document.querySelectorAll('.faq-question[id]')].map(e=>[e.id,e.querySelector('summary')?.textContent]),
      sources:[...document.styleSheets].filter(s=>s.href).map(s=>new URL(s.href).origin),
      outside:performance.getEntriesByType('resource').map(e=>new URL(e.name).hostname).filter(h=>h && h!=='127.0.0.1' && h!=='localhost')
    })""")
    # rAF callbacks run before presentation. Keep both observations bracketing the reported FCP.
    fcp=data['fcp']
    prev=[f for f in data['frames'] if f['t'] <= fcp]
    after=[f for f in data['frames'] if f['t'] >= fcp]
    data['frameBeforeFcp']=prev[-1] if prev else None
    data['frameAfterFcp']=after[0] if after else None
    data['cls']=cls(data['s'])
    return data


def functional(p,context,origin,width):
    result={}
    mobile=width<=620
    p.evaluate("window.faqQA.phase='keyboard'")
    if mobile:
        control=p.locator('.faq-index summary:visible,.faq-index button[aria-expanded]:visible').first
        p.evaluate("window.faqQA.phase='tap'")
        control.tap()
        nav_links(p).first.wait_for(state='visible')
        result['opensWithTap']=True
        control.tap()
        p.wait_for_function("window.readFaq().linkCount===0")
        p.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        result['closesWithTap']=True
        result['tapShifts']=p.evaluate("window.faqQA.shifts.filter(s=>s.phase==='tap')")
        result['tapClsWithoutRecentInput']=cls(result['tapShifts'])
        p.evaluate("window.faqQA.phase='keyboard'")
        control.focus()
        p.keyboard.press('Shift+Tab')
        p.keyboard.press('Tab')
        result['triggerByTab']=control.evaluate('e=>e===document.activeElement')
        p.keyboard.press('Enter')
        nav_links(p).first.wait_for(state='visible')
        result['opensWithEnter']=True
        p.keyboard.press('Space')
        p.wait_for_function("window.readFaq().linkCount===0")
        result['closesWithSpace']=True
        p.keyboard.press('Enter')
        nav_links(p).first.wait_for(state='visible')
        p.keyboard.press('Tab')
    else:
        first=nav_links(p).first
        first.focus()
        p.keyboard.press('Shift+Tab');p.keyboard.press('Tab')
    active=p.locator('.faq-index a:focus')
    result['navByTab']=active.count()==1
    if not result['navByTab']:return result
    href=active.get_attribute('href')
    p.keyboard.press('Enter')
    p.wait_for_function("target=>location.hash===target",arg=href)
    result['anchorTarget']=p.evaluate("target=>!!document.getElementById(target.slice(1))",href)
    result['focusOnTarget']=p.evaluate("target=>document.activeElement===document.getElementById(target.slice(1))",href)
    if mobile:result['closedAfterChoice']=p.evaluate("window.readFaq().linkCount===0")
    result['interactiveShifts']=p.evaluate("window.faqQA.shifts.filter(s=>s.phase==='keyboard')")
    result['keyClsWithoutRecentInput']=cls(result['interactiveShifts'])
    d=p.locator('.faq-question:not([open])').first
    ident=d.get_attribute('id')
    d=p.locator('#'+ident)
    d.locator('summary').focus()
    p.keyboard.press('Enter')
    result['questionKeyboardOpen']=d.evaluate('e=>e.open')
    p.keyboard.press('Space')
    result['questionKeyboardClose']=not d.evaluate('e=>e.open')
    p.evaluate("window.faqQA.phase='resize'")
    sizes=([621,620] if mobile else [620,621])
    result['resize']=[]
    for w in sizes:
        p.set_viewport_size({'width':w,'height':844})
        p.wait_for_function("w=>window.innerWidth===w && (window.readFaq().linkCount>0)===(w>620)",arg=w)
        result['resize'].append(p.evaluate('window.readFaq()'))
    dp,missing=open_page(context,origin,'#'+ident)
    result['directHashOpens']=dp.locator('#'+ident).evaluate('e=>e.open')
    result['directHashInViewport']=dp.locator('#'+ident).evaluate('e=>{const r=e.getBoundingClientRect();return r.top<innerHeight && r.bottom>0}')
    result['deepLinkMissing']=missing
    dp.close()
    return result


def scriptless(browser,origin,width,dpr):
    cx=browser.new_context(viewport={'width':width,'height':844},device_scale_factor=dpr,is_mobile=width<1440,has_touch=width<1440,java_script_enabled=False)
    try:
        p=cx.new_page()
        response=p.goto(origin+'/faq',wait_until='load',timeout=45000)
        if response is None or response.status!=200:raise ValueError('Scriptless page unavailable')
        nav=p.locator('.faq-index')
        count=nav_links(p).count()
        data={'visibleLinks':count,'navHeight':nav.bounding_box()['height'],'mobileNativeWorks':None}
        if width<=620:
            control=nav.locator('summary:visible,button[aria-expanded]:visible').first
            if control.count():
                control.focus();p.keyboard.press('Enter')
                data['mobileNativeWorks']=bool(nav_links(p).count())!=bool(count)
        return data
    finally:
        cx.close()


def main():
    parser=__import__('argparse').ArgumentParser(description=__doc__)
    parser.add_argument('--baseline',required=True)
    parser.add_argument('--candidate')
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--widths',nargs='+',type=int,default=[390,620,621,1440])
    parser.add_argument('--runs',type=int,default=3)
    parser.add_argument('--skip-functional',action='store_true')
    a=parser.parse_args()
    a.output.parent.mkdir(exist_ok=True,parents=True)
    servers={'baseline':BuildServer(a.baseline)}
    if a.candidate:servers['candidate']=BuildServer(a.candidate)
    report={'documents':{k:v.document_hash for k,v in servers.items()},'results':[],'setup':{'latencyMs':150,'downloadBytesPerSec':200000,'uploadBytesPerSec':93750,'cpuSlowdown':4,'cache':'disabled','height':844}}
    checks=[]
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True)
            report['browser']=browser.version
            for i in range(a.runs):
                phases=list(servers) if i%2==0 else list(reversed(servers))
                for w in a.widths:
                    for phase in phases:
                        srv=servers[phase];dpr=3 if w==390 else 2 if w<1440 else 1
                        cx=browser.new_context(viewport={'width':w,'height':844},device_scale_factor=dpr,is_mobile=w<1440,has_touch=w<1440)
                        row={'variant':phase,'round':i+1,'width':w,'dpr':dpr}
                        try:
                            p,broken=open_page(cx,srv.origin)
                            data=measured(p);row.update(cold=data,missing=broken)
                            if i==0 and not a.skip_functional:
                                row['scriptless']=scriptless(browser,srv.origin,w,dpr)
                                if phase=='candidate' and (bool(row['scriptless']['visibleLinks'])!=(w>620) or (w<=620 and not row['scriptless']['mobileNativeWorks'])):checks.append((phase,w,'initial scriptless layout or keyboard unavailable'))
                                row['functional']=functional(p,cx,srv.origin,w)
                            if broken or data['outside']:checks.append((phase,w,'missing or foreign resources'))
                            if phase=='candidate':
                                expect=w>620
                                for key in ['stable','frameBeforeFcp','frameAfterFcp']:
                                    frame=data[key]
                                    if frame is None and key=='frameBeforeFcp': continue
                                    if not frame or bool(frame['linkCount'])!=expect:checks.append((phase,w,'geometry '+key))
                                if data['cls']>0.01:checks.append((phase,w,'cold CLS > 0.01'))
                            f=row.get('functional',{})
                            if any(value is False for key,value in f.items() if key!='focusOnTarget' or w<=620) or f.get('deepLinkMissing'):
                                checks.append((phase,w,'functional assertion'))
                            print(phase,w,i+1,data['cls'],data['stable']['linkCount'],flush=True)
                        except Exception as e:
                            row['error']=str(e)[:700];checks.append((phase,w,row['error']))
                            print('FAIL',phase,w,row['error'],flush=True)
                        finally:
                            cx.close();report['results'].append(row)
                            report['failures']=checks
                            a.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
            browser.close()
        if 'candidate' in servers:
            for w in a.widths:
                pair=[r.get('cold',{}) for r in report['results'] if r['round']==1 and r['width']==w]
                if len(pair)!=2 or any(pair[0].get(k)!=pair[1].get(k) for k in ('groups','questions')):
                    checks.append(('pair',w,'FAQ content mismatch'))
        report['failures']=checks
        a.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        if checks:raise SystemExit(1)
    finally:
        for s in servers.values():s.close()


if __name__=='__main__':main()
