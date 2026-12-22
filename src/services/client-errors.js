// Browser-side failures (app code that did not load, uncaught errors, a page
// still loading after 12 s), reported by the page so a blank screen on a
// phone leaves a trace. Kept in memory (last 200) and in the app log.
const ring = [];
const perIp = new Map();

export function noteClientError(body, { ip, ua, host }) {
  const now = Date.now();
  const n = perIp.get(ip);
  if (n && n.at > now - 60_000) { if (++n.count > 20) return false; } else perIp.set(ip, { at: now, count: 1 });
  if (perIp.size > 5000) perIp.clear();
  const clip = (v, l) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, l);
  const e = {
    at: new Date(now).toISOString(),
    kind: clip(body?.kind, 30), message: clip(body?.message, 500), path: clip(body?.path, 200),
    booted: Boolean(body?.booted), host: clip(host, 100), ua: clip(ua, 200),
  };
  ring.push(e); if (ring.length > 200) ring.shift();
  console.warn(`[client-error] ${e.kind} ${e.host}${e.path} booted=${e.booted} ${e.message} | ${e.ua}`);
  return true;
}
export const recentClientErrors = () => ring.slice().reverse();
