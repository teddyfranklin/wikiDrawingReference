import { GLOBAL_BANNED_KEYWORDS, CATEGORY_BANNED_KEYWORDS } from './banlist.js';

const USER_AGENT = 'WikimediaRandomImageViewer/1.0 (student project; tf563@drexel.edu)';
const API_BASE   = 'https://commons.wikimedia.org/w/api.php';

let lastRequestTime = 0;
const MIN_INTERVAL  = 1000;

// How many files CirrusSearch returns per deepcategory query.
// srsort=random re-shuffles the result set on every request, so each
// click draws from a fresh random pool of up to this many candidates.
const CIRRUS_SEARCH_LIMIT = 50;

// How many times findAndRenderImage will silently retry after a ban-list
// hit or non-renderable MIME type before surfacing an error to the user.
const MAX_FILTER_RETRIES = 5;

// Set to false to disable walk/filter debugging logs.
const DEBUG_WALK = true;

function debugLog(...args) {
  if (DEBUG_WALK) console.log('[Walk]', ...args);
}

// track the AbortController for the current in-flight request chain.
let currentController = null;

// Titles already shown this session, so we can avoid repeats.
const shownTitles = new Set();

const btn         = document.getElementById('btn');
const status      = document.getElementById('status');
const container   = document.getElementById('image-container');
const category    = document.getElementById('category');
const subcategory = document.getElementById('subcategory');
const customCategory = document.getElementById('custom-category');

const subcategories = {
  Animals: [
    ['Birds',    'Birds'],
    ['Reptilia', 'Reptiles'],
    ['Mammals',  'Mammals'],
    ['Fish',     'Fish'],
  ],
  Objects: [
    ['Cities',   'Cities'],
    ['Vehicles', 'Vehicles'],
    ['castle', 'Castles'],
    ['Locations', 'Locations'],
  ],
};

const categoryDefinitions = {
  birds: [
    'Birds'
  ],

  reptilia: [
    'Reptilia'
  ],

  mammals: [
    'Mammals'
  ],

  fish: [
    'Fish'
  ],

  cities: [
    'Cities'
  ],

  vehicles: [
    'Vehicles'
  ],

  castle: [
    'Castles by country',
    'Mansions',
    'Palaces'
  ],

  locations: [
    'Locations'
  ],
};

function updateSubcategories() {
  subcategory.innerHTML = '';

  subcategories[category.value].forEach(([value, text]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    subcategory.appendChild(option);
  });
}

category.addEventListener('change', updateSubcategories);
updateSubcategories();

btn.addEventListener('click', loadRandomImage);

// ─── Ban-list helpers ──────────────────────────────────────────────────────

/**
 * Returns the keywords from CATEGORY_BANNED_KEYWORDS whose keys are found
 * as case-insensitive substrings of `categoryName`.
 *
 * Example: 'Birds of Europe' contains 'Birds', so the Birds keyword list
 * is returned (along with any other matching keys).
 */
function getKeywordsForCategory(categoryName) {
  const name = categoryName
    .replace(/^Category:/i, '')
    .toLowerCase();

  const keywords = [];

  for (const [key, kws] of Object.entries(CATEGORY_BANNED_KEYWORDS)) {
    if (name.includes(key.toLowerCase())) {
      keywords.push(...kws);
    }
  }

  return keywords;
}

/**
 * Returns true if `text` contains any keyword from GLOBAL_BANNED_KEYWORDS
 * OR from activeBanKeywords (an Array or Set). Case-insensitive.
 *
 * Debug logging reports which keyword caused the rejection.
 */
function isItemBanned(text, activeBanKeywords) {
  const lower = text.toLowerCase();

  const globalMatch = GLOBAL_BANNED_KEYWORDS.find(
    kw => lower.includes(kw.toLowerCase())
  );

  if (globalMatch) {
    debugLog('FILTERED', {
      text,
      source: 'global',
      keyword: globalMatch,
    });

    return true;
  }

  const categoryMatch = [...activeBanKeywords].find(
    kw => lower.includes(kw.toLowerCase())
  );

  if (categoryMatch) {
    debugLog('FILTERED', {
      text,
      source: 'category',
      keyword: categoryMatch,
    });

    return true;
  }

  return false;
}

