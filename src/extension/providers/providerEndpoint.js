// Accept either an API root or a copied generation URL for the selected protocol.
export function base(value) {
  var root = String(value || '').trim().replace(/\/+$/, '');
  if (!root) return '';
  if (!/^https?:\/\//i.test(root)) root = 'https://' + root;
  var url = new URL(root);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|messages|responses)$/i, '');
  return url.href.replace(/\/+$/, '');
}
