// ─── Shared configuration ─────────────────────────────────────────────────

export const USER_AGENT = 'WikimediaRandomImageViewer/1.0 (student project; tf563@drexel.edu)';
export const API_BASE   = 'https://commons.wikimedia.org/w/api.php';

export const MIN_INTERVAL = 1000;

// How many times findAndRenderImage will silently retry after a ban-list
// hit or non-renderable MIME type before surfacing an error to the user.
export const MAX_FILTER_RETRIES = 5;

export const MAX_REROLLS = 3;

// Set to false to disable walk/filter debugging logs.
const DEBUG_WALK = true;

export function debugLog(...args) {
  if (DEBUG_WALK) console.log('[Walk]', ...args);
}

export const subcategories = {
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

export const categoryDefinitions = {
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
