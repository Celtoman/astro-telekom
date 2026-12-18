import { parse } from 'parse5';

// Only replace real spaces. Preserve authored non-breaking spaces and entities.
const shortWord = /(?<![^\s(«„“"—])(?:без|в|во|для|до|за|из|из-за|из-под|к|ко|меж|между|на|над|о|об|обо|от|ото|перед|передо|по|под|подо|при|про|с|со|у|через|а|и|или|но|либо|не|ни)( +)(?=\S)/giu;

// Map spaces back to source offsets so inline emphasis, attributes and
// signed script/style text survive byte for byte. Never join across <br>.
export function headingCopy(html) {
  if (!/<h1\b/i.test(html)) return html;
  const edits = [];
  function heading(node) {
    let text = '';
    const parts = [];
    function collect(child) {
      if (['script', 'style', 'template', 'textarea'].includes(child.tagName)) return;
      if (child.tagName === 'br') text += '\n';
      if (child.nodeName === '#text' && child.sourceCodeLocation) {
        const { startOffset, endOffset } = child.sourceCodeLocation;
        parts.push({ index: text.length, startOffset, endOffset });
        text += html.slice(startOffset, endOffset);
      }
      for (const nested of child.childNodes ?? []) collect(nested);
    }
    collect(node);
    for (const match of text.matchAll(shortWord)) {
      const start = match.index + match[0].length - match[1].length;
      const part = parts.findLast(p => p.index <= start);
      const offset = part.startOffset + start - part.index;
      edits.push([offset, Math.min(part.endOffset, offset + match[1].length)]);
    }
  }
  function visit(node) {
    if (node.tagName === 'h1') return heading(node);
    for (const child of node.childNodes ?? []) visit(child);
  }
  // The rest of a tariff page can be hundreds of kilobytes long.
  const end = html.lastIndexOf('</h1>');
  visit(parse(end < 0 ? html : html.slice(0, end + 5), { sourceCodeLocationInfo: true }));
  for (const [from, to] of edits.reverse()) html = html.slice(0, from) + '\u00a0' + html.slice(to);
  return html;
}
