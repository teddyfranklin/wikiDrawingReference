// ─── Timed drawing session app ────────────────────────────────────────────
//
// The image-selection algorithm is chosen by the page:
//   <body data-algorithm="walk">        – proprietary category walk
//   <body data-algorithm="deepsearch">  – CirrusSearch deepcategory

import {
  MIN_INTERVAL,
  MAX_FILTER_RETRIES,
  MAX_REROLLS,
  debugLog,
  subcategories,
  categoryDefinitions,
} from './config.js';
import { fetchImageInfo } from './api.js';
import { getKeywordsForCategory, isMetadataBanned, stripHtml } from './filters.js';
import { renderImage } from './render.js';
import { setStatus } from './status.js';
import * as walk from './algorithms/walk.js';
import * as deepsearch from './algorithms/deepsearch.js';

const ALGORITHMS = { walk, deepsearch };

const algorithm = ALGORITHMS[document.body.dataset.algorithm] ?? walk;

// track the AbortController for the current in-flight request chain.
let currentController = null;

// Titles already shown this session, so we can avoid repeats.
const shownTitles = new Set();

const btn         = document.getElementById('btn');
const container   = document.getElementById('image-container');
const category    = document.getElementById('category');
const subcategory = document.getElementById('subcategory');
const customCategory = document.getElementById('custom-category');
const imageCount  = document.getElementById('image-count');
const imageTime   = document.getElementById('image-time');
const atOnce      = document.getElementById('images-at-once');
const rerollWhich = document.getElementById('reroll-which');
const setupEl     = document.getElementById('setup');
const sessionEl   = document.getElementById('session');
const progressEl  = document.getElementById('progress');
const timerEl     = document.getElementById('timer');
const rerollBtn   = document.getElementById('reroll');
const pauseBtn    = document.getElementById('pause');
const endBtn      = document.getElementById('end');
const backBtn     = document.getElementById('back');
const forwardBtn  = document.getElementById('forward');

// Current session state, or null when on the initial screen.
let session = null;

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

btn.addEventListener('click', startSession);
rerollBtn.addEventListener('click', reroll);
pauseBtn.addEventListener('click', togglePause);
endBtn.addEventListener('click', endSession);
backBtn.addEventListener('click', () => skipTo(session.index - 1));
forwardBtn.addEventListener('click', () => skipTo(session.index + 1));

// ─── Session flow ─────────────────────────────────────────────────────────

function startSession() {
  shownTitles.clear();

  session = {
    total:       parseInt(imageCount.value),
    perRound:    parseInt(atOnce.value),
    holders:     [],   // one element per image shown at once
    seconds:     parseInt(imageTime.value),
    index:       1,
    rerollsLeft: MAX_REROLLS,
    remaining:   0,
    paused:      false,
    loading:     false,
    timer:       null,
    history:     [],   // images shown in each round, so skipping back can revisit them
  };

  rerollWhich.innerHTML = '';
  for (let i = 1; i <= session.perRound; i++) {
    const option = document.createElement('option');
    option.value = String(i - 1);
    option.textContent = `Image ${i}`;
    rerollWhich.appendChild(option);
  }
  rerollWhich.hidden = session.perRound === 1;

  setupEl.hidden = true;
  sessionEl.hidden = false;
  pauseBtn.textContent = 'Pause';

  showImage();
}

function endSession() {
  if (currentController) currentController.abort();
  if (session) clearInterval(session.timer);

  session = null;
  container.innerHTML = '';
  setStatus('');

  sessionEl.hidden = true;
  setupEl.hidden = false;
}

function updateSessionUI() {
  progressEl.textContent = `${session.perRound > 1 ? 'Round' : 'Image'} ${session.index} of ${session.total}`;
  timerEl.textContent = `${session.remaining}s remaining`;
  rerollBtn.textContent = `Reroll (${session.rerollsLeft} left)`;
  rerollBtn.disabled = session.rerollsLeft === 0 || session.loading;
  rerollWhich.disabled = rerollBtn.disabled;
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
}

function reroll() {
  if (session.rerollsLeft === 0 || session.loading) return;

  session.rerollsLeft--;
  showImage(false, session.perRound > 1 ? parseInt(rerollWhich.value) : 0);
}

