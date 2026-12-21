/*
 * Settings shared by the content script and the popup: defaults, and a filter
 * that keeps anything unexpected in storage from reaching either of them.
 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    enabled: true,
    clubcard: true,
    basis: 'auto',        // auto | count | mass | volume
    sort: false,
    highlightTop: 3,
    collapsed: false,
    debug: false
  };

  var BASES = ['auto', 'count', 'mass', 'volume'];

  function clampTop(value) {
    var n = parseInt(value, 10);
    return n >= 1 ? Math.min(n, 20) : DEFAULTS.highlightTop;
  }

  // Always returns a complete, valid settings object.
  function clean(raw) {
    var out = Object.assign({}, DEFAULTS);
    if (!raw || typeof raw !== 'object') return out;
    ['enabled', 'clubcard', 'sort', 'collapsed', 'debug'].forEach(function (key) {
      if (typeof raw[key] === 'boolean') out[key] = raw[key];
    });
    if (BASES.indexOf(raw.basis) !== -1) out.basis = raw.basis;
    if (raw.highlightTop !== undefined) out.highlightTop = clampTop(raw.highlightTop);
    return out;
  }

  var api = { DEFAULTS: DEFAULTS, clean: clean, clampTop: clampTop };
  root.TBV_SETTINGS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
