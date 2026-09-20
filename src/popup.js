/* Mirrors the on-page panel. The content script reloads on storage changes. */
const DEFAULTS = {
  enabled: true,
  clubcard: true,
  basis: 'auto',
  sort: false,
  highlightTop: 3,
  debug: false
};

const FIELDS = Object.keys(DEFAULTS);

function read(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'number') return Math.max(1, parseInt(el.value, 10) || 3);
  return el.value;
}

function write(el, value) {
  if (el.type === 'checkbox') el.checked = !!value;
  else el.value = value;
}

chrome.storage.sync.get(DEFAULTS, (stored) => {
  const settings = Object.assign({}, DEFAULTS, stored || {});
  FIELDS.forEach((key) => {
    const el = document.getElementById(key);
    if (!el) return;
    write(el, settings[key]);
    el.addEventListener('change', () => {
      chrome.storage.sync.set({ [key]: read(el) });
    });
  });
});
