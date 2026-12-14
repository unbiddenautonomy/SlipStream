// src/ui/shareLink.js — the challenge link (Stage 5 prompt 8.2): the one place a link is built, and the small panel that
// copies it. Nothing is sent anywhere: the link carries the track and, when asked, the player's best lap.
//
//   buildShareLink({ recipe, vehicle, ghost, base }) -> { url, code, chars, withGhost }
//     ghost: a stored 20 Hz ghost record (engine/ghost.js) or null; base: the page URL without its hash
//   createSharePanel(root, { build(includeGhost) }) -> { open(), close(), isOpen(), dispose() }
import { encodeShare, framesFromGhost } from '../meta/shareCodec.js';
import { shareCatalog } from '../meta/officialTracks.js';
import { trackKey } from '../tracks/catalog.js';
import { creditsText } from './awardView.js';

let catalog = null;
/** The recipe's index among the 150 (circuits, then jet courses), or -1 for any other track. */
export function catalogIndexOf(recipe) {
  if (!recipe || recipe.source !== 'catalog') return -1;
  catalog = catalog || shareCatalog();
  const k = trackKey(recipe);
  return catalog.findIndex((r) => r.id === recipe.id && trackKey(r) === k);
}
/** The link of a track and, optionally, a ghost lap. */
export function buildShareLink({ recipe, vehicle = 'car', ghost = null, base = '' }) {
  const lap = (step) => ({ lapTime: ghost.lapTime, frames: framesFromGhost(ghost, step) });
  const code = encodeShare({ recipe, vehicle, catalogIndex: catalogIndexOf(recipe), ghost: ghost ? lap(2) : null, ghost5: ghost ? lap(4) : null });
  return { url: code ? `${base}#c=${code}` : '', code, chars: code.length, withGhost: !!ghost && !!code };
}

const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };

/**
 * The share panel. Opening it (from a click or a key) builds the link and copies it with the clipboard API inside that
 * gesture; when the browser refuses, the link stands selected in a text field to copy by hand.
 * deps.build(includeGhost) -> { url, chars, withGhost, hasGhost }   hasGhost: whether a best lap exists to include
 */
export function createSharePanel(root, deps) {
  const panel = el('div', 'share-panel hidden', root);
  panel.dataset.ownKeys = '1'; panel.tabIndex = -1;
  const head = el('div', 'ms-head', panel);
  el('div', 'ms-title', head, 'SHARE');
  const closeBtn = el('button', 'st-btn small', head, 'Close'); closeBtn.type = 'button';
  const opt = el('label', 'share-opt', panel); const box = el('input', '', opt); box.type = 'checkbox'; box.checked = true;
  opt.append(' include my best lap');
  const field = el('input', 'st-seed share-url', panel); field.type = 'text'; field.readOnly = true;
  const row = el('div', 'st-row', panel);
  const copyBtn = el('button', 'st-btn small', row, 'Copy link'); copyBtn.type = 'button';
  const status = el('span', 'ms-note', row, '');
  let open = false, link = null;

  function make() {
    link = deps.build(box.checked);
    box.disabled = !link.hasGhost; if (!link.hasGhost) box.checked = false;
    opt.lastChild.textContent = link.hasGhost ? ' include my best lap' : ' include my best lap (no lap stored for this track yet)';
    field.value = link.url;
  }
  function copy() {
    if (!link || !link.url) { status.textContent = 'This track cannot be shared'; return; }
    const shown = (copied) => { status.textContent = `${copied ? 'Link copied' : 'Copy the link above'}, ${creditsText(link.chars)} characters`; if (!copied) { field.focus(); field.select(); } };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') navigator.clipboard.writeText(link.url).then(() => shown(true), () => shown(false));
      else shown(false);
    } catch { shown(false); }
  }
  box.addEventListener('change', () => { make(); copy(); });
  copyBtn.addEventListener('click', () => copy());
  closeBtn.addEventListener('click', () => close());
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  function close() { if (!open) return; open = false; panel.classList.add('hidden'); if (deps.onClose) deps.onClose(); }
  return {
    open() { open = true; panel.classList.remove('hidden'); box.checked = true; make(); copy(); panel.focus({ preventScroll: true }); },
    close, isOpen: () => open,
    dispose() { panel.remove(); },
  };
}