/**
 * Strips HTML markup from a string. Used before checking metadata fields
 * that may contain HTML (e.g. ImageDescription).
 */
function stripHtml(html) {
  // DOMParser builds an inert document, so markup in the metadata never runs.
  return new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
}

/**
 * Checks the final selected image's metadata against the global ban list
 * AND the active category keywords.
 *
 * Fields checked:
 *   • File title
 *   • ImageDescription
 *   • Categories  ← incategory filter: every Wikimedia category the file
 *                   belongs to is tested against the ban keyword lists
 *   • ObjectName
 */
function isMetadataBanned(imageInfo, title, activeBanKeywords) {
  const combined = [
    title,
    stripHtml(imageInfo.extmetadata?.ImageDescription?.value ?? ''),
    stripHtml(imageInfo.extmetadata?.Categories?.value ?? ''),
    stripHtml(imageInfo.extmetadata?.ObjectName?.value ?? ''),
  ].join(' ');

  return isItemBanned(combined, activeBanKeywords);
}

// ─── Main flow ────────────────────────────────────────────────────────────

async function loadRandomImage() {
  // Abort any in-flight request chain from a previous click,
  // then arm a fresh controller for this click.
  if (currentController) {
    currentController.abort();
  }

  currentController = new AbortController();
  const { signal } = currentController;

  const now = Date.now();
  const elapsed = now - lastRequestTime;

  if (elapsed < MIN_INTERVAL) {
    const wait = MIN_INTERVAL - elapsed;
    setStatus(
      `Please wait ${(wait / 1000).toFixed(1)}s before fetching again…`
    );
    return;
  }

  btn.disabled = true;
  container.innerHTML = '';
  setStatus('Finding a random image…');

  try {
    lastRequestTime = Date.now();
    await findAndRenderImage(signal, 0);
  } catch (err) {
    // When the user clicks again mid-flight, the prior chain throws
    // AbortError. Drop it silently — the new click will render its own result.
    if (err.name === 'AbortError') return;

    setStatus(`Error: ${err.message}`);
    console.error(err);
  } finally {
    btn.disabled = false;
  }
}

/**
 * Attempts to find and render one suitable (non-banned) image.
 *
 * If the chosen image is rejected — by the title-level ban filter,
 * by a non-renderable MIME type, or by the final metadata/incategory
 * check — the function retries automatically up to MAX_FILTER_RETRIES
 * times. Each retry issues a fresh CirrusSearch query (new random seed).
 */
async function findAndRenderImage(signal, attempt) {
  if (attempt > MAX_FILTER_RETRIES) {
    throw new Error(
      'Could not find a suitable image after several tries. Please try again.'
    );
  }

  // fetchRandomTitle returns the chosen title, active keywords, and
  // a one-step trace of the CirrusSearch query that produced the title.
  const {
    title: randomTitle,
    activeBanKeywords,
    walkTrace
  } = await fetchRandomTitle(signal);

  setStatus(`Found: ${randomTitle} — checking…`);

  let imageInfo;

  try {
    imageInfo = await fetchImageInfo(randomTitle, signal);
  } catch (err) {
    if (err.name === 'AbortError') throw err;

    console.log(`Skipping "${randomTitle}": ${err.message}`);

    setStatus(
      `Skipping non-image file, trying another… ` +
      `(${attempt + 1}/${MAX_FILTER_RETRIES + 1})`
    );

    return findAndRenderImage(signal, attempt + 1);
  }

  if (!imageInfo) {
    setStatus(
      `No image info found, trying another… ` +
      `(${attempt + 1}/${MAX_FILTER_RETRIES + 1})`
    );

    return findAndRenderImage(signal, attempt + 1);
  }

  // Final diagnostic object.
  //
  // "walk" contains the single CirrusSearch step, including how many
  // candidates were returned and how many survived the title-level
  // filter. The metadata check below additionally scans all incategory
  // tags via extmetadata.Categories against the ban keyword list.
  debugLog('METADATA CHECK', {
    title: randomTitle,

    walk: walkTrace,

    finalCategory: subcategory.value,

    activeKeywords: activeBanKeywords,

    description: stripHtml(
      imageInfo.extmetadata?.ImageDescription?.value ?? ''
    ),

    categories: stripHtml(
      imageInfo.extmetadata?.Categories?.value ?? ''
    ),

    objectName: stripHtml(
      imageInfo.extmetadata?.ObjectName?.value ?? ''
    ),
  });

  // Final ban check: inspect the image's own metadata — including its
  // full category list (incategory filter) — before rendering.
  if (isMetadataBanned(
    imageInfo,
    randomTitle,
    activeBanKeywords
  )) {
    debugLog('METADATA BAN', randomTitle);

    setStatus(
      `Image filtered by content policy, trying another… ` +
      `(${attempt + 1}/${MAX_FILTER_RETRIES + 1})`
    );

    return findAndRenderImage(signal, attempt + 1);
  }

  // All checks passed — mark as shown and render.
  shownTitles.add(randomTitle);

  renderImage(imageInfo, randomTitle);
  setStatus('');
}

