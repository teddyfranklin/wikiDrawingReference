// ─── Category walk ────────────────────────────────────────────────────────
//
// Proprietary random walk: starting at the root category, repeatedly fetch
// its members, collect every non-banned file into a pool, then descend into
// a random non-banned subcategory. The final pick is depth-weighted so that
// files found deeper in the tree are favored over shallow ones.

import { debugLog } from '../config.js';
import { apiFetch, handleRateLimit } from '../api.js';
import { getKeywordsForCategory, isItemBanned } from '../filters.js';

export const name = 'walk';

// cap how many 500-item pages we fetch per category level.
// 3 pages = up to 1,500 members considered at each level of the walk.
const MAX_PAGES_PER_CATEGORY = 3;

const MAX_DEPTH = 6;

// How strongly deeper files are favored over shallow ones.
// Weight per file = (depth + 1) ^ DEPTH_WEIGHT_POWER.
const DEPTH_WEIGHT_POWER = 2;

/**
 * Performs the random category walk.
 *
 * activeBanKeywords is a Set pre-seeded from the user's selection; keywords
 * from each subcategory are added to it as the walk descends.
 *
 * Returns:
 *   {
 *     title,
 *     selectedFromCategory,
 *     activeBanKeywords,
 *     walkTrace
 *   }
 *
 * walkTrace records the entire path taken during this attempt.
 */
export async function fetchRandomTitle({
  rootCategory,
  activeBanKeywords,
  shownTitles,
  signal,
}) {
  let currentCategory = `Category:${rootCategory}`;

  const filePool = [];

  // Stores the complete sequence of steps taken during this walk.
  const walkTrace = [];

  debugLog('WALK START', {
    startingCategory: currentCategory,
    maxDepth: MAX_DEPTH,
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
    walkTrace[walkTrace.length - 1].chosenSubcategory = chosen.title;

    debugLog('DESCEND', {
      from: currentCategory,
      to: chosen.title,
      depth,
    });

    // Accumulate ban keywords from the chosen subcategory BEFORE descending.
    getKeywordsForCategory(chosen.title).forEach(
      kw => activeBanKeywords.add(kw)
    );

    debugLog('ACTIVE KEYWORDS', [...activeBanKeywords]);

    currentCategory = chosen.title;
  }

  if (filePool.length === 0) {
    throw new Error(
      'Could not find an image in this category. Try again.'
    );
  }

  // Never repeat an image within a session. If every candidate has
  // been shown, throw so the caller requests another walk.
  const unseenPool = filePool.filter(
    f => !shownTitles.has(f.title)
  );

  if (unseenPool.length === 0) {
    throw new Error(
      'No unseen images found in this walk.'
    );
  }

  // Returns the complete selected file object rather than only its title.
  const selectedFile = weightedRandomFile(unseenPool);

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

    activeKeywords: [...activeBanKeywords],
  });

  return {
    title: selectedFile.title,
    selectedFromCategory: selectedFile.sourceCategory,
    activeBanKeywords: [...activeBanKeywords],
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
    ({ depth }) => Math.pow(depth + 1, DEPTH_WEIGHT_POWER)
  );

  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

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

async function fetchCategoryMembers(categoryTitle, signal) {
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
      params.set('cmcontinue', continueToken);
    }

    const resp = await apiFetch(params, signal);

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

    continueToken = data?.continue?.cmcontinue ?? null;

    pageCount++;

  } while (
    continueToken &&
    pageCount < MAX_PAGES_PER_CATEGORY
  );

  return allMembers;
}
