from pathlib import Path
import argparse
import json
import os
import statistics
from playwright.sync_api import sync_playwright

OBSERVER = """() => {
  performance.setResourceTimingBufferSize(2000);
  window.pagePaint = {lcp: null, element: null, cls: 0};
  new PerformanceObserver(list => {
    const e = list.getEntries().at(-1);
    window.pagePaint.lcp = e.startTime;
    window.pagePaint.element = e.element?.tagName;
    window.pagePaint.lcpClass = String(e.element?.className || '');
    window.pagePaint.lcpResource = e.url ? new URL(e.url).pathname : null;
  }).observe({type:'largest-contentful-paint', buffered:true});
  let start = 0, last = -Infinity, score = 0;
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      if (e.startTime - last >= 1000 || e.startTime - start >= 5000) {
        start = e.startTime;
        score = 0;
      }
      last = e.startTime;
      score += e.value;
      window.pagePaint.cls = Math.max(window.pagePaint.cls, score);
    }
  }).observe({type:'layout-shift', buffered:true});
}"""

def run(browser, url, credentials, width, dpr, *, mobile=True, after_load=None):
    context = browser.new_context(viewport={"width":width,"height":844}, device_scale_factor=dpr,
                                  is_mobile=mobile, http_credentials=credentials)
    try:
        page = context.new_page()
        page.add_init_script(f"({OBSERVER})()")
        session = context.new_cdp_session(page)
        session.send("Network.enable")
        session.send("Network.setCacheDisabled", {"cacheDisabled":True})
        session.send("Network.emulateNetworkConditions", {"offline":False,"latency":150,"downloadThroughput":200000,"uploadThroughput":93750})
        session.send("Emulation.setCPUThrottlingRate", {"rate":4})
        trace = []
        session.on("Tracing.dataCollected", lambda data: trace.extend(data["value"]))
        session.send("Tracing.start", {"categories":"devtools.timeline,blink.user_timing","transferMode":"ReportEvents"})
        response = page.goto(url, wait_until="load",timeout=120000)
        if response is None or response.status != 200: raise RuntimeError(f"HTTP {response.status if response else 'unknown'}")
        page.wait_for_timeout(1250)
        data = page.evaluate("""() => ({
            traceReadMs: performance.mark('qa-measure-read').startTime,
            ...window.pagePaint, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
            nodes: document.querySelectorAll('*').length,
            ttfbMs: performance.getEntriesByType('navigation')[0].responseStart,
            lastCssMs: Math.max(0, ...performance.getEntriesByType('resource').filter(e=>e.name.split('?')[0].endsWith('.css')).map(e=>e.responseEnd)),
            htmlBytes: performance.getEntriesByType('navigation')[0].encodedBodySize,
            cssBytes: performance.getEntriesByType('resource').filter(e=>e.name.split('?')[0].endsWith('.css')).reduce((n,e)=>n+e.encodedBodySize,0),
            images: performance.getEntriesByType('resource').filter(e=>e.initiatorType==='img').map(e=>({path:new URL(e.name).pathname,body:e.encodedBodySize,transfer:e.transferSize})),
            selected: [...document.images].filter(e=>e.complete && e.naturalWidth && e.currentSrc).map(e=>({path:new URL(e.currentSrc).pathname,width:Math.round(e.getBoundingClientRect().width)}))
        })""")
        done = []
        session.once("Tracing.tracingComplete", lambda _: done.append(True))
        session.send("Tracing.end")
        for _ in range(150):
            if done: break
            page.wait_for_timeout(100)
        if not done: raise RuntimeError("Trace incomplete")
        data["timeline"] = {name: {"count":len(times),"maxMs":max(times,default=0),"totalMs":round(sum(times),2)}
            for name in ("ParseHTML","Layout","UpdateLayoutTree") for times in [[e["dur"]/1000 for e in trace if e.get("name")==name and "dur" in e]]}
        if data.get("lcp") is None: raise RuntimeError("LCP unavailable")
        mark = next((e for e in trace if e.get('name') == 'qa-measure-read'), None)
        if mark:
            nav = mark['ts'] - data['traceReadMs'] * 1000
            cutoff = nav + data['lcp'] * 1000
            data['mainThreadToLcp'] = {}
            for name in ('ParseHTML', 'Layout', 'UpdateLayoutTree'):
                durations = [max(0, min(e['ts'] + e['dur'], cutoff) - max(e['ts'], nav)) / 1000
                             for e in trace if e.get('name') == name and 'dur' in e
                             and e.get('pid') == mark['pid'] and e.get('tid') == mark['tid']
                             and e['ts'] < cutoff and e['ts'] + e['dur'] > nav]
                data['mainThreadToLcp'][name] = {'count':len(durations), 'maxMs':round(max(durations,default=0),2),
                                                'totalMs':round(sum(durations),2)}
        data.pop('traceReadMs')
        if after_load:
            data.update(after_load(page))
        return data
    finally:
        context.close()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("origin")
    parser.add_argument("output",type=Path)
    parser.add_argument("--width",type=int,default=390)
    parser.add_argument("--dpr",type=float,default=3)
    parser.add_argument("--runs",type=int,default=3)
    args=parser.parse_args()
    origin=args.origin.rstrip("/")
    credentials=None
    if os.getenv("BASIC_AUTH_USERNAME"):
        credentials={"origin":origin,"username":os.environ["BASIC_AUTH_USERNAME"],"password":os.environ["BASIC_AUTH_PASSWORD"]}
    report={"origin":origin,"width":args.width,"dpr":args.dpr,"cpu":4,"latencyMs":150,"downloadBytesPerSec":200000,"routes":{}}
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        report["browser"]=browser.version
        for route in ["/","/kazan"]:
            runs=[]
            for _ in range(args.runs):
                runs.append(run(browser,origin+route,credentials,args.width,args.dpr))
            report["routes"][route]={"runs":runs,"medianLcpMs":statistics.median(r["lcp"] for r in runs)}
            args.output.parent.mkdir(exist_ok=True,parents=True)
            args.output.write_text(json.dumps(report,indent=2),encoding="utf-8")
        browser.close()

if __name__=="__main__":
    main()
