/**
 * @param {{revision:number, dirty:boolean, busy:boolean, conflict:boolean, pending:boolean,
 * published:{digest:string}|null, preview:{digest:string,bytes:number,errors:unknown[]}|null}} state
 */
export function robotsActions({ revision, dirty, busy, conflict, pending, published, preview }) {
  const locked = busy || conflict || pending
  const tooLarge = !!preview && preview.bytes > 500_000
  return {
    tooLarge,
    canSave: dirty && !locked && !tooLarge,
    canPublish: revision > 0 && !locked && !dirty && !!published && !!preview && !preview.errors.length
      && !tooLarge && published.digest !== preview.digest,
  }
}

/** @param {string} text @param {number} line @returns {[number, number]} */
export function lineRange(text, line) {
  let start = 0
  for (let i = 1; i < line; i++) {
    const next = text.indexOf('\n', start)
    if (next < 0) break
    start = next + 1
  }
  const end = text.indexOf('\n', start)
  return [start, end < 0 ? text.length : end]
}

/** @param {string} text @param {string} origin */
export function splitRobotsPaste(text, origin) {
  const rows = text.split('\n')
  const maps = rows.filter(line => /^\s*sitemap\s*:/i.test(line))
  if (maps.length !== 1 || maps[0].replace(/^\s*sitemap\s*:/i, '').trim() !== origin + '/sitemap.xml') return null
  return rows.filter(line => line !== maps[0]).join('\n').replace(/\n$/, '')
}
