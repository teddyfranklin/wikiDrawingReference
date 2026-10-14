// ─── API helpers ──────────────────────────────────────────────────────────

import { API_BASE, USER_AGENT } from './config.js';
import { setStatus } from './status.js';

/**
 * Issues a GET request against the Commons API with the project's
 * user agent. Returns the raw Response so callers can handle 429s.
 */
export function apiFetch(params, signal) {
  return fetch(
    `${API_BASE}?${params}`,
    {
      headers: {
        'Api-User-Agent': USER_AGENT,
      },
      signal,
    }
  );
}

export async function handleRateLimit(resp, signal) {
  if (resp.status !== 429) return;

  const retryAfter =
    parseInt(resp.headers.get('Retry-After')) || 5;

  setStatus(
    `Rate limit reached. Retrying in ${retryAfter}s…`
  );

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      resolve,
      retryAfter * 1000
    );

    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timeout);
        reject(
          new DOMException('Aborted', 'AbortError')
        );
      },
      { once: true }
    );
  });
}

const RENDERABLE = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  // image/tiff intentionally excluded
];

/**
 * Fetches image info for a single file title.
 *
 * Returns an object including extmetadata so that
 * isMetadataBanned() can inspect description, categories, etc.
 */
export async function fetchImageInfo(title, signal) {
  const params = new URLSearchParams({
    action:     'query',
    titles:     title,
    prop:       'imageinfo',
    iiprop:     'url|extmetadata|mime',
    iiurlwidth: '800',
    format:     'json',
    origin:     '*',
  });

  const resp = await apiFetch(params, signal);

  if (resp.status === 429) {
    await handleRateLimit(resp, signal);
    return fetchImageInfo(title, signal);
  }

  if (!resp.ok) {
    throw new Error(
      `Imageinfo API HTTP ${resp.status}`
    );
  }

  const data = await resp.json();
  const pages = data?.query?.pages;

  if (!pages) return null;

  const page = Object.values(pages)[0];
  const info = page?.imageinfo?.[0];

  if (!info) return null;

  if (!RENDERABLE.includes(info.mime)) {
    throw new Error(
      `File is not a renderable image (${info.mime}). Retrying…`
    );
  }

  return {
    src:         info.thumburl || info.url,
    pageUrl:     info.descriptionurl,
    title:       title.replace('File:', ''),
    description:
      info.extmetadata?.ImageDescription?.value || '',
    author:
      info.extmetadata?.Artist?.value || '',
    license:
      info.extmetadata?.LicenseShortName?.value || '',
    extmetadata:
      info.extmetadata ?? {},
  };
}
