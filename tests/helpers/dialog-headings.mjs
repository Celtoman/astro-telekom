import assert from 'node:assert/strict';
import { parse } from 'parse5';

// Template content lives in a separate fragment. Dialogs can contain other dialogs.
export function checkDialogHeadings(html) {
  const names = new Set();
  function visit(node, scope) {
    const attr = name => node.attrs?.find(item => item.name === name)?.value;
    const dialog = node.tagName === 'dialog' || attr('role') === 'dialog';
    if (dialog) {
      const label = attr('aria-labelledby');
      assert.ok(label, 'Dialog requires an accessible title');
      scope = { label, found: false };
      names.add(label);
    } else if (node.tagName === 'template' && attr('data-legal-template')) {
      scope = { label: 'legal template' };
    }
    if (scope) {
      assert.doesNotMatch(node.tagName ?? '', /^h[1-6]$/, scope.label);
      if (attr('id') === scope.label) scope.found = true;
    }
    for (const child of node.content?.childNodes ?? node.childNodes ?? []) visit(child, scope);
    if (dialog) assert.ok(scope.found, 'Missing dialog label ' + scope.label);
  }
  visit(parse(html));
  return names;
}
