// Password gate for /board-game-library/* — same KIOSK_PASSWORD secret as the
// kiosk, so one password opens both. The password lives only in the
// Cloudflare Pages project settings, never in this repo.
export async function onRequest(context) {
  const expected = context.env.KIOSK_PASSWORD;
  const header = context.request.headers.get("Authorization") || "";
  if (expected && header.startsWith("Basic ")) {
    let decoded = "";
    try {
      decoded = atob(header.slice(6));
    } catch (e) {
      decoded = "";
    }
    const password = decoded.slice(decoded.indexOf(":") + 1);
    if (password === expected) {
      return context.next();
    }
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

// Redeploy marker Dec 21, 2026: pick up re-entered KIOSK_PASSWORD secret.
