// Shared password gate for /kiosk/* and /board-game-library/*.
// The password hash lives in the library D1 database (auth_meta table), set by
// David himself on /board-game-library/setup — no dashboard secret to wipe.
// The legacy KIOSK_PASSWORD env secret is still honored if it is ever set.

export async function pbkdf2Hex(password, saltHex) {
  const enc = new TextEncoder();
  const salt = new Uint8Array(saltHex.match(/.{2}/g).map(function (h) { return parseInt(h, 16); }));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return Array.from(new Uint8Array(bits)).map(function (b) {
    return b.toString(16).padStart(2, "0");
  }).join("");
}

export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function ensureAuthTable(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS auth_meta (key TEXT PRIMARY KEY, value TEXT)").run();
}

export async function getAuthValue(db, key) {
  const row = await db.prepare("SELECT value FROM auth_meta WHERE key=?").bind(key).first();
  return row ? row.value : "";
}

export async function setAuthValue(db, key, value) {
  await db.prepare("INSERT OR REPLACE INTO auth_meta (key, value) VALUES (?, ?)").bind(key, value).run();
}

export async function passwordMatches(db, password) {
  if (!password) return false;
  const stored = await getAuthValue(db, "password_hash");
  if (!stored || stored.indexOf(":") === -1) return false;
  const parts = stored.split(":");
  const computed = await pbkdf2Hex(password, parts[0]);
  return timingSafeEqual(computed, parts[1]);
}

export function basicPassword(request) {
  const header = request.headers.get("Authorization") || "";
  if (!header.startsWith("Basic ")) return "";
  let decoded = "";
  try { decoded = atob(header.slice(6)); } catch (e) { return ""; }
  // atob gives latin1; re-decode as UTF-8 so non-ASCII passwords work.
  try {
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
    decoded = new TextDecoder().decode(bytes);
  } catch (e) { /* keep latin1 */ }
  const idx = decoded.indexOf(":");
  return idx === -1 ? "" : decoded.slice(idx + 1);
}

export async function gate(context, exemptPaths) {
  const url = new URL(context.request.url);
  if (exemptPaths && exemptPaths.indexOf(url.pathname) !== -1) {
    return context.next();
  }
  const password = basicPassword(context.request);
  const envPassword = context.env.KIOSK_PASSWORD;
  if (password && envPassword && timingSafeEqual(password, envPassword)) {
    return context.next();
  }
  const db = context.env.LIBRARY_DB;
  if (password && db) {
    try {
      await ensureAuthTable(db);
      if (await passwordMatches(db, password)) return context.next();
    } catch (e) { /* fall through to 401 */ }
  }
  return new Response("Password required.", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="IAmAcrena Tabletop", charset="UTF-8"',
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "no-store",
    },
  });
}
