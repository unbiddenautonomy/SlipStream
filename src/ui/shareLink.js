// src/ui/shareLink.js — the challenge link (Stage 5 prompt 8.2): the one place a link is built, and the small panel that
// copies it. Nothing is sent anywhere: the link carries the track and, when asked, the player's best lap.
//
//   buildShareLink({ recipe, vehicle, ghost, base }) -> { url, code, chars, withGhost }
//     ghost: a stored 20 Hz ghost record (engine/ghost.js) or null; base: the page URL without its hash
//   createSharePanel(root, { build(includeGhost), qr(withLap), fileTag() }) -> { open(), close(), isOpen(), dispose() }
//
// Hardening pass (prompt 5.3): buildQrPlan, the link a QR code carries (shareQr.js picks the lap at 10 Hz, at 5 Hz, or the
// track alone, whichever fits a version 25 symbol); the panel's QR block (Track / Track + my lap, a canvas of whole-pixel
// modules, black on white with the 4-module quiet zone, a caption and Save image); codeFromInput for "Open a code".
import { encodeShare, framesFromGhost } from '../meta/shareCodec.js';
import { qrShare, qrOfShare } from '../meta/shareQr.js';
import { QR, qrScale, drawQr } from '../meta/qrCode.js';
import { PHOTO } from '../render/photoRig.js';
import { shareCatalog } from '../meta/officialTracks.js';
import { trackKey } from '../tracks/catalog.js';
import { creditsText } from './awardView.js';
import { lettering } from './lettering.js';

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

/** The QR plan of a track and, when `withLap`, the ghost lap: qrShare's { link, code, carries, version, ecl }, or null. */
export function buildQrPlan({ recipe, vehicle = 'car', ghost = null, base = '', withLap = false }) {
  const lap = (step) => ({ lapTime: ghost.lapTime, frames: framesFromGhost(ghost, step) });
  const share = { recipe, vehicle, catalogIndex: catalogIndexOf(recipe), ghost: ghost ? lap(2) : null, ghost5: ghost ? lap(4) : null };
  return qrShare(share, `${base}#c=`, { withLap: withLap && !!ghost });
}
/** What the code carries, in words. */
export function qrCaption(plan, withLap) {
  if (!plan) return 'This track cannot be made into a code';
  if (plan.carries === 'lap') return 'Track and your best lap';
  if (plan.carries === 'lap5') return 'Track and your best lap (compact)';
  return withLap ? 'This lap is too long for a code. The link above still carries it.' : 'Track only';
}
/** The QR picture's file name: slipstream-<tag or 'track'>.png. */
export const qrFileName = (tag) => `slipstream-${String(tag || 'track').toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'track'}.${PHOTO.FILE_EXT}`;
/**
 * "Open a code": a full link or a bare code, as pasted. Everything up to and including '#c=' is cut and white space
 * removed (a chat may break a long code over lines). Returns the code, or '' when what is left is not a code at all.
 */
export function codeFromInput(text) {
  let s = String(text || '');
  const at = s.indexOf('#c=');
  if (at >= 0) s = s.slice(at + 3);
  s = s.replace(/\s+/g, '');
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : '';
}
/** The canvas's size for a code (prompt 5.3 c): CSS pixels per module, the side in CSS pixels, the backing ratio. */
export function qrLayout(qr, dpr = 1) {
  const scale = Math.max(QR.MIN_SCALE, qrScale(qr, 320)), side = (qr.size + 2 * QR.QUIET) * scale, k = Math.max(1, Math.round(dpr || 1));
  return { scale, side, k, backing: side * k };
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
  el('div', 'ms-title', head).appendChild(lettering('Share'));
  const closeBtn = el('button', 'st-btn small', head, 'Close'); closeBtn.type = 'button';
  const opt = el('label', 'share-opt', panel); const box = el('input', '', opt); box.type = 'checkbox'; box.checked = true;
  opt.append(' include my best lap');
  const field = el('input', 'st-seed share-url', panel); field.type = 'text'; field.readOnly = true;
  const row = el('div', 'st-row', panel);
  const copyBtn = el('button', 'st-btn small', row, 'Copy link'); copyBtn.type = 'button';
  const status = el('span', 'ms-note', row, '');
  let open = false, link = null;
  // ---- the QR block (only when main.js gives deps.qr)
  const qrBox = el('div', 'share-qr' + (deps.qr ? '' : ' hidden'), panel);
  const pick = el('div', 'st-row share-qr-pick', qrBox);
  const trackBtn = el('button', 'st-btn small on', pick, 'Track'); trackBtn.type = 'button';
  const lapBtn = el('button', 'st-btn small', pick, 'Track + my lap'); lapBtn.type = 'button';
  const canvas = el('canvas', 'share-qr-canvas', qrBox);
  const caption = el('div', 'ms-note share-qr-caption', qrBox, '');
  const saveBtn = el('button', 'st-btn small', qrBox, 'Save image'); saveBtn.type = 'button';
  let withLap = false, drawn = '';
  function drawCode() {
    if (!deps.qr) return;
    const plan = deps.qr(withLap), key = plan ? `${plan.link}|${plan.carries}` : '';
    trackBtn.classList.toggle('on', !withLap); lapBtn.classList.toggle('on', withLap);
    lapBtn.disabled = !(link && link.hasGhost);
    caption.textContent = qrCaption(plan, withLap);
    if (key === drawn) return;                                     // redraw only when the plan changes
    drawn = key;
    const qr = qrOfShare(plan);
    canvas.classList.toggle('hidden', !qr); saveBtn.disabled = !qr;
    if (!qr) return;
    const { scale, side, k, backing } = qrLayout(qr, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    canvas.width = canvas.height = backing;
    canvas.style.width = canvas.style.height = `${side}px`;
    drawQr(canvas.getContext('2d'), qr, { scale: scale * k });
  }
  trackBtn.addEventListener('click', () => { withLap = false; drawCode(); });
  lapBtn.addEventListener('click', () => { if (link && link.hasGhost) { withLap = true; drawCode(); } });
  saveBtn.addEventListener('click', () => {
    canvas.toBlob((blob) => {
      if (!blob) { caption.textContent = 'Could not save the picture'; return; }
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = qrFileName(deps.fileTag ? deps.fileTag() : ''); document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }, 'image/png');
  });

  function make() {
    link = deps.build(box.checked);
    box.disabled = !link.hasGhost; if (!link.hasGhost) box.checked = false;
    opt.lastChild.textContent = link.hasGhost ? ' include my best lap' : ' include my best lap (no lap stored for this track yet)';
    field.value = link.url;
    if (!link.hasGhost) withLap = false;
    drawCode();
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
    open() { open = true; panel.classList.remove('hidden'); box.checked = true; withLap = false; drawn = ''; make(); copy(); panel.focus({ preventScroll: true }); },
    close, isOpen: () => open,
    dispose() { panel.remove(); },
  };
}
