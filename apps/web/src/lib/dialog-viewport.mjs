// DOMRect and VisualViewport offsets share layout viewport coordinates.
export function dialogViewport(view, layoutHeight) {
  if (!view || !(view.height > 0)) return null;
  const top = Math.max(0, view.offsetTop || 0);
  return {top, height:view.height, bottom: Math.max(0,layoutHeight - top - view.height)};
}

export function scrollCorrection(top, bottom, fieldTop, fieldBottom) {
  const margin = 8;
  if (fieldTop < top + margin) return fieldTop - top - margin;
  if (fieldBottom - fieldTop > bottom - top - margin * 2) return 0;
  return Math.max(0, fieldBottom - bottom + margin);
}
