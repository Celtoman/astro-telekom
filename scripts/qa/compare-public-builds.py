"""Compare static builds with one gzip policy and independent cold browser contexts."""
import argparse
import functools
import gzip
import importlib.util
import json
import mimetypes
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright


spec = importlib.util.spec_from_file_location("measure", Path(__file__).with_name("measure-public-pages.py"))
measure = importlib.util.module_from_spec(spec)
spec.loader.exec_module(measure)

ASSETS = """() => {
  const pattern=/domru-logo|home-hero|home-connection-equipment|address-house|movix-devices|cinema-kinopoisk|cinema-start|hero-router/;
  const name = s => new URL(s, location.href).pathname.split('/').at(-1);
  const resources = performance.getEntriesByType('resource').filter(e =>
    e.name.startsWith(location.origin) && /\\.(png|webp|svg|jpe?g|avif)(?:[?#]|$)/i.test(e.name));
  return {
    imgBodyBytes: resources.reduce((s,e)=>s+e.encodedBodySize,0),
    imgTransferBytes: resources.reduce((s,e)=>s+e.transferSize,0),
    files: resources.filter(e=>pattern.test(name(e.name))).map(e=>[name(e.name),e.encodedBodySize,e.transferSize]),
    selected: [...new Set([...document.images].filter(el=>el.currentSrc && pattern.test(name(el.currentSrc)) && el.getBoundingClientRect().width>0)
      .map(el=>[name(el.currentSrc),Math.round(el.getBoundingClientRect().width),el.naturalWidth].join('|')))],
    missing: [...new Set([...document.images].filter(el=>el.currentSrc && el.complete && !el.naturalWidth)
      .map(el=>new URL(el.currentSrc,location.href).pathname))],
    overflow: Math.max(0,document.documentElement.scrollWidth-innerWidth)
  };
}"""


@functools.lru_cache(maxsize=384)
def payload(path, diagnostic):
    body = path.read_bytes()
    if diagnostic == 'picker' and path.suffix == '.html':
        options = list(re.finditer(rb'<li data-city-option [^>]+>.*?</li>', body, re.DOTALL))
        if len(options) < 200:
            raise ValueError('Expected the published full city picker')
        body = body[:options[5].start()] + body[options[-1].end():]
    if diagnostic == 'below-fold' and path.name.startswith('BaseLayout.') and path.suffix == '.css':
        body += (b'.general-home-composition > [data-home-block] ~ [data-home-block],'
                 b'.city-home-composition > [data-city-block] ~ [data-city-block]'
                 b'{content-visibility:auto;contain-intrinsic-size:auto 700px}')
    mime = mimetypes.guess_type(str(path))[0] or 'application/octet-stream'
    zipped = path.suffix in {'.html', '.css', '.js', '.svg', '.json'}
    return gzip.compress(body, compresslevel=6, mtime=0) if zipped else body, mime, zipped


def server(root, media, diagnostic=None):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            route = unquote(urlsplit(self.path).path).lstrip('/')
            source = media.parent if route.startswith('media/') and media else root
            path = (source / route).resolve()
            if not path.is_relative_to(source):
                self.send_error(404)
                return
            if path.is_dir():
                path = path / 'index.html'
            if not path.is_file():
                self.send_error(404)
                return
            body, mime, zipped = payload(path, diagnostic)
            self.send_response(200)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(body)))
            if zipped:
                self.send_header('Content-Encoding', 'gzip')
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def inspect(page, scroll, screenshot):
    initial = page.evaluate(ASSETS)
    data = {'initial': initial}
    if not scroll:
        return data
    if screenshot:
        page.screenshot(path=screenshot, animations='disabled')
    page.evaluate("""async () => {
      for(let y=0;y<document.documentElement.scrollHeight;y+=innerHeight*.8){
        window.scrollTo({top:y,behavior:'instant'}); await new Promise(resolve=>setTimeout(resolve,65));
      }
    }""")
    # A previous networkidle during the initial view does not prove that the
    # response for a newly visible lazy image has finished. Decode selected
    # visible candidates before reading resource timing, including large PNGs.
    page.evaluate("""async () => {
      const images = [...document.images].filter(el=>el.currentSrc && el.getBoundingClientRect().width>0);
      await Promise.all(images.map(el=>el.decode().catch(()=>{})));
    }""")
    page.wait_for_load_state('networkidle', timeout=90000)
    data['scrolled'] = page.evaluate(ASSETS)
    data['scrolledCls'] = page.evaluate('window.pagePaint.cls')
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--media', type=Path, help='Shared media/ directory for identical editorial assets')
    parser.add_argument('--screens', type=Path)
    parser.add_argument('--candidate-only', action='store_true', help='Inspect the candidate against an already measured baseline')
    parser.add_argument('--timings-only', action='store_true', help='Skip scroll and screenshots in repeat timing runs')
    parser.add_argument('--diagnose', action='store_true', help='Compare controls against five initial picker options and below-fold content-visibility')
    parser.add_argument('--asset-pass', action='store_true', help='Run one full-load inspection for each width')
    parser.add_argument('--only', choices=['mobile', 'responsive'])
    args = parser.parse_args()
    args.output.parent.mkdir(exist_ok=True, parents=True)
    if args.screens:
        args.screens.mkdir(exist_ok=True, parents=True)
    servers = {phase: server(root.resolve(), args.media.resolve() if args.media else None) for phase, root in [('before',args.before),('after',args.after)]}
    if args.diagnose:
        for name in ['picker', 'below-fold']:
            servers[name] = server(args.after.resolve(), args.media.resolve() if args.media else None, name)
    profiles = [(390,3,True,3),(620,2,True,1),(621,2,True,1),(1440,1,False,1)]
    report = {'cpuSlowdown':4,'latencyMs':150,'downloadBytesPerSec':200000,'uploadBytesPerSec':93750,
              'height':844,'gzipLevel':6,'imageFileColumns':['name','encodedBodySize','transferSize'],'runs':[]}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        report['browser'] = browser.version
        for width,dpr,mobile,n in profiles:
            if args.diagnose and width != 390:
                continue
            if args.only and ((width == 390) != (args.only == 'mobile')):
                continue
            for i in range(1 if args.asset_pass else n):
                for route in ['/', '/kazan']:
                    phases = ['after'] if args.candidate_only else list(servers)
                    phases = phases[i % len(phases):] + phases[:i % len(phases)]
                    for phase in phases:
                        print(f'{width} {route} {i+1} {phase}', flush=True)
                        origin = 'http://127.0.0.1:' + str(servers[phase].server_port)
                        screenshot = (args.screens / f'{width}-{route.strip("/") or "home"}-{phase}.png') if args.screens and i==0 else None
                        data = measure.run(browser, origin+route, None, width, dpr, mobile=mobile,
                                           after_load=lambda page: {} if (args.diagnose or args.timings_only) else inspect(page,i==0,screenshot))
                        for redundant in ('selected','images'):
                            data.pop(redundant, None)
                        if i>0:
                            data.pop('initial', None)
                        report['runs'].append({'width':width,'dpr':dpr,'mobile':mobile,'route':route,'run':i+1,'phase':phase,**data})
                        args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        browser.close()
    for httpd in servers.values():
        httpd.shutdown()
        httpd.server_close()


if __name__ == '__main__':
    main()
