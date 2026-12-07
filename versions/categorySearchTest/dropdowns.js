// Custom dropdowns: open instantly, the arrow flips, and picking an option
// writes its value to the hidden input (which script.js reads) and closes.

const dropdowns = [...document.querySelectorAll('.dropdown')];

function setOpen(dropdown, isOpen) {
  dropdown.classList.toggle('is-open', isOpen);
  dropdown.querySelector('.dropdown-button').setAttribute('aria-expanded', isOpen);
}

function closeAllExcept(target) {
  for (const dropdown of dropdowns) {
    if (!dropdown.contains(target)) setOpen(dropdown, false);
  }
}

for (const dropdown of dropdowns) {
  const button  = dropdown.querySelector('.dropdown-button');
  const valueEl = dropdown.querySelector('.dropdown-value');
  const input   = dropdown.querySelector('input');
  const options = [...dropdown.querySelectorAll('.dropdown-option')];

  button.addEventListener('click', () => {
    setOpen(dropdown, !dropdown.classList.contains('is-open'));
  });

  for (const option of options) {
    option.addEventListener('click', () => {
      input.value = option.dataset.value;
      valueEl.textContent = option.textContent;
      options.forEach(o => o.setAttribute('aria-selected', o === option));
      setOpen(dropdown, false);
      button.focus();
    });
  }

  // Keyboard: arrows move through the options, Escape closes.
  dropdown.addEventListener('keydown', (event) => {
    const isOpen = dropdown.classList.contains('is-open');

    if (event.key === 'Escape' && isOpen) {
      setOpen(dropdown, false);
      button.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(dropdown, true);

      const current = options.indexOf(document.activeElement);
      const selected = options.findIndex(o => o.getAttribute('aria-selected') === 'true');
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = current === -1
        ? Math.max(selected, 0)
        : Math.min(Math.max(current + step, 0), options.length - 1);

      options[next].focus();
    }
  });
}

// Clicking or tabbing anywhere else closes any open menu.
document.addEventListener('click', event => closeAllExcept(event.target));
document.addEventListener('focusin', event => closeAllExcept(event.target));
