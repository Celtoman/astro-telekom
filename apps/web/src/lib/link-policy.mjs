export const PARTNER_REL = 'nofollow sponsored noopener noreferrer';
export const EXTERNAL_REL = 'nofollow noopener noreferrer';

// SITE is the origin configured by astro.config.mjs. Plain Node renderers (e.g.
// the inactive editor preview) can also supply it explicitly.
export function publicLinkRel(href, { site = import.meta.env?.SITE || 'https://public.invalid', sponsored = false, rel = '' } = {}) {
  const base = new URL(site);
  const url = new URL(href, base);
  const tokens = new Set(rel.toLowerCase().split(/\s+/).filter(Boolean));
  if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== base.origin) {
    const required = sponsored || tokens.has('sponsored') ? PARTNER_REL : EXTERNAL_REL;
    return [...new Set([...required.split(' '), ...tokens])].join(' ');
  }
  tokens.delete('nofollow');
  tokens.delete('sponsored');
  return [...tokens].join(' ') || undefined;
}

// Only constant tokens are interpolated here, never a CMS attribute.
export function linkRelAttribute(href) {
  const rel = publicLinkRel(href);
  return rel ? ` rel="${rel}"` : '';
}
