import { GLOBAL_BANNED_KEYWORDS, CATEGORY_BANNED_KEYWORDS } from './banlist.js';

const USER_AGENT = 'WikimediaRandomImageViewer/1.0 (student project; tf563@drexel.edu)';
const API_BASE   = 'https://commons.wikimedia.org/w/api.php';

let lastRequestTime = 0;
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
const category    = document.getElementById('category');
const subcategory = document.getElementById('subcategory');
const customCategory = document.getElementById('custom-category');

const subcategories = {
  Animals: [
    ['birds',    'Birds'],
    ['reptilia', 'Reptiles'],
    ['mammals',  'Mammals'],
    ['fish',     'Fish'],
  ],
  Objects: [
    ['cities',   'Cities'],
    ['vehicles', 'Vehicles'],
    ['castle', 'Castles'],
    ['locations', 'Locations'],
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
    'mammalia',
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

    userSelectedCategory: subcategory.value,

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

  renderImage(imageInfo, randomTitle);
  setStatus('');
}


// ─── Category walk ────────────────────────────────────────────────────────

// How strongly deeper files are favored over shallow ones.
// Weight per file = (depth + 1) ^ DEPTH_WEIGHT_POWER.
const DEPTH_WEIGHT_POWER = 2;

/**
 * Performs the random category walk and returns:
 *   {
 *     title,
 *     selectedFromCategory,
 *     activeBanKeywords,
 *     walkTrace
 *   }
 *
 * walkTrace records the entire path taken during this attempt.
 */
async function fetchRandomTitle(signal) {
  // A typed custom category overrides the dropdown selection.
  const custom = customCategory.value
    .trim()
    .replace(/^Category:/i, '');

  const startingCategories = custom
    ? [custom]
    : categoryDefinitions[subcategory.value];

  const randomStartingCategory =
    startingCategories[
      Math.floor(Math.random() * startingCategories.length)
    ];

  let currentCategory =
    `Category:${randomStartingCategory}`;

  const MAX_DEPTH = 6;
  const filePool = [];

  // Stores the complete sequence of steps taken during this walk.
  const walkTrace = [];

  // Pre-seed active ban keywords from the user's current dropdown selection
  // so that the first category fetch is already filtered.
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
    category: category.value,
    subcategory: subcategory.value,
    startingCategory: currentCategory,
    maxDepth: MAX_DEPTH,
    activeKeywords: [...activeBanKeywords],
  });

  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const members = await fetchCategoryMembers(
      currentCategory,
      signal
    );

    debugLog('STEP', {
      depth,
      category: currentCategory,
      members: members.length,
    });

    // Filter files: skip any whose name contains a banned keyword.
    const files = members.filter(m =>
      m.type === 'file' &&
      !isItemBanned(m.title, activeBanKeywords)
    );

    // Filter subcategories: skip any whose name contains a banned keyword.
    const subcats = members.filter(m =>
      m.type === 'subcat' &&
      !isItemBanned(m.title, activeBanKeywords)
    );

    debugLog('STEP RESULT', {
      depth,
      category: currentCategory,
      filesFound: files.length,
      subcategoriesFound: subcats.length,
      poolSizeBeforeAdd: filePool.length,
    });

    // Record this entire walk step.
    walkTrace.push({
      depth,
      category: currentCategory,
      membersFound: members.length,
      filesFound: files.length,
      subcategoriesFound: subcats.length,
      activeKeywords: [...activeBanKeywords],
    });

    // Every non-banned file at this depth is eligible for selection.
    //
    // Store the source category with each file so we can later identify
    // exactly which Wikimedia category supplied the selected image.
    for (const f of files) {
      filePool.push({
        title: f.title,
        depth,
        sourceCategory: currentCategory,
      });
    }

    // No (non-banned) subcategories left — this is effectively a leaf.
    if (subcats.length === 0) {
      walkTrace[walkTrace.length - 1].stopped =
        'no eligible subcategories';

      break;
    }

    // Pick a random (non-banned) subcategory to descend into.
    const chosen = subcats[
      Math.floor(Math.random() * subcats.length)
    ];

    // Record which subcategory this step selected.
    walkTrace[
      walkTrace.length - 1
    ].chosenSubcategory = chosen.title;

    debugLog('DESCEND', {
      from: currentCategory,
      to: chosen.title,
      depth,
    });

    // Accumulate ban keywords from the chosen subcategory BEFORE descending.
    getKeywordsForCategory(chosen.title).forEach(
      kw => activeBanKeywords.add(kw)
    );

    debugLog(
      'ACTIVE KEYWORDS',
      [...activeBanKeywords]
    );

    currentCategory = chosen.title;
  }

  if (filePool.length === 0) {
    throw new Error(
      'Could not find an image in this category. Try again.'
    );
  }

  // Prefer files not already shown this session.
  // Fall back to the full pool if necessary.
  const unseenPool = filePool.filter(
    f => !shownTitles.has(f.title)
  );

  const pool = unseenPool.length > 0
    ? unseenPool
    : filePool;

  // Returns the complete selected file object rather than only its title.
  const selectedFile = weightedRandomFile(pool);

  debugLog('SELECTION', {
    selected: selectedFile.title,

    // Exact Wikimedia category that contained the selected file.
    selectedFromCategory: selectedFile.sourceCategory,

    // Depth where the selected file entered the candidate pool.
    selectedAtDepth: selectedFile.depth,

    // Category where the walk itself eventually ended.
    walkEndedAtCategory: currentCategory,

    totalCandidates: filePool.length,
    unseenCandidates: unseenPool.length,
    candidatesUsed: pool.length,

    activeKeywords: [...activeBanKeywords],
  });

  return {
    title: selectedFile.title,

    selectedFromCategory:
      selectedFile.sourceCategory,

    activeBanKeywords:
      [...activeBanKeywords],

    walkTrace,
  };
}


/**
 * Selects a file using depth-weighted randomness.
 *
 * Returns the COMPLETE selected file object:
 *
 * {
 *   title,
 *   depth,
 *   sourceCategory
 * }
 */
function weightedRandomFile(pool) {
  const weights = pool.map(
    ({ depth }) =>
      Math.pow(depth + 1, DEPTH_WEIGHT_POWER)
  );

  const totalWeight = weights.reduce(
    (sum, w) => sum + w,
    0
  );

  let r = Math.random() * totalWeight;

  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];

    if (r <= 0) {
      return pool[i];
    }
  }

  // Floating-point safety net; should basically never be reached.
  return pool[pool.length - 1];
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
