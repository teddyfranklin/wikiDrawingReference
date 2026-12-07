import { GLOBAL_BANNED_KEYWORDS, CATEGORY_BANNED_KEYWORDS } from './banlist.js';

const USER_AGENT = 'WikimediaRandomImageViewer/1.0 (student project; tf563@drexel.edu)';
const API_BASE   = 'https://commons.wikimedia.org/w/api.php';

const MIN_INTERVAL  = 1000;

// cap how many 500-item pages we fetch per category level.
// 3 pages = up to 1,500 members considered at each level of the walk.
const MAX_PAGES_PER_CATEGORY = 3;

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
const captionEl   = document.getElementById('caption');
const category    = document.getElementById('category');
const customCategory = document.getElementById('custom-category');
const imageCount  = document.getElementById('image-count');
const imageTime   = document.getElementById('image-time');
const setupEl     = document.getElementById('setup');
const sessionEl   = document.getElementById('session');
const progressEl  = document.getElementById('progress');
const timerEl     = document.getElementById('timer');
const rerollBtn   = document.getElementById('reroll');
const pauseBtn    = document.getElementById('pause');
const endBtn      = document.getElementById('end');
const backBtn     = document.getElementById('back');
const forwardBtn  = document.getElementById('forward');

// Image filter checkboxes → class applied to the image container.
const IMAGE_FILTERS = {
  'filter-bw':        'filter-bw',
  'filter-greyscale': 'filter-greyscale',
  'filter-grid':      'filter-grid',
};

const MAX_REROLLS = 3;

// Current session state, or null when on the initial screen.
let session = null;

// Wait for the press to spring back before switching to the session screen.
btn.addEventListener('click', () => setTimeout(startSession, 250));
rerollBtn.addEventListener('click', reroll);
pauseBtn.addEventListener('click', togglePause);
endBtn.addEventListener('click', endSession);