// ─── CirrusSearch deepcategory ────────────────────────────────────────────

/**
 * Selects a random file title from the deep category tree of the currently
 * chosen subcategory using CirrusSearch's deepcategory: filter.
 *
 * Returns:
 *   {
 *     title,             – chosen File: title
 *     activeBanKeywords,
 *     walkTrace          – single-step trace for the METADATA CHECK log
 *   }
 */
async function fetchRandomTitle(signal) {
  // Resolve the starting Wikimedia category name(s) for the chosen
  // subcategory. subcategory.value may be mixed-case ('Birds'), but
  // categoryDefinitions uses lower-case keys ('birds'), so normalise
  // before lookup.
  // A typed custom category overrides the dropdown selection.
  const custom = customCategory.value
    .trim()
    .replace(/^Category:/i, '');

  const lookupKey = subcategory.value.toLowerCase();
  const startingCategories = custom
    ? [custom]
    : categoryDefinitions[lookupKey] ?? categoryDefinitions[subcategory.value];

  if (!startingCategories || startingCategories.length === 0) {
    throw new Error(
      `No category definition found for "${subcategory.value}". ` +
      'Check categoryDefinitions.'
    );
  }

  // When a subcategory maps to multiple root categories (e.g. "castle"
  // maps to Castles by country, Mansions, Palaces), pick one at random
  // so that images are spread evenly across all roots.
  const rootCategory =
    startingCategories[
      Math.floor(Math.random() * startingCategories.length)
    ];

  // Pre-seed ban keywords from the user's current dropdown selection so
  // that the title-level filter and final metadata check share the same
  // keyword set.
  const activeBanKeywords = new Set();

  const selectedNames = custom
    ? [custom]
    : [category.value, subcategory.value];

  selectedNames.forEach(name =>
    getKeywordsForCategory(name).forEach(
      kw => activeBanKeywords.add(kw)
    )
  );

  debugLog('START', {
    category:    category.value,
    subcategory: subcategory.value,
    rootCategory,
    searchType:  'CirrusSearch deepcategory',
    activeKeywords: [...activeBanKeywords],
  });

  // Fetch a randomly-ordered batch of files from the entire category tree.
  const candidates = await fetchDeepCategoryFiles(rootCategory, signal);

  debugLog('CANDIDATES', {
    rootCategory,
    total: candidates.length,
  });

  // ── Title-level filter ─────────────────────────────────────────────────
  // Reject any file whose title contains a globally- or category-banned
  // keyword. This mirrors the per-file check the old walk applied at each
  // depth level before adding a file to the pool.
  const filtered = candidates.filter(
    title => !isItemBanned(title, activeBanKeywords)
  );

  debugLog('AFTER TITLE FILTER', {
    before: candidates.length,
    after:  filtered.length,
  });

  // Prefer files not yet shown this session; fall back to the full
  // filtered pool if everything has already been displayed.
  const unseenPool = filtered.filter(t => !shownTitles.has(t));
  const pool = unseenPool.length > 0 ? unseenPool : filtered;

  if (pool.length === 0) {
    throw new Error(
      'Could not find a suitable image in this category. Try again.'
    );
  }

  // Uniform random selection from the filtered pool.
  // No depth weighting is needed — CirrusSearch already traverses all
  // depths and srsort=random provides variety across repeated clicks.
  const title = pool[Math.floor(Math.random() * pool.length)];

  debugLog('SELECTION', {
    rootCategory,
    totalCandidates:    candidates.length,
    filteredCandidates: filtered.length,
    unseenCandidates:   unseenPool.length,
    candidatesUsed:     pool.length,
    selected:           title,
    activeKeywords:     [...activeBanKeywords],
  });

  return {
    title,
    activeBanKeywords: [...activeBanKeywords],
    walkTrace: [{
      category:         `Category:${rootCategory}`,
      searchType:       'deepcategory (CirrusSearch)',
      candidatesFound:  candidates.length,
      afterTitleFilter: filtered.length,
      activeKeywords:   [...activeBanKeywords],
    }],
  };
}

