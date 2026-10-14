// ─── Rendering ────────────────────────────────────────────────────────────

import { stripHtml } from './filters.js';

export function renderImage({
  src,
  pageUrl,
  title,
  author,
  license
}, target) {
  const img = document.createElement('img');

  img.src = src;
  img.alt = title;

  const caption = document.createElement('figcaption');
  const link = document.createElement('a');

  link.href = pageUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = title;

  caption.appendChild(link);

  const meta = [];

  if (author) {
    meta.push(`Author: ${stripHtml(author)}`);
  }

  if (license) {
    meta.push(`License: ${license}`);
  }

  if (meta.length) {
    const small = document.createElement('small');

    small.style.display = 'block';
    small.textContent = meta.join(' · ');

    caption.appendChild(small);
  }

  target.appendChild(img);
  target.appendChild(caption);
}
