// Category search: as the user types in the category box, show up to 10
// Wikimedia Commons category names below it, most relevant first.
// Picking one fills the box (script.js reads the box's value).

const API_BASE    = 'https://commons.wikimedia.org/w/api.php';
const MAX_RESULTS = 10;
const DEBOUNCE_MS = 250;

const input   = document.getElementById('custom-category');
const results = document.getElementById('category-results');

let timer = null;
let controller = null;
let items = [];

function setOpen(isOpen) {
  results.classList.toggle('is-open', isOpen);
  input.setAttribute('aria-expanded', isOpen);
}

function showNote(text) {
  results.replaceChildren();
  const li = document.createElement('li');
  li.className = 'search-note';
  li.textContent = text;
  results.append(li);
  setOpen(true);
}

function showResults(names) {
  results.replaceChildren();
  items = names.map(name => {
    const li  = document.createElement('li');
    const btn = document.createElement('button');
    li.setAttribute('role', 'none');
    btn.type = 'button';
    btn.className = 'dropdown-option';
    btn.setAttribute('role', 'option');
    btn.textContent = name;
    btn.title = name;
    btn.addEventListener('click', () => {
      input.value = name;
      setOpen(false);
      input.focus();
    });
    li.append(btn);
    results.append(li);
    return btn;
  });
  setOpen(true);
}

// list=search is ordered by relevance by default. Namespace 14 = Category.
async function searchCategories(term, signal) {
  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srsearch: term,
    srnamespace: '14',
    srlimit: String(MAX_RESULTS),
    srprop: '',
    format: 'json',
    origin: '*',
  });
  const resp = await fetch(`${API_BASE}?${params}`, { signal });
  if (!resp.ok) throw new Error(`Search HTTP ${resp.status}`);
  const data = await resp.json();
  return data.query.search.map(r => r.title.replace(/^Category:/i, ''));
}

async function runSearch() {
  const term = input.value.trim().replace(/^Category:/i, '');
  controller?.abort();
  if (!term) { setOpen(false); return; }

  controller = new AbortController();
  try {
    const names = await searchCategories(term, controller.signal);
    if (names.length) showResults(names);
    else showNote('No matching categories');
  } catch (err) {
    if (err.name !== 'AbortError') showNote('Search failed');
  }
}

input.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(runSearch, DEBOUNCE_MS);
});

input.addEventListener('focus', () => {
  if (results.children.length && input.value.trim()) setOpen(true);
});

input.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    setOpen(false);
  } else if (event.key === 'ArrowDown' && items.length) {
    event.preventDefault();
    setOpen(true);
    items[0].focus();
  }
});

results.addEventListener('keydown', event => {
  const i = items.indexOf(document.activeElement);
  if (i === -1) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    items[Math.min(i + 1, items.length - 1)].focus();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    (i === 0 ? input : items[i - 1]).focus();
  } else if (event.key === 'Escape') {
    setOpen(false);
    input.focus();
  }
});

document.addEventListener('click', event => {
  if (!input.parentElement.contains(event.target)) setOpen(false);
});
