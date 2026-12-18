import { parse } from 'parse5';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publicPhoneText } from '../src/lib/public-phone.mjs';
import { headingCopy } from './heading-copy.mjs';

// CMS copy can contain literal numbers in any block. Patch only text nodes and
// accessible labels, without reserializing HTML, CSP-hashed scripts or URLs.
export function phoneCopy(html) {
  if (!html.includes('800') || !/(?:>|(?:aria-label|alt|title|content)=["'])[^<>]*7[ (\s−–‑-]*800/u.test(html)) return html;
  const edits = [];
  function replace(location) {
    if (!location) return;
    const { startOffset, endOffset } = location;
    const before = html.slice(startOffset, endOffset);
    const after = publicPhoneText(before);
    if (before !== after) edits.push({startOffset, endOffset, after});
  }
  function visit(node) {
    if (['script','style','textarea'].includes(node.tagName)) return;
    const loc = node.sourceCodeLocation;
    if (node.nodeName === '#text') replace(loc);
    if (node.tagName === 'meta' && node.attrs.some(({name,value}) =>
      (name === 'name' || name === 'property') && ['description','og:title','og:description','twitter:title','twitter:description'].includes(value))) {
      replace(loc?.attrs?.content);
    }
    for (const attr of ['aria-label','alt','title']) replace(loc?.attrs?.[attr]);
    for (const child of node.childNodes ?? []) visit(child);
    if (node.content) visit(node.content);
  }
  visit(parse(html, {sourceCodeLocationInfo:true}));
  for (const {startOffset, endOffset, after} of edits.sort((a,b) => b.startOffset - a.startOffset)) {
    html = html.slice(0, startOffset) + after + html.slice(endOffset);
  }
  return html;
}

export async function formatPublicPhones(dir) {
  for (const entry of await readdir(dir, {withFileTypes:true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await formatPublicPhones(path);
    else if (entry.isFile() && entry.name.endsWith('.html')) {
      const html = await readFile(path, 'utf8');
      const formatted = headingCopy(phoneCopy(html));
      if (formatted !== html) await writeFile(path, formatted);
    }
  }
}
