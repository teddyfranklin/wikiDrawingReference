// ─── Ban-list helpers ──────────────────────────────────────────────────────

import { GLOBAL_BANNED_KEYWORDS, CATEGORY_BANNED_KEYWORDS } from './banlist.js';
import { debugLog } from './config.js';

/**
 * Returns the keywords from CATEGORY_BANNED_KEYWORDS whose keys are found
 * as case-insensitive substrings of `categoryName`.
 *
 * Example: 'Birds of Europe' contains 'Birds', so the Birds keyword list
 * is returned (along with any other matching keys).
 */
export function getKeywordsForCategory(categoryName) {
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
export function isItemBanned(text, activeBanKeywords) {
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
export function stripHtml(html) {
  // DOMParser builds an inert document, so markup in the metadata never runs.
  return new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
}

/**
 * Checks the final selected image's metadata against the global ban list
 * AND the active keywords returned by the search algorithm.
 *
 * Fields checked:
 *   • File title
 *   • ImageDescription
 *   • Categories
 *   • ObjectName
 */
export function isMetadataBanned(imageInfo, title, activeBanKeywords) {
  const combined = [
    title,
    stripHtml(imageInfo.extmetadata?.ImageDescription?.value ?? ''),
    stripHtml(imageInfo.extmetadata?.Categories?.value ?? ''),
    stripHtml(imageInfo.extmetadata?.ObjectName?.value ?? ''),
  ].join(' ');

  return isItemBanned(combined, activeBanKeywords);
}
