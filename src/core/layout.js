// Factory layout editing rules (pure): names, ids and limits for lines, stations and causes.
// Limits come from the screens: the TV shows one row of up to 8 stations per line and 4 lines; the tablet shows
// up to 8 cause buttons without scrolling.

import { CoreError } from './alarm.js';

export const LIMITS = { lines: 4, stationsPerLine: 8, causes: 8 };
export const CAUSE_COLORS = ['#E2483D', '#F18D13', '#8F7EE7', '#357DE8', '#22A06B', '#6A9A23', '#C9372C', '#8590A2'];

/** Trimmed display name, 1..max characters, no control characters. */
export function cleanName(v, what, max = 60) {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) throw new CoreError(`Give the ${what} a name.`);
  if (s.length > max) throw new CoreError(`The ${what} name is too long (max ${max} characters).`);
  return s;
}

export function cleanProcedure(v) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (s.length > 1000) throw new CoreError('The procedure is too long (max 1000 characters).');
  return s || null;
}

/** Next free id "<prefix><n>" (L3, L1-S7). */
export function nextId(prefix, taken) {
  const used = new Set(taken);
  for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

/** Stable id for a cause from its label ("IT / scanner" -> "it-scanner"), unique among `taken`. */
export function causeId(label, taken) {
  const base = String(label).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'cause';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Throws if another item in `list` (other than `selfId`) already has this name. */
export function requireUniqueName(list, name, selfId, what) {
  if (list.some((x) => x.id !== selfId && sameName(x.name ?? x.label, name))) throw new CoreError(`There is already a ${what} called "${name}".`, 'CONFLICT');
}
