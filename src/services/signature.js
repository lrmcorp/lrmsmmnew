// Staff signature under every reply sent from LRMsmm (owner's format,
// 2026-12-17): "- R.L - Daily Dose" — initials of the first and last name,
// then the member's branch. Without a branch: "- R.L".
export const BRANCHES = ['Daily Dose', 'Limitless', 'Padel'];

export function initialsOf(name, email = '') {
  const words = String(name || '').trim().split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (!words.length) {
    const local = String(email).split('@')[0].split(/[._-]+/).filter(Boolean);
    return local.length ? local.slice(0, 1).concat(local.length > 1 ? local.slice(-1) : []).map((w) => w[0].toUpperCase()).join('.') : '';
  }
  const first = words[0], last = words.length > 1 ? words.at(-1) : null;
  return [first, last].filter(Boolean).map((w) => [...w.normalize('NFC')].find((c) => /\p{L}/u.test(c)).toUpperCase()).join('.');
}

export function signatureFor(user) {
  if (!user) return '';
  const ini = initialsOf(user.name, user.email);
  if (!ini) return '';
  const branch = String(user.branch || '').trim();
  return `- ${ini}${branch ? ` - ${branch}` : ''}`;
}

/** text + blank line + signature, unless the text already ends with it. */
export function withSignature(text, user) {
  const sig = signatureFor(user);
  const body = String(text || '').trimEnd();
  if (!sig || body.endsWith(sig)) return body;
  return `${body}\n\n${sig}`;
}
