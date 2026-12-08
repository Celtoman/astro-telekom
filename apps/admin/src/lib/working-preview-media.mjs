/** Only route-scoped private media is fetched by the authenticated parent of the sandbox. */
export function privatePreviewVariants(catalog) {
  const files = new Map()
  function add(id, variant) {
    if (id && variant && !files.has(variant.src)) files.set(variant.src, { id, sha256: variant.sha256, src: variant.src })
  }
  for (const [key, variants] of Object.entries(catalog.supportMedia ?? {})) {
    add(key.split('|')[0], variants.at(-1))
  }
  for (const [slot, id] of Object.entries(catalog.previewPlacementIds ?? {})) {
    for (const variant of catalog.site.mediaPlacements[slot].variants) add(id, variant)
  }
  return [...files.values()]
}