/**
 * Issues a CirrusSearch query for files anywhere in the deep category
 * tree rooted at `categoryName` and returns their File: titles.
 *
 * Key parameters:
 *   deepcategory:"<name>"  – Wikimedia CirrusSearch extension; recurses
 *                            into all subcategories automatically, so no
 *                            manual depth loop is needed.
 *   srnamespace=6          – File namespace only (no articles, talk pages).
 *   srsort=random          – Re-randomises the result page on every call,
 *                            giving variety across repeated clicks.
 *   srlimit=CIRRUS_SEARCH_LIMIT – Pool size for title filtering + selection.
 */
async function fetchDeepCategoryFiles(categoryName, signal) {
  const params = new URLSearchParams({
    action:      'query',
    list:        'search',
    srsearch:    `deepcategory:"${categoryName}"`,
    srnamespace: '6',
    srsort:      'random',
    srlimit:     String(CIRRUS_SEARCH_LIMIT),
    srinfo:      '',
    srprop:      'title',
    format:      'json',
    origin:      '*',
  });

  const resp = await fetch(
    `${API_BASE}?${params}`,
    {
      headers: {
        'Api-User-Agent': USER_AGENT,
      },
      signal,
    }
  );

  if (resp.status === 429) {
    await handleRateLimit(resp, signal);
    return fetchDeepCategoryFiles(categoryName, signal);
  }

  if (!resp.ok) {
    throw new Error(`CirrusSearch API HTTP ${resp.status}`);
  }

  const data = await resp.json();
  return (data?.query?.search ?? []).map(r => r.title);
}

// ─── API helpers ──────────────────────────────────────────────────────────

async function handleRateLimit(resp, signal) {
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

/**
 * Fetches image info for a single file title.
 *
 * Returns an object including extmetadata so that
 * isMetadataBanned() can inspect description, categories, etc.
 */
async function fetchImageInfo(title, signal) {
  const params = new URLSearchParams({
    action:     'query',
    titles:     title,
    prop:       'imageinfo',
    iiprop:     'url|extmetadata|mime',
    iiurlwidth: '800',
    format:     'json',
    origin:     '*',
  });

  const resp = await fetch(
    `${API_BASE}?${params}`,
    {
      headers: {
        'Api-User-Agent': USER_AGENT,
      },
      signal,
    }
  );

  if (resp.status === 429) {
    await handleRateLimit(
      resp,
      signal
    );

    return fetchImageInfo(
      title,
      signal
    );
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

  const RENDERABLE = [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/svg+xml',
    // image/tiff intentionally excluded
  ];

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

// ─── Rendering ────────────────────────────────────────────────────────────

function renderImage({
  src,
  pageUrl,
  title,
  description,
  author,
  license
}) {
  const clean = html => {
    // DOMParser builds an inert document, so markup in the metadata never runs.
    return new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
  };

  const img = document.createElement('img');

  img.src = src;
  img.alt = title;

  img.onerror = () => {
    container.innerHTML =
      '<p>Image failed to load. Try again.</p>';
  };

  const caption =
    document.createElement('figcaption');

  const link =
    document.createElement('a');

  link.href = pageUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = title;

  caption.appendChild(link);

  const meta = [];

  if (author) {
    meta.push(
      `Author: ${clean(author)}`
    );
  }

  if (license) {
    meta.push(
      `License: ${license}`
    );
  }

  if (meta.length) {
    const small =
      document.createElement('small');

    small.style.display = 'block';

    small.textContent =
      meta.join(' · ');

    caption.appendChild(small);
  }

  container.appendChild(img);
  container.appendChild(caption);
}

function setStatus(msg) {
  status.textContent = msg;
}
