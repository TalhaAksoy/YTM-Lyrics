'use strict';

// Cross-browser API surface: Firefox exposes `browser` (always Promise),
// Chrome MV3 exposes `chrome` with Promise support — pick whichever exists.
const browserAPI = globalThis.browser || globalThis.chrome;

const DEFAULTS = { fill: false, autoOpen: true, yt: true, sizePanel: 100, sizeFs: 100, sizePip: 100 };
const KEY = 'ytmlPrefs';

const $ = id => document.getElementById(id);
const switches = ['fill', 'autoOpen', 'yt'];
const sizes = ['sizePanel', 'sizeFs', 'sizePip'];

$('ver').textContent = 'v' + browserAPI.runtime.getManifest().version;

browserAPI.storage.local.get(KEY).then(res => {
  const prefs = Object.assign({}, DEFAULTS, res[KEY]);
  for (const id of switches) $(id).checked = !!prefs[id];
  for (const id of sizes) {
    $(id).value = prefs[id];
    showSize(id);
  }
});

function showSize(id) {
  $(id).nextElementSibling.textContent = $(id).value + '%';
}

// Only the changed setting is written: the lyrics page keeps its own ones
// (translation) under the same key. One write at a time, so none gets lost.
let writes = Promise.resolve();
function save(id, value) {
  writes = writes.then(async () => {
    const cur = (await browserAPI.storage.local.get(KEY))[KEY];
    await browserAPI.storage.local.set({ [KEY]: Object.assign({}, cur, { [id]: value }) });
  });
}

for (const id of switches) $(id).addEventListener('change', () => save(id, $(id).checked));
for (const id of sizes) {
  $(id).addEventListener('input', () => {
    showSize(id);
    save(id, Number($(id).value));
  });
}
