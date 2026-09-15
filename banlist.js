/**
 * banlist.js
 *
 * Content-filtering keyword lists for the Wikimedia Random Image viewer.
 * Import this file into index.html (which must use <script type="module">).
 *
 * ── How matching works ────────────────────────────────────────────────────
 * Both lists use CASE-INSENSITIVE SUBSTRING matching, so a keyword like
 * 'injur' catches 'injured', 'injuries', 'injury', etc. without needing
 * every variant listed explicitly.
 *
 * ── GLOBAL_BANNED_KEYWORDS ───────────────────────────────────────────────
 * Checked against every category name, every file name, and the final
 * image's metadata at ALL depths. A match at any point causes the item
 * to be skipped unconditionally.
 *
 * ── CATEGORY_BANNED_KEYWORDS ─────────────────────────────────────────────
 * Per-context keyword lists. A key is matched (as a substring) against
 * category names encountered during the random walk. When a category name
 * contains a key, that key's keywords are added to the ACTIVE BAN SET and
 * remain active for every category name, file name, and metadata field
 * encountered from that point onward in the descent.
 *
 * Accumulation is additive: if the walk passes through both 'Animals' and
 * 'Mammals', both keyword sets are active simultaneously.
 *
 * Keys are matched as substrings, so 'Birds' matches 'Category:Waterbirds'
 * and 'Birds of Europe'. Keep this in mind when naming keys.
 *
 * To add rules for a new top-level or nested category, simply add a new
 * key to CATEGORY_BANNED_KEYWORDS. No other file needs to change.
 */

// ── Global ban list ───────────────────────────────────────────────────────

export const GLOBAL_BANNED_KEYWORDS = [

  // Remains / carcasses
  'roadkill',
  'carcass',
  'corpse',

  // Graphic physical harm
  'mutilat',   // mutilated, mutilation
  'dissect',   // dissected, dissection
  'vivisect',  // vivisected, vivisection
  'autopsy',
  'slaughter',
  'torture',
  'disease',
  'tumor',
  'illness',
  'infect',
  'infus',
  'burn',
  'abuse',


  // End-of-life procedures
  'euthanis',  // euthanasia (British spelling)
  'euthaniz',  // euthanized, euthanization (American spelling)

  // Generally irrelevant for most categories. Might be overly aggressive since this is short for a substring.
  'map',
  'named after',
];

// ── Per-category ban lists ────────────────────────────────────────────────

export const CATEGORY_BANNED_KEYWORDS = {

  // ── Animals (top-level) ────────────────────────────────────────────────
  // Activates for any category whose name contains 'animals' (case-insensitive).
  Animals: [

    // Harm & death
    'injur',     // injured, injuries, injury
    'wound',     // wounded, wounds
    'dead',      // dead bird, dead fish ...
    'death',
    'dying',
    'bleed',     // bleeding, bleeds
    'blood',
    'abuse',     // animal abuse
    'cruelty',   // animal cruelty
    'starv',     // starving, starvation
    'fight',

    // Remains (less specific than the global list)
    'skull',
    'skeleton',
    'bone',
    'collection',
    'specimen',

    // non-photographic content
    'named after',   // "Birds named after scientists", etc.
    'as food',
    'as symbols',
    'in culture',
    'stamps',        // postage-stamp collections
    'taxidermy',
    'trophy',
    'hunting',
    'poaching',

  ],

  // ── Birds ──────────────────────────────────────────────────────────────
  // Extends the Animals rules. Add bird-specific terms here.
  Birds: [
    'mounted',       // mounted specimens
  ],

  // ── Mammals ────────────────────────────────────────────────────────────
  // Extends the Animals rules. Add mammal-specific terms here.
  Mammals: [
    'fur',
    'pelt',
    'hide',
    'ivory',
    'human',
  ],

  // ── Reptilia ───────────────────────────────────────────────────────────
  // Extends the Animals rules. Add reptile-specific terms here.
  Reptilia: [
    // e.g. 'preserved specimens', 'in formaldehyde'
  ],

  // ── Fish ───────────────────────────────────────────────────────────────
  // Extends the Animals rules. Add fish-specific terms here.
  Fish: [
    // e.g. 'fish kill'  (already caught by 'kill' if you add it to Animals,
    // but kept here as a placeholder for future fish-specific rules)
  ],

  // ── Objects (top-level) ────────────────────────────────────────────────
  // Activates for any category whose name contains 'objects' (case-insensitive).
  Objects: [
    'weapon',
    'firearm',
    'ammunition',
    'explosive',
    'bomb',
    'grenade',
    'landmine',
    'gun',
    'rifle',
    'pistol',
    'knife',      // combat / tactical knives; adjust if you add a Cutlery category
  ],

  // ── Places ─────────────────────────────────────────────────────────────
  // Extends the Objects rules. Add place-specific terms here.
  Places: [
    // e.g. 'crime scene', 'disaster'
  ],

  // ── Vehicles ───────────────────────────────────────────────────────────
  // Extends the Objects rules. Add vehicle-specific terms here.
  Vehicles: [
    'wreck',      // crash wreckage / accident scenes
    'crash',
    'accident',
  ],

};
