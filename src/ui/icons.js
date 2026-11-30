// Inline SVG icons: consistent 1.75px stroke, rounded caps & joins.
// Zero external icon fonts or CDNs.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** @type {Record<string, string>} */
const PATHS = {
  search:
    '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/>',
  queue:
    '<path d="M4 6h12"/><path d="M4 12h9"/><path d="M4 18h7"/><path d="M17 16.5V10l4-1v6.5"/><circle cx="15.5" cy="17.5" r="1.75"/>',
  play:
    '<path d="M7 5.5v13l11.5-6.5Z" fill="currentColor" stroke-linejoin="round"/>',
  pause:
    '<rect x="6.5" y="5" width="3.75" height="14" rx="1.4" fill="currentColor"/><rect x="13.75" y="5" width="3.75" height="14" rx="1.4" fill="currentColor"/>',
  prev:
    '<path d="M6 6v12"/><path d="M18 6.5v11L9.5 12Z" fill="currentColor" stroke-linejoin="round"/>',
  next:
    '<path d="M18 6v12"/><path d="M6 6.5v11L14.5 12Z" fill="currentColor" stroke-linejoin="round"/>',
  'play-next':
    '<path d="M4 7h10"/><path d="M4 12h7"/><path d="M4 17h7"/><path d="m15 11 5 3.5-5 3.5Z" fill="currentColor"/>',
  expand:
    '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  minimize:
    '<path d="M3 8h3a2 2 0 0 0 2-2V3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/>',
  settings:
    '<path d="M4 7h6"/><path d="M14 7h6"/><circle cx="12" cy="7" r="2"/><path d="M4 17h10"/><path d="M18 17h2"/><circle cx="16" cy="17" r="2"/>',
  user:
    '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.6-3.2 4-4.75 7-4.75s5.4 1.55 7 4.75"/>',
  mic:
    '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M8.5 21h7"/>',
  'volume-high':
    '<path d="M11 5.5 6.5 9H3.5v6h3L11 18.5Z"/><path d="M15.2 8.8a4.8 4.8 0 0 1 0 6.4"/><path d="M18.2 6.2a8.5 8.5 0 0 1 0 11.6"/>',
  'volume-low':
    '<path d="M11 5.5 6.5 9H3.5v6h3L11 18.5Z"/><path d="M15.2 8.8a4.8 4.8 0 0 1 0 6.4"/>',
  'volume-mute':
    '<path d="M11 5.5 6.5 9H3.5v6h3L11 18.5Z"/><path d="m21 9.5-5 5"/><path d="m16 9.5 5 5"/>',
  x:
    '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  plus:
    '<path d="M12 5v14"/><path d="M5 12h14"/>',
  minus:
    '<path d="M5 12h14"/>',
  check:
    '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  shuffle:
    '<path d="M16 4h4v4"/><path d="m4 20 16-16"/><path d="M20 16v4h-4"/><path d="m15 15 5 5"/><path d="m4 4 5 5"/>',
  trash:
    '<path d="M4 7h16"/><path d="M9.5 7V4.5A1.5 1.5 0 0 1 11 3h2a1.5 1.5 0 0 1 1.5 1.5V7"/><path d="M6.5 7 7.4 19a2 2 0 0 0 2 1.85h5.2a2 2 0 0 0 2-1.85L17.5 7"/>',
  grip:
    '<circle cx="9.5" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="9.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="9.5" cy="17" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="17" r="1" fill="currentColor" stroke="none"/>',
  copy:
    '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  'external-link':
    '<path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>',
  upload:
    '<path d="M12 16V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4 16.5v1.5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1.5"/>',
  music:
    '<path d="M9 18V6.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  sparkles:
    '<path d="m12 3 1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7Z"/><path d="M19 16l.8 2.2 2.2.8-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z"/>',
  sync:
    '<circle cx="12" cy="12" r="8"/><path d="M12 7.5v4.5l3 2"/>',
  alert:
    '<circle cx="12" cy="12" r="9"/><path d="M12 8v4.5"/><circle cx="12" cy="16.25" r="0.6" fill="currentColor"/>',
  'chevron-down':
    '<path d="m6 9 6 6 6-6"/>',
  'chevron-right':
    '<path d="m9 6 6 6-6 6"/>',
  spotify:
    '<circle cx="12" cy="12" r="9.5"/><path d="M7.5 9.8c3.2-1 6.8-.7 9.4.8"/><path d="M8.3 13c2.6-.8 5.5-.5 7.6.7"/><path d="M9.2 16c2-.6 4.1-.4 5.8.5"/>',
  'rotate-ccw':
    '<path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5"/><path d="M4 4v4.5h4.5"/>',
  edit:
    '<path d="M12 20h8"/><path d="m16.5 3.5 4 4L9 19l-5 1 1-5Z"/>',
  keyboard:
    '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M6.5 9.5h.01"/><path d="M10 9.5h.01"/><path d="M13.5 9.5h.01"/><path d="M17 9.5h.01"/><path d="M7.5 14.5h9"/>',
};

/**
 * Create an inline SVG icon element.
 * @param {keyof typeof PATHS} name
 * @param {{ size?: number, className?: string }} [opts]
 * @returns {SVGSVGElement}
 */
export function icon(name, { size = 20, className = '' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  if (className) svg.classList.add(...className.split(/\s+/).filter(Boolean));
  svg.innerHTML = PATHS[name] || '';
  return svg;
}
