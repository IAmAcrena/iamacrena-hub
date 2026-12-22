// One-time password setup / change for the kiosk + Board Game Library.
// First set: requires the one-time setup token (hash in D1, short expiry).
// Change later: requires the current password. The password itself is only
// ever stored as a PBKDF2 hash in D1.
import {
  ensureAuthTable, getAuthValue, setAuthValue, passwordMatches, pbkdf2Hex, timingSafeEqual,
} from "../_auth.js";

function page(message, isError) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Set kiosk password</title>
<style>
 body{font-family:Georgia,serif;background:#2b1d12;color:#f3e9d2;margin:0;padding:24px 16px}
 .box{max-width:440px;margin:0 auto;background:linear-gradient(160deg,#1d4638,#122a21);
  border:2px solid #c9a44c;border-radius:18px;padding:22px}
 h1{color:#e8c877;font-weight:normal;font-size:26px;margin:0 0 8px}
 p{line-height:1.5} label{display:block;margin:14px 0 5px;color:#e8c877}
 input{width:100%;box-sizing:border-box;font-family:inherit;font-size:17px;padding:11px 12px;
  border-radius:10px;border:2px solid #c9a44c;background:#fffaf0;color:#2b1d12}
 button{font-family:inherit;font-size:18px;background:#f3e9d2;color:#2b1d12;border:2px solid #c9a44c;
  border-radius:12px;padding:12px 20px;margin-top:18px;min-height:52px;cursor:pointer}
 .msg{border-radius:12px;padding:12px 14px;margin-bottom:14px;line-height:1.45;
  background:${isError ? "#5a1f16" : "rgba(201,164,76,.18)"};border:1px solid #c9a44c}
 a{color:#e8c877}
</style></head><body><div class="box">
<h1>IAmAcrena Tabletop password</h1>
${message ? `<div class="msg">${message}</div>` : ""}
<p>This sets the one password for both the kiosk and the Board Game Library.
Username at the login prompt can be anything — use <b>tabletop</b>.</p>
<form method="POST">
<label>Setup code (first time) or current password (to change it)</label>
<input type="password" name="proof" autocomplete="off" required>
<label>New password</label>
<input type="password" name="password" autocomplete="new-password" required>
<label>New password again</label>
<input type="password" name="confirm" autocomplete="new-password" required>
<button type="submit">Save password</button>
</form>
<p><a href="/board-game-library/">← Board Game Library</a> · <a href="/kiosk/">Kiosk</a></p>
</div></body></html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(function (b) {
    return b.toString(16).padStart(2, "0");
  }).join("");
}

export async function onRequest(context) {
  const db = context.env.LIBRARY_DB;
  if (!db) return page("Library database is not connected yet.", true);
  await ensureAuthTable(db);
  if (context.request.method === "GET") return page("", false);
  if (context.request.method !== "POST") return page("Method not allowed.", true);

  const form = await context.request.formData();
  const proof = String(form.get("proof") || "");
  const password = String(form.get("password") || "");
  const confirm = String(form.get("confirm") || "");
  if (password.length < 6) return page("Use at least 6 characters.", true);
  if (password !== confirm) return page("The two new passwords do not match.", true);

  const existing = await getAuthValue(db, "password_hash");
  if (existing) {
    if (!(await passwordMatches(db, proof))) {
      return page("That current password is not right, so nothing was changed.", true);
    }
  } else {
    const tokenHash = await getAuthValue(db, "setup_token_hash");
    const expires = parseInt(await getAuthValue(db, "setup_expires"), 10) || 0;
    if (!tokenHash || Date.now() > expires) {
      return page("The setup code has expired. Ask Muse for a fresh one.", true);
    }
    const proofHash = await sha256Hex(proof.trim());
    if (!timingSafeEqual(proofHash, tokenHash)) {
      return page("That setup code is not right, so nothing was set.", true);
    }
  }

  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = Array.from(saltBytes).map(function (b) {
    return b.toString(16).padStart(2, "0");
  }).join("");
  const hash = await pbkdf2Hex(password, saltHex);
  await setAuthValue(db, "password_hash", saltHex + ":" + hash);
  await setAuthValue(db, "setup_token_hash", "");
  await setAuthValue(db, "setup_expires", "0");
  return page("Password saved. Now open the <a href=\"/board-game-library/\">Board Game Library</a> " +
    "or the <a href=\"/kiosk/\">kiosk</a> and sign in with username <b>tabletop</b> and your new password.", false);
}