// Home title returns to the setup screen, ending any session in progress.
document.getElementById('home').addEventListener('click', () => {
  if (session) endSession();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
backBtn.addEventListener('click', () => skipTo(session.index - 1));
forwardBtn.addEventListener('click', () => skipTo(session.index + 1));

// ─── Session flow ─────────────────────────────────────────────────────────

function startSession() {
  shownTitles.clear();

  session = {
    total:       parseInt(imageCount.value),
    seconds:     parseInt(imageTime.value),
    index:       1,
    rerollsLeft: MAX_REROLLS,
    remaining:   0,
    paused:      false,
    loading:     false,
    timer:       null,
    history:     [],   // image shown in each round, so skipping back can revisit it
  };

  for (const [id, className] of Object.entries(IMAGE_FILTERS)) {
    container.classList.toggle(className, document.getElementById(id).checked);
  }

  setupEl.hidden = true;
  sessionEl.hidden = false;
  pauseBtn.textContent = 'Pause';
  pauseBtn.setAttribute('aria-pressed', 'false');

  showImage();
}

function endSession() {
  if (currentController) currentController.abort();
  if (session) clearInterval(session.timer);

  session = null;
  container.innerHTML = '';
  captionEl.innerHTML = '';
  setStatus('');

  sessionEl.hidden = true;
  setupEl.hidden = false;
}

function updateSessionUI() {
  progressEl.textContent = `Image ${session.index}/${session.total}`;
  timerEl.textContent = `${session.remaining}s remaining`;
  rerollBtn.textContent = `Reroll (${session.rerollsLeft})`;
  rerollBtn.disabled = session.rerollsLeft === 0 || session.loading;
  backBtn.disabled = session.index <= 1 || session.loading;
  forwardBtn.disabled = session.index >= session.total || session.loading;
}

function skipTo(index) {
  if (session.loading || index < 1 || index > session.total) return;

  session.index = index;
  showImage(true);
}

function togglePause() {
  session.paused = !session.paused;
  pauseBtn.textContent = session.paused ? 'Play' : 'Pause';
  pauseBtn.setAttribute('aria-pressed', String(session.paused));
}

function reroll() {
  if (session.rerollsLeft === 0 || session.loading) return;

  session.rerollsLeft--;
  showImage();
}

// Loads and shows the image for the current round, then starts its timer.
// Keeps requesting until the image is displayed or the session ends.
// With useHistory, an image the round already has is re-shown instead.
async function showImage(useHistory = false) {
  const s = session;

  clearInterval(s.timer);
  if (currentController) currentController.abort();

  currentController = new AbortController();
  const { signal } = currentController;

  s.loading = true;
  s.remaining = s.seconds;

  container.innerHTML = '';
  captionEl.innerHTML = '';

  updateSessionUI();
  setStatus('Finding a random image…');

  const cached = useHistory && s.history[s.index - 1];

  if (cached) {
    renderImage(cached);
  } else {
    while (true) {
      try {
        s.history[s.index - 1] = await findAndRenderImage(signal, 0);
        break;
      } catch (err) {
        if (err.name === 'AbortError') return;

        console.error(err);
        setStatus(`${err.message} Trying again…`);

        await new Promise(resolve => setTimeout(resolve, MIN_INTERVAL));
        if (signal.aborted) return;
      }
    }
  }

  setStatus('');
  s.loading = false;

  // If the image fails to load, replace it.
  const img = container.querySelector('img');

  if (img) {
    const replace = () => {
      if (session === s && !s.loading) showImage();
    };

    img.onerror = replace;
    if (img.complete && !img.naturalWidth) replace();
  }

  updateSessionUI();

  s.timer = setInterval(() => {
    if (s.paused) return;

    s.remaining--;
    updateSessionUI();

    if (s.remaining <= 0) {
      clearInterval(s.timer);

      if (s.index >= s.total) {
        endSession();
      } else {
        s.index++;
        showImage(true);
      }
    }
  }, 1000);
}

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
 * AND the keywords accumulated during the category walk.
 *
 * Fields checked:
 *   • File title
 *   • ImageDescription
 *   • Categories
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

/**
 * Attempts to find and render one suitable (non-banned) image.
 *
 * If the chosen image is rejected — by the ban lists during the walk,
 * by a non-renderable MIME type, or by the final metadata check — the
 * function retries automatically up to MAX_FILTER_RETRIES times.
 */
/**
 * Attempts to find and render one suitable (non-banned) image.
 *
 * If the chosen image is rejected — by the ban lists during the walk,
 * by a non-renderable MIME type, or by the final metadata check — the
 * function retries automatically up to MAX_FILTER_RETRIES times.
 */
 async function findAndRenderImage(signal, attempt) {
  if (attempt > MAX_FILTER_RETRIES) {
    throw new Error(
      'Could not find a suitable image after several tries. Please try again.'
    );
  }

  // fetchRandomTitle returns the chosen title, the exact category
  // containing that file, active keywords, and the complete walk trace.
  const {
    title: randomTitle,
    selectedFromCategory,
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
  // selectedFromCategory is the exact Wikimedia Commons category
  // whose member list contained the file ultimately selected.
  //
  // walk contains every category examined during this attempt,
  // including the number of members found, the number of files and
  // subcategories that survived filtering, the active keywords at
  // that point, and the subcategory selected for the next step.
  debugLog('METADATA CHECK', {
    title: randomTitle,

    selectedFromCategory,

    walk: walkTrace,

    userSelectedCategory: category.value,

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

  // Final ban check: inspect the image's own metadata before rendering.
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

  renderImage(imageInfo);

  return imageInfo;
}


// ─── Image sources ────────────────────────────────────────────────────────

const SEARCH_BATCH = 20;
const POTD_BATCH   = 10;
const POTD_START   = Date.UTC(2004, 4, 14);   // first Commons picture of the day

// CirrusSearch queries for each selectable source. A typed custom category
// is combined with "Quality images" instead (see fetchRandomTitle).
const SEARCH_QUERIES = {
  quality:  'incategory:"Quality images"',
  featured: 'incategory:"Featured pictures on Wikimedia Commons"',
};

const FPC_PREFIX = 'Commons:Featured picture candidates/';

async function apiGet(params, signal) {
  while (true) {
    const resp = await fetch(
      `${API_BASE}?${new URLSearchParams({ format: 'json', origin: '*', ...params })}`,
      { headers: { 'Api-User-Agent': USER_AGENT }, signal }
    );

    if (resp.status === 429) {
      await handleRateLimit(resp, signal);
      continue;
    }

    if (!resp.ok) throw new Error(`API HTTP ${resp.status}`);
    return resp.json();
  }
}

// Random file titles matching a search query (srsort=random).
async function searchRandomTitles(query, signal, namespace = 6) {
  const data = await apiGet({
    action:      'query',
    list:        'search',
    srsearch:    query,
    srnamespace: String(namespace),
    srsort:      'random',
    srlimit:     String(SEARCH_BATCH),
    srprop:      'size',
  }, signal);

  return (data?.query?.search ?? []).map(r => r.title);
}

// Picture of the day lives on date-named templates, e.g. Template:Potd/2020-05-05.
async function randomPotdTitles(signal) {
  const now = Date.now();
  const dates = new Set();

  while (dates.size < POTD_BATCH) {
    const d = new Date(POTD_START + Math.random() * (now - POTD_START));
    dates.add(d.toISOString().slice(0, 10));
  }

  const data = await apiGet({
    action:    'query',
    titles:    [...dates].map(d => `Template:Potd/${d}`).join('|'),
    prop:      'revisions',
    rvprop:    'content',
    rvslots:   'main',
  }, signal);

  const titles = [];

  for (const page of Object.values(data?.query?.pages ?? {})) {
    const text = page.revisions?.[0]?.slots?.main?.['*'] ?? '';
    const m = text.match(/\{\{\s*Potd filename\s*\|\s*(?:1\s*=)?\s*([^|\n}]+?)\s*(?:\n|\||\}\})/i);
    if (m) titles.push(`File:${m[1].trim()}`);
  }

  return titles;
}

/**
 * Picks one random, unseen, non-banned file title from the selected source.
 * Returns the same shape the rest of the app expects.
 */
async function fetchRandomTitle(signal) {
  const custom = customCategory.value.trim().replace(/^Category:/i, '');
  // No filter chosen falls back to quality images.
  const filter = category.value || 'quality';
  let source = filter;
  let candidates;

  if (custom) {
    ({ source, candidates } = await customCategoryTitles(custom, signal));
  } else if (filter === 'potd') {
    candidates = await randomPotdTitles(signal);
  } else if (filter === 'fpc') {
    candidates = (await searchRandomTitles(
      `prefix:"${FPC_PREFIX}File:"`, signal, 4
    )).map(t => t.slice(FPC_PREFIX.length));
  } else {
    candidates = await searchRandomTitles(SEARCH_QUERIES[filter], signal);
  }

  const none = new Set();
  const usable = candidates.filter(
    t => !shownTitles.has(t) && !isItemBanned(t, none)
  );

  debugLog('SELECTION', { source, candidates: candidates.length, usable: usable.length });

  if (usable.length === 0) {
    throw new Error('No new images found for this selection.');
  }

  return {
    title: usable[Math.floor(Math.random() * usable.length)],
    selectedFromCategory: source,
    activeBanKeywords: [],
    walkTrace: [],
  };
}

// ─── Custom categories ────────────────────────────────────────────────────

// Strategies for a typed category, best first. Quality images are preferred,
// but many categories have none, and deepcat times out on very large trees
// (e.g. CommonsRoot), so fall back to wider searches and then a random walk.
const CUSTOM_STRATEGIES = [
  { label: 'quality images in tree', query: c => `incategory:"Quality images" deepcat:"${c}"` },
  { label: 'any file in tree',       query: c => `deepcat:"${c}"` },
  { label: 'files in category',      query: c => `incategory:"${c}"` },
  { label: 'random walk',            walk: true },
];

// Max category pages the random walk fetches before giving up.
const MAX_WALK_FETCHES = 25;

// Remembers which strategy worked for a category, so later rounds
// skip straight to it instead of repeating searches that came back empty.
const customStrategyCache = new Map();

async function customCategoryTitles(custom, signal) {
  const name  = custom.replace(/"/g, '');
  const start = customStrategyCache.get(name) ?? 0;

  for (let i = start; i < CUSTOM_STRATEGIES.length; i++) {
    const strategy = CUSTOM_STRATEGIES[i];
    const candidates = strategy.walk
      ? await walkCategoryForFiles(`Category:${name}`, signal)
      : await searchRandomTitles(strategy.query(name), signal);

    const fresh = candidates.filter(t => !shownTitles.has(t));
    debugLog('CUSTOM STRATEGY', { category: name, strategy: strategy.label, found: candidates.length, fresh: fresh.length });

    // Once the searches have all come up empty, go straight to walking next time.
    if (fresh.length || strategy.walk) customStrategyCache.set(name, i);
    if (fresh.length) {
      return { source: `${strategy.label}: Category:${name}`, candidates };
    }
  }

  throw new Error(`No images found in Category:${name}. Check the spelling.`);
}

// Descends random subcategories until it reaches one that holds unseen
// files, then returns those file titles. Dead ends (categories with no
// files and no subcategories, e.g. gallery-page categories) are skipped
// by backing up and trying a different subcategory.
async function walkCategoryForFiles(categoryTitle, signal) {
  // Each stack entry is a category plus the subcategories not yet tried.
  const stack   = [];
  const visited = new Set([categoryTitle]);
  let current   = categoryTitle;

  for (let fetches = 0; fetches < MAX_WALK_FETCHES; fetches++) {
    const members = await fetchCategoryMembers(current, signal);
    const files   = members
      .filter(m => m.type === 'file' && !shownTitles.has(m.title))
      .map(m => m.title);
    const subcats = members
      .filter(m => m.type === 'subcat' && !visited.has(m.title) && !isItemBanned(m.title, []))
      .map(m => m.title);

    debugLog('WALK', { category: current, files: files.length, subcats: subcats.length });

    // Prefer stopping at files, but keep going sometimes so huge trees
    // don't always yield the same shallow category.
    if (files.length && (!subcats.length || Math.random() < 0.5)) return files;

    stack.push({ category: current, untried: subcats });

    // Back up past any categories whose subcategories are all used up.
    while (stack.length && !stack[stack.length - 1].untried.length) stack.pop();
    if (!stack.length) return [];

    const { untried } = stack[stack.length - 1];
    current = untried.splice(Math.floor(Math.random() * untried.length), 1)[0];
    visited.add(current);
  }

  return [];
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

async function fetchCategoryMembers(
  categoryTitle,
  signal
) {
  let allMembers    = [];
  let continueToken = null;
  let pageCount     = 0;

  do {
    const params = new URLSearchParams({
      action:  'query',
      list:    'categorymembers',
      cmtitle: categoryTitle,
      cmtype:  'file|subcat',
      cmprop:  'ids|title|type',
      cmlimit: '500',
      format:  'json',
      origin:  '*',
    });

    if (continueToken) {
      params.set(
        'cmcontinue',
        continueToken
      );
    }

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
      continue;
    }

    if (!resp.ok) {
      throw new Error(
        `Category API HTTP ${resp.status}`
      );
    }

    const data = await resp.json();

    allMembers = allMembers.concat(
      data?.query?.categorymembers ?? []
    );

    continueToken =
      data?.continue?.cmcontinue ?? null;

    pageCount++;

  } while (
    continueToken &&
    pageCount < MAX_PAGES_PER_CATEGORY
  );

  return allMembers;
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

  const link =
    document.createElement('a');

  link.href = pageUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = title;

  captionEl.appendChild(link);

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

    small.textContent =
      meta.join(' · ');

    captionEl.appendChild(small);
  }

  // Wrapper hugs the image so the grid overlay lines up with its edges.
  const wrap = document.createElement('div');
  wrap.className = 'image-wrap';
  wrap.appendChild(img);

  container.appendChild(wrap);
}

function setStatus(msg) {
  status.textContent = msg;
}
