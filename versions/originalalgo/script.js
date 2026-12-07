/* ISSUES
  - Loads nonrenderable file types such as audio. 
      Error: File is not a renderable image (audio/wav).
      at fetchImageInfo
      at async HTMLButtonElement.loadRandomImage
  - Files with russian metadata take long to render and don't throw an error. I'm assuming this goes for most foreign languages
  - 
/*

/**
 * Wikimedia Commons Random Image Viewer
 * Uses the MediaWiki Action API:
 *   https://commons.wikimedia.org/w/api.php
 *
 * Rate limiting: enforces a minimum 1-second gap between requests
 * (well within Wikimedia's guideline of ≤200 req/s for bots,
 * and polite for a user-facing app).
 *
 * User-Agent: set per Wikimedia API etiquette guidelines
 *   https://www.mediawiki.org/wiki/API:Etiquette
 */

const USER_AGENT = 'WikimediaRandomImageViewer/1.0 (student project; tf563@drexel.edu)';
const API_BASE   = 'https://commons.wikimedia.org/w/api.php';
const INFO_BASE  = 'https://commons.wikimedia.org/wiki/';

let lastRequestTime = 0;  // epoch ms of last API call
const MIN_INTERVAL  = 1000; // ms — polite rate limit

const btn       = document.getElementById('btn');
const status    = document.getElementById('status');
const container = document.getElementById('image-container');

btn.addEventListener('click', loadRandomImage);

async function loadRandomImage() {
  // Enforce rate limit
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < MIN_INTERVAL) {
    const wait = MIN_INTERVAL - elapsed;
    setStatus(`Please wait ${(wait / 1000).toFixed(1)}s before fetching again…`);
    return;
  }

  btn.disabled = true;
  container.innerHTML = '';
  setStatus('Fetching a random file…');

  try {
    lastRequestTime = Date.now();

    // Step 1 — pick a random file page from Commons (namespace 6 = File)
    const randomTitle = await fetchRandomTitle();

    setStatus(`Found: ${randomTitle} — loading image…`);

    // Step 2 — resolve the actual image URL via imageinfo
    const imageInfo = await fetchImageInfo(randomTitle);

    if (!imageInfo) {
      setStatus('Could not retrieve image info. Try again.');
      btn.disabled = false;
      return;
    }

    renderImage(imageInfo, randomTitle);
    setStatus('');
  } catch (err) {
    setStatus(`Error: ${err.message}`);
    console.error(err);
  } finally {
    btn.disabled = false;
  }
}

/**
 * Step 1: query list=random for one random File page.
 * API docs: https://www.mediawiki.org/wiki/API:Random
 */
async function fetchRandomTitle() {
  const params = new URLSearchParams({      // JSON API Query parameters
    action:      'query',
    list:        'random',
    rnnamespace: '6',      // File namespace
    rnlimit:     '1',
    format:      'json',
    origin:      '*',      // required for CORS from browsers
  });

  const url = `${API_BASE}?${params}`;     // Appends query paramaters to API url

  const resp = await fetch(url, {
    headers: { 'Api-User-Agent': USER_AGENT }
  });

  if (!resp.ok) throw new Error(`Random API HTTP ${resp.status}`);    // error message for blocked API request

  const data = await resp.json();
  const pages = data?.query?.random;
  if (!pages?.length) throw new Error('No random page returned by API.');     // error message for failure to grab random page

  return pages[0].title; // e.g. "File:Pacha Ibiza Balloon 1.jpg"
}

/**
 * Step 2: query prop=imageinfo for the file URL and metadata.
 * API docs: https://www.mediawiki.org/wiki/API:Imageinfo
 */
async function fetchImageInfo(title) {
  const params = new URLSearchParams({
    action:    'query',
    titles:    title,
    prop:      'imageinfo',
    iiprop:    'url|extmetadata|mime',
    iiurlwidth:'800',      // request a scaled thumbnail ≤ 800 px wide
    format:    'json',
    origin:    '*',
  });

  const url = `${API_BASE}?${params}`;

  const resp = await fetch(url, {
    headers: { 'Api-User-Agent': USER_AGENT }
  });

  if (!resp.ok) throw new Error(`Imageinfo API HTTP ${resp.status}`);

  const data = await resp.json();
  const pages = data?.query?.pages;
  if (!pages) return null;

  const page = Object.values(pages)[0];
  const info = page?.imageinfo?.[0];
  if (!info) return null;

  // Accept only common renderable image MIME types
  const RENDERABLE = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'image/tiff'];
  if (!RENDERABLE.includes(info.mime)) {
    throw new Error(`File is not a renderable image (${info.mime}). Click again for another.`);
  }

  return {
    src:         info.thumburl || info.url,
    pageUrl:     info.descriptionurl,
    title:       title.replace('File:', ''),
    description: info.extmetadata?.ImageDescription?.value || '',
    author:      info.extmetadata?.Artist?.value || '',
    license:     info.extmetadata?.LicenseShortName?.value || '',
  };
}

function renderImage({ src, pageUrl, title, description, author, license }, rawTitle) {
  // Strip any HTML tags from metadata fields returned by the API
  const clean = html => {
    // DOMParser builds an inert document, so markup in the metadata never runs.
    return new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
  };

  const img = document.createElement('img');      // creates element from image url source
  img.src = src;
  img.alt = title;
  img.onerror = () => {
    container.innerHTML = '<p>Image failed to load. Try again.</p>';
  };

  const caption = document.createElement('figcaption');

  const link = document.createElement('a');
  link.href   = pageUrl;
  link.target = '_blank';
  link.rel    = 'noopener noreferrer';
  link.textContent = title;

  caption.appendChild(link);

  const meta = [];      // creates an array containing the cleaned image metadata
  if (author)  meta.push(`Author: ${clean(author)}`);
  if (license) meta.push(`License: ${license}`);
  if (meta.length) {
    const small = document.createElement('small');
    small.style.display = 'block';
    small.textContent = meta.join(' · ');
    caption.appendChild(small);
  }

  container.appendChild(img);
  container.appendChild(caption);
}

function setStatus(msg) {
  status.textContent = msg;
}
