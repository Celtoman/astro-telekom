export function initializeMovixPage() {
  const root = document.querySelector<HTMLElement>('.movix-page');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = 'true';

  const filter = root.querySelector<HTMLInputElement>('[data-movix-differences]');
  const count = root.querySelector<HTMLElement>('[data-movix-count]');
  const rows = [...root.querySelectorAll<HTMLTableRowElement>('[data-movix-compare-row]')];
  const groups = root.querySelectorAll<HTMLTableSectionElement>('[data-movix-comparison-group]');
  function showDifferences() {
    const active = filter?.checked === true;
    for (const row of rows) row.hidden = active && row.hasAttribute('data-movix-common');
    for (const group of groups) group.hidden = !group.querySelector('[data-movix-compare-row]:not([hidden])');
    if (count) count.textContent = active ? `${rows.filter(row => !row.hidden).length} из ${rows.length} параметров` : `${rows.length} параметров`;
  }
  filter?.addEventListener('change', showDifferences);
  showDifferences();

  for (const trigger of root.querySelectorAll<HTMLButtonElement>('[data-movix-details]')) {
    const dialog = [...root.querySelectorAll<HTMLDialogElement>('[data-movix-detail]')]
      .find(node => node.dataset.movixDetail === trigger.dataset.movixDetails);
    if (!dialog) continue;
    trigger.addEventListener('click', () => {
      if (dialog.open) return;
      dialog.showModal();
      dialog.querySelector<HTMLButtonElement>('.movix-close')?.focus();
    });
    dialog.addEventListener('close', () => {
      if (!document.querySelector('[data-callback-dialog][open]')) trigger.focus();
    });
    const photo = dialog.querySelector<HTMLImageElement>('[data-movix-gallery-image]');
    const label = photo?.parentElement?.querySelector('figcaption');
    const thumbs = dialog.querySelectorAll<HTMLButtonElement>('[data-movix-gallery-src]');
    for (const thumb of thumbs) thumb.addEventListener('click', () => {
      if (!photo || !label || !thumb.dataset.movixGallerySrc) return;
      for (const item of thumbs) item.setAttribute('aria-pressed', String(item === thumb));
      photo.src = thumb.dataset.movixGallerySrc;
      const description = thumb.getAttribute('aria-label') || '';
      photo.alt = description;
      label.textContent = description;
    });
  }
}
