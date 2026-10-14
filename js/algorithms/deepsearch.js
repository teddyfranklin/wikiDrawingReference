// ─── CirrusSearch deepcategory ────────────────────────────────────────────
//
// Uses Wikimedia's CirrusSearch `deepcategory:` filter, which recurses the
// whole category tree server-side and returns a randomly sorted batch of
// files. A uniform random pick is made from the batch after title filtering.

import { debugLog } from '../config.js';
import { apiFetch, handleRateLimit } from '../api.js';
import { isItemBanned } from '../filters.js';

export const name = 'deepsearch';

// How many files CirrusSearch returns per deepcategory query.
// srsort=random re-shuffles the result set on every request, so each
// request draws from a fresh random pool of up to this many candidates.
const CIRRUS_SEARCH_LIMIT = 50;

/**
 * Selects a random file title from the deep category tree rooted at
 * rootCategory using CirrusSearch's deepcategory: filter.
 *
 * Returns:
 *   {
 *     title,             – chosen File: title
 *     activeBanKeywords,
 *     walkTrace          – single-step trace for the METADATA CHECK log
 *   }
 */
export async function fetchRandomTitle({
  rootCategory,
  activeBanKeywords,
  shownTitles,
  signal,
}) {
  debugLog('SEARCH START', {
    rootCategory,
    searchType: 'CirrusSearch deepcategory',
  });

  // Fetch a randomly-ordered batch of files from the entire category tree.
  const candidates = await fetchDeepCategoryFiles(rootCategory, signal);

  debugLog('CANDIDATES', {
    rootCategory,
    total: candidates.length,
  });

  // ── Title-level filter ─────────────────────────────────────────────────
  // Reject any file whose title contains a globally- or category-banned
  // keyword.
  const filtered = candidates.filter(
    title => !isItemBanned(title, activeBanKeywords)
  );

  debugLog('AFTER TITLE FILTER', {
    before: candidates.length,
    after:  filtered.length,
  });

  // Never repeat an image within a session. If every candidate has
  // been shown, throw so the caller requests another search.
  const unseenPool = filtered.filter(t => !shownTitles.has(t));

  if (unseenPool.length === 0) {
    throw new Error(
      'No unseen images found in this search.'
    );
  }

  // Uniform random selection from the filtered pool.
  // No depth weighting is needed — CirrusSearch already traverses all
  // depths and srsort=random provides variety across repeated requests.
  const title = unseenPool[Math.floor(Math.random() * unseenPool.length)];

  debugLog('SELECTION', {
    rootCategory,
    totalCandidates:    candidates.length,
    filteredCandidates: filtered.length,
    unseenCandidates:   unseenPool.length,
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
 *   deepcategory:"<name>"  – recurses into all subcategories automatically,
 *                            so no manual depth loop is needed.
 *   srnamespace=6          – File namespace only.
 *   srsort=random          – Re-randomises the result page on every call.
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

  const resp = await apiFetch(params, signal);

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
