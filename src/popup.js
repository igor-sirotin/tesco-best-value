/* The same settings as the on-page panel. Open Tesco tabs pick changes up from storage. */
const { DEFAULTS, clean, clampTop } = globalThis.TBV_SETTINGS;
const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULTS).filter((key) => $(key));

let statusTimer = null;
function status(text) {
  $('status').textContent = text;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { $('status').textContent = ''; }, 1500);
}

function read(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'number') return clampTop(el.value);
  return el.value;
}

function show(settings) {
  for (const key of FIELDS) {
    const el = $(key);
    if (el.type === 'checkbox') el.checked = settings[key];
    else el.value = settings[key];
  }
}

async function load() {
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  show(clean(await chrome.storage.sync.get(DEFAULTS)));
  for (const key of FIELDS) {
    $(key).addEventListener('change', async () => {
      const value = read($(key));
      if ($(key).type === 'number') $(key).value = value;
      try {
        await chrome.storage.sync.set({ [key]: value });
        status('Saved');
      } catch {
        status('Could not save');
      }
    });
  }
}

load();
