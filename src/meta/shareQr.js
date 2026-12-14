// src/meta/shareQr.js — which share link a QR code carries (hardening pass, Part 1). Pure.
//
// A QR code is read by a phone off a screen, so it must stay coarse: a link is offered as a code only up to
// QR.LINK_VERSION_MAX (117 modules, 1273 characters at level L). The track alone is a few dozen characters and
// always fits. A lap is tried at 10 Hz, then at 5 Hz, and left out when neither fits.
import { encodeShare } from './shareCodec.js';
import { QR, qrVersionFor, qrEncode } from './qrCode.js';

/** What a QR link carries besides the track, in the order tried when a lap is wanted. */
export const QR_CARRIES = Object.freeze(['lap', 'lap5', 'track']);

/**
 * The link for a QR code.
 * @param {object} share      what encodeShare takes: { recipe, vehicle, catalogIndex, ghost, ghost5 }
 * @param {string} linkBase   everything before the code, ending in '#c=' (the page's own address)
 * @param {{withLap?: boolean, maxVersion?: number, ecl?: 'L'|'M'}} [opts]  withLap false gives the track alone
 * @returns {{link: string, code: string, carries: 'lap'|'lap5'|'track', version: number, ecl: string}|null}
 *   null when even the track does not fit (a link base of over a thousand characters) or the recipe cannot be packed
 */
export function qrShare(share, linkBase, { withLap = true, maxVersion = QR.LINK_VERSION_MAX, ecl = 'L' } = {}) {
  const tries = [];
  if (withLap && share.ghost) tries.push(['lap', encodeShare({ ...share, ghost5: null })]);
  if (withLap && share.ghost5) tries.push(['lap5', encodeShare({ ...share, compact: true })]);
  tries.push(['track', encodeShare({ ...share, ghost: null, ghost5: null })]);
  for (const [carries, code] of tries) {
    if (!code) continue;
    const link = linkBase + code, version = qrVersionFor(link.length, ecl, 1, maxVersion);       // a link is plain ASCII: one byte per character
    if (version > 0) return { link, code, carries, version, ecl };
  }
  return null;
}

/** The code itself for a qrShare result (qrEncode at the version qrShare found). */
export const qrOfShare = (plan) => (plan ? qrEncode(plan.link, { ecl: plan.ecl, minVersion: plan.version, maxVersion: plan.version }) : null);
