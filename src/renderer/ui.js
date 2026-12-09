const paths = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  books: '<path d="M3 19V5a2 2 0 0 1 2-2h6a3 3 0 0 1 3 3v15H5a2 2 0 0 1-2-2Zm0 0a2 2 0 0 1 2-2h9m3-13 3-.8 3.1 13.4-3 .7L17 4Z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  quiz: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2m-6 9 2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m10 3-.5 2.2-1.8 1L5.5 5.5 3.5 9l1.7 1.5v3L3.5 15l2 3.5 2.2-.7 1.8 1L10 21h4l.5-2.2 1.8-1 2.2.7 2-3.5-1.7-1.5v-3L20.5 9l-2-3.5-2.2.7-1.8-1L14 3z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6m2.5-8.5a7 7 0 0 1 0 11"/>',
  edit: '<path d="m16 4 4 4M4 20l5-1 11-11a3 3 0 0 0-4-4L5 15l-1 5Z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  grips: '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="3"/>',
  shuffle: '<path d="M3 6h2c6 0 6 12 12 12h4m-4-4 4 4-4 4M3 18h2c2.4 0 3.8-1.8 5-4m4-4c1.1-2.3 2.4-4 5-4h2m-4-4 4 4-4 4"/>',
  spark: '<path d="M10 3c.8 5 2.1 6.2 7 7-4.9.8-6.2 2-7 7-.8-5-2.1-6.2-7-7 4.9-.8 6.2-2 7-7Zm8 12v6m-3-3h6"/>',
  folder: '<path d="M3 19V5h6l3 3h9v11z"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>'
};

export function icon(name, size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.65');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  svg.innerHTML = paths[name] || paths.alert;
  return svg;
}

export function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

export function button(label, glyph, options = {}) {
  const node = el('button', options.className || 'button');
  node.type = options.type || 'button';
  if (glyph) node.append(icon(glyph, options.size || 17));
  if (options.iconOnly) {
    node.title = label;
    node.setAttribute('aria-label', label);
  } else {
    node.append(el('span', '', label));
  }
  if (options.onClick) node.addEventListener('click', options.onClick);
  return node;
}

export function labelField(label, control, hint) {
  const node = el('label', 'field');
  node.append(el('span', 'field-label', label), control);
  if (hint) node.append(el('span', 'field-hint', hint));
  return node;
}

export function displayDate(value, withTime = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const date = new Date(value);
  const options = { year: 'numeric', month: 'short', day: 'numeric' };
  if (withTime) Object.assign(options, { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleString('zh-CN', options);
}

export function errorText(error, fallback = '操作未完成，请重试。') {
  return typeof error?.message === 'string'
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : fallback;
}