// Loads and shows the images for the current round, then starts its timer.
// Keeps requesting until every image is displayed or the session ends.
// With useHistory, images the round already has are re-shown instead.
// With only (an image index), just that image is replaced.
async function showImage(useHistory = false, only = null) {
  const s = session;

  clearInterval(s.timer);
  if (currentController) currentController.abort();

  currentController = new AbortController();
  const { signal } = currentController;

  s.loading = true;
  s.remaining = s.seconds;

  if (only === null) {
    container.innerHTML = '';
    container.classList.toggle('multi', s.perRound > 1);
    s.holders = [];

    for (let i = 0; i < s.perRound; i++) {
      const slot = document.createElement('div');
      const holder = document.createElement('div');

      if (s.perRound > 1) {
        const label = document.createElement('div');
        label.textContent = `Image ${i + 1}`;
        slot.appendChild(label);
      }

      slot.appendChild(holder);
      container.appendChild(slot);
      s.holders.push(holder);
    }
  } else {
    s.holders[only].innerHTML = '';
  }

  updateSessionUI();
  setStatus('Finding a random image…');

  const round = s.history[s.index - 1] ??= [];
  const indices = only === null
    ? s.holders.map((_, i) => i)
    : [only];

  // Images load one at a time so two of them can never be the same file.
  for (const i of indices) {
    const cached = useHistory && round[i];

    if (cached) {
      renderImage(cached, s.holders[i]);
      continue;
    }

    while (true) {
      try {
        round[i] = await findAndRenderImage(signal, 0, s.holders[i]);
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

  // If an image fails to load, replace just that one.
  s.holders.forEach((holder, i) => {
    const img = holder.querySelector('img');
    if (!img) return;

    const replace = () => {
      if (session === s && !s.loading) showImage(false, i);
    };

    img.onerror = replace;
    if (img.complete && !img.naturalWidth) replace();
  });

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

// ─── Search setup ─────────────────────────────────────────────────────────

/**
 * Resolves the user's current selection into the input every algorithm
 * takes: one root category, plus ban keywords pre-seeded from the
 * selection so the first fetch is already filtered.
 */
function getSearchStart() {
  // A typed custom category overrides the dropdown selection.
  const custom = customCategory.value
    .trim()
    .replace(/^Category:/i, '');

  const startingCategories = custom
    ? [custom]
    : categoryDefinitions[subcategory.value.toLowerCase()];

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
    algorithm:   algorithm.name,
    category:    category.value,
    subcategory: subcategory.value,
    rootCategory,
    activeKeywords: [...activeBanKeywords],
  });

  return { rootCategory, activeBanKeywords };
}

// ─── Main flow ────────────────────────────────────────────────────────────

/**
 * Attempts to find and render one suitable (non-banned) image.
 *
 * If the chosen image is rejected — by the algorithm's title filtering,
 * by a non-renderable MIME type, or by the final metadata check — the
 * function retries automatically up to MAX_FILTER_RETRIES times.
 */
async function findAndRenderImage(signal, attempt, target) {
  if (attempt > MAX_FILTER_RETRIES) {
    throw new Error(
      'Could not find a suitable image after several tries. Please try again.'
    );
  }

  const {
    title: randomTitle,
    selectedFromCategory,
    activeBanKeywords,
    walkTrace
  } = await algorithm.fetchRandomTitle({
    ...getSearchStart(),
    shownTitles,
    signal,
  });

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

    return findAndRenderImage(signal, attempt + 1, target);
  }

  if (!imageInfo) {
    setStatus(
      `No image info found, trying another… ` +
      `(${attempt + 1}/${MAX_FILTER_RETRIES + 1})`
    );

    return findAndRenderImage(signal, attempt + 1, target);
  }

  // Final diagnostic object.
  //
  // selectedFromCategory (walk only) is the exact Wikimedia Commons
  // category whose member list contained the file ultimately selected.
  //
  // walk is the algorithm's trace: every category examined for the walk,
  // or the single CirrusSearch step for deepsearch.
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

    return findAndRenderImage(signal, attempt + 1, target);
  }

  // All checks passed — mark as shown and render.
  shownTitles.add(randomTitle);

  renderImage(imageInfo, target);

  return imageInfo;
}
