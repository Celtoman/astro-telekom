"""Collect public image references from representative exact-snapshot pages and linked CSS."""
import argparse
import hashlib
import json
import os
import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from urllib.error import HTTPError

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

IMAGE = re.compile(r'\.(?:png|jpe?g|gif|webp|svg|ico|avif)(?:$|[?#])', re.I)
CSS_URL = re.compile(r'''url\(\s*["']?([^)'"]+)["']?\s*\)''', re.I)
ARTIFACT = re.compile(r'/__publication_assets/([a-f0-9]{64})/')

class MediaHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.images, self.css, self.inline, self.asset_ids = set(), set(), set(), set()
        self.alts, self.picture = {}, None
        self.style = False

    def handle_starttag(self, tag, attrs):
        at = dict(attrs)
        for key in ('href', 'src'):
            self.asset_ids.update(ARTIFACT.findall(at.get(key) or ''))
        src = at.get('src') or ''
        if tag == 'picture':
            self.picture = set()
        if tag in ('img', 'source', 'image', 'video'):
            self.images.update(filter(None, [src if tag != 'video' else at.get('poster'), at.get('href') if tag == 'image' else None]))
            self.images.update(v.strip().split()[0] for v in (at.get('srcset') or '').split(',') if v.strip() and 'data:' not in v)
            candidates = {v.strip().split()[0] for v in (at.get('srcset') or '').split(',') if v.strip() and 'data:' not in v}
            candidates.add(src)
            if self.picture is not None:
                self.picture.update(candidates)
                candidates = self.picture
            if tag == 'img' and (at.get('alt') or '').strip():
                for candidate in candidates:
                    self.alts.setdefault(candidate, set()).add(at['alt'].strip())
        if tag == 'link':
            rel = (at.get('rel') or '').lower().split()
            if 'stylesheet' in rel:
                self.css.add(at['href'])
            if 'icon' in rel or 'apple-touch-icon' in rel or at.get('as') == 'image':
                self.images.add(at['href'])
        if tag == 'meta' and (at.get('property') or at.get('name')) in ('og:image', 'twitter:image'):
            self.images.add(at.get('content') or '')
        if at.get('style'):
            self.inline.update(CSS_URL.findall(at['style']))
        if tag == 'style':
            self.style = True

    def handle_endtag(self, tag):
        if tag == 'picture':
            self.picture = None
        if tag == 'style':
            self.style = False

    def handle_data(self, data):
        if self.style:
            self.inline.update(CSS_URL.findall(data))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('catalog', 'origin', 'artifact', 'out'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    origin = urlsplit(args.origin)
    if origin.scheme != 'https' or not origin.hostname or origin.username or origin.password or origin.path not in ('','/') or origin.query or origin.fragment:
        raise ValueError('Expected HTTPS origin')
    base = args.origin.rstrip('/')
    if not re.fullmatch('[a-f0-9]{64}', args.artifact):
        raise ValueError('Expected exact artifact ID')
    headers = {'Authorization': 'Basic ' + os.environ['MEDIA_IMPORT_BASIC_AUTH']} if os.environ.get('MEDIA_IMPORT_BASIC_AUTH') else {}
    opener = build_opener(NoRedirect)
    def get(path):
        url = urlsplit(path)
        if url.scheme != origin.scheme or url.netloc != origin.netloc:
            raise ValueError('Unexpected request origin')
        try:
            response = opener.open(Request(path,headers=headers),timeout=45)
        except HTTPError as error:
            if error.code != 404:
                raise
            response = error
        with response:
            return response.status,response.read().decode('utf-8')

    def name(ref, url):
        if not ref or ref.startswith(('data:', '#', 'blob:')):
            return None
        parsed = urlsplit(urljoin(url,ref))
        if parsed.scheme not in ('http','https'):
            return None
        if parsed.netloc == origin.netloc and parsed.scheme == origin.scheme:
            return re.sub(r'^/__publication_assets/' + args.artifact + '/', '/', parsed.path)
        return urlunsplit((parsed.scheme,parsed.netloc,parsed.path,'',''))

    data = Path(args.catalog).read_bytes()
    catalog = json.loads(data)
    paths = {}
    seen = set()
    for r in sorted(catalog['routes'],key=lambda x: (not x['path'].startswith('/kazan'),x['path'])):
        kind = r['kind']
        if kind in ('GLOBAL_PAGE', 'NEWS_ARTICLE', 'NEWS_CATEGORY') or kind not in seen:
            paths[r['path']] = kind
            seen.add(kind)
    paths['/404'] = 'NOT_FOUND'
    pages, styles = [], {}
    for path, kind in sorted(paths.items()):
        url = base + path
        status, body = get(url)
        if status != (404 if kind == 'NOT_FOUND' else 200) and not (kind == 'NOT_FOUND' and status == 200):
            raise ValueError(f'{path}: HTTP {status}')
        html = MediaHTML()
        html.feed(body)
        if html.asset_ids != {args.artifact}:
            raise ValueError(f'{path}: inconsistent publication identities')
        refs = {name(v,url) for v in html.images | {i for i in html.inline if IMAGE.search(i)}}
        for href in html.css:
            css_url = urljoin(url,href)
            if urlsplit(css_url).netloc != origin.netloc:
                continue
            if css_url not in styles:
                code, content = get(css_url)
                if code != 200: raise ValueError(f'CSS: HTTP {code}')
                styles[css_url] = {name(i,css_url) for i in CSS_URL.findall(content) if IMAGE.search(i)}
            refs.update(styles[css_url])
        alts = {name(v,url): sorted(values) for v,values in html.alts.items() if name(v,url)}
        pages.append({'path':path,'kind':kind,'status':status,'images':sorted(r for r in refs if r),'alts':alts})
    Path(args.out).write_text(json.dumps({'artifactId':args.artifact,'catalogDigest':hashlib.sha256(data).hexdigest(),
        'snapshotRoutes':len(catalog['routes']),'pages':pages},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(f'{len(pages)} pages, {len(styles)} stylesheets')

if __name__ == '__main__':
    main()
