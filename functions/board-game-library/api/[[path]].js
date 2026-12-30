// Board Game Library API — Cloudflare Pages Function backed by D1 (LIBRARY_DB).
// One POST endpoint with an `action` field, plus GET cover/<gameId> for
// uploaded cover images. Everything here sits behind the password middleware
// in ../_middleware.js. No price-paid field, by David's ruling (Dec 21, 2026):
// a sold game is removed, and its past plays stay under its title so player
// win counts do not vanish.

const ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/O/1/l/i confusion

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
function fail(message, status) {
  return json({ ok: false, error: message }, status || 400);
}
function cleanStr(v, max) {
  if (v === null || v === undefined) return "";
  return String(v).trim().slice(0, max || 300);
}
function cleanDate(v) {
  const s = cleanStr(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}
function cleanInt(v, min, max) {
  if (v === null || v === undefined || v === "") return null;
  const n = parseInt(v, 10);
  if (isNaN(n)) return null;
  return Math.max(min, Math.min(max, n));
}
function cleanUpc(v) {
  const digits = cleanStr(v, 20).replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 14 ? digits : "";
}
function randomId(len) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}
function todayPlus(days) {
  const d = new Date(Date.now() + days * 86400000);
  return d.toISOString().slice(0, 10);
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, cover_url TEXT DEFAULT '',
      acquired_date TEXT DEFAULT '', bought_where TEXT DEFAULT '', publisher TEXT DEFAULT '', designer TEXT DEFAULT '', illustrator TEXT DEFAULT '',
      storage TEXT DEFAULT '', condition TEXT DEFAULT '',
      players_min INTEGER, players_max INTEGER, play_minutes INTEGER,
      upc TEXT DEFAULT '', video_url TEXT DEFAULT '', sample INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS covers (
      game_id TEXT PRIMARY KEY, data_url TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS plays (
      id TEXT PRIMARY KEY, game_id TEXT DEFAULT '', game_title TEXT DEFAULT '',
      date TEXT DEFAULT '', players_json TEXT DEFAULT '[]',
      winners_json TEXT DEFAULT '[]', scores_json TEXT DEFAULT '{}',
      decks_json TEXT DEFAULT '[]',
      notes TEXT DEFAULT '', sample INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS decks (
      id TEXT PRIMARY KEY, game_id TEXT NOT NULL, name TEXT NOT NULL,
      detail TEXT DEFAULT '', cover_url TEXT DEFAULT '',
      card_list TEXT DEFAULT '', card_images TEXT DEFAULT '',
      sample INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS loans (
      id TEXT PRIMARY KEY, game_id TEXT NOT NULL, borrower TEXT DEFAULT '',
      date_out TEXT DEFAULT '', due_date TEXT DEFAULT '',
      returned_date TEXT DEFAULT '', fee TEXT DEFAULT '',
      created_at TEXT DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS removed_ids (id TEXT PRIMARY KEY)`),
  ]);
  // Migration for databases created before decks existed: CREATE TABLE IF
  // NOT EXISTS above cannot add decks_json to the live plays table.
  try {
    await db.prepare("ALTER TABLE plays ADD COLUMN decks_json TEXT DEFAULT '[]'").run();
  } catch (e) { /* column already exists */ }
  // Same for the how-to-play video link on games.
  try {
    await db.prepare("ALTER TABLE games ADD COLUMN video_url TEXT DEFAULT ''").run();
  } catch (e) { /* column already exists */ }
  // Same for designer/illustrator on games (added Dec 29, 2026).
  try {
    await db.prepare("ALTER TABLE games ADD COLUMN designer TEXT DEFAULT ''").run();
  } catch (e) { /* column already exists */ }
  try {
    await db.prepare("ALTER TABLE games ADD COLUMN illustrator TEXT DEFAULT ''").run();
  } catch (e) { /* column already exists */ }
  // Same for the publisher on games (added Dec 29, 2026).
  try {
    await db.prepare("ALTER TABLE games ADD COLUMN publisher TEXT DEFAULT ''").run();
  } catch (e) { /* column already exists */ }
  // Same for the deck card list (free text, parsed client-side).
  try {
    await db.prepare("ALTER TABLE decks ADD COLUMN card_list TEXT DEFAULT ''").run();
  } catch (e) { /* column already exists */ }
  // Same for imported card images (JSON map card title -> image URL).
  try {
    await db.prepare("ALTER TABLE decks ADD COLUMN card_images TEXT DEFAULT ''").run();
  } catch (e) { /* column already exists */ }
  const seeded = await db.prepare("SELECT value FROM meta WHERE key='seeded'").first();
  if (!seeded) {
    await seedSamples(db);
    await db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', '1')").run();
  }
}

async function seedSamples(db) {
  const now = new Date().toISOString();
  const games = [
    { id: "samplecatan", title: "Catan", acquired: todayPlus(-400), where: "Sample — edit me", storage: "Sample shelf", condition: "Sample", pmin: 3, pmax: 4, mins: 60 },
    { id: "sampleflip7", title: "Flip Seven", acquired: todayPlus(-90), where: "Sample — edit me", storage: "Sample shelf", condition: "Sample", pmin: 3, pmax: 18, mins: 20 },
    { id: "samplekeyforge", title: "KeyForge", acquired: todayPlus(-200), where: "Sample — edit me", storage: "Sample shelf", condition: "Sample", pmin: 2, pmax: 2, mins: 45 },
  ];
  const stmts = [];
  for (const g of games) {
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO games (id, title, acquired_date, bought_where, storage, condition,
        players_min, players_max, play_minutes, sample, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).bind(g.id, g.title, g.acquired, g.where, g.storage, g.condition, g.pmin, g.pmax, g.mins, now, now));
  }
  const plays = [
    { game: "samplecatan", title: "Catan", date: todayPlus(-14), players: ["David", "Jess", "Alex"], winners: ["Jess"], scores: { David: "8", Jess: "10", Alex: "6" }, notes: "Sample play — clear samples to remove." },
    { game: "sampleflip7", title: "Flip Seven", date: todayPlus(-7), players: ["David", "Jess", "Alex"], winners: ["David"], scores: { David: "214", Jess: "167", Alex: "190" }, notes: "Sample play." },
    { game: "sampleflip7", title: "Flip Seven", date: todayPlus(-3), players: ["David", "Jess"], winners: ["Jess"], scores: { David: "141", Jess: "205" }, notes: "Sample play." },
    { game: "samplekeyforge", title: "KeyForge", date: todayPlus(-2), players: ["David", "Alex"], winners: ["Alex"], scores: {}, notes: "Sample play — Alex forged the third key.",
      decks: [{ player: "David", deckId: "sampledeckalpha", deckName: "Sample Deck Alpha" },
              { player: "Alex", deckId: "sampledeckbeta", deckName: "Sample Deck Beta" }] },
  ];
  plays.forEach(function (p, i) {
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO plays (id, game_id, game_title, date, players_json, winners_json, scores_json, decks_json, notes, sample, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).bind("sampleplay" + i, p.game, p.title, p.date, JSON.stringify(p.players),
      JSON.stringify(p.winners), JSON.stringify(p.scores),
      JSON.stringify(p.decks || []), p.notes, now));
  });
  const sampleDecks = [
    { id: "sampledeckalpha", name: "Sample Deck Alpha", detail: "Sample deck — edit me (houses / set / tier)",
      cardList: "Brobnar: Anger, Bingle Bangbang, Firespitter, Ganger Chieftain, Groggins, " +
        "Headhunter, Krump x2, Loot the Bodies, Mighty Javelin, Wardrummer, War Grumpus\n" +
        "Logos: Batdrone, Brain Eater, Crazy Killing Machine, Doc Bookton, Effervescent Principle, " +
        "Foggify, Library Access, Mother, Neuro Syphon, Phase Shift, Rocket Boots, Sloppy Labwork\n" +
        "Shadows: Bait and Switch, Burn the Stockpile, Dodger, Magda the Rat, Miasma, " +
        "Noddy the Thief, Oubliette, Relentless Whispers, Silvertooth, Speed Sigil, " +
        "Too Much to Protect, Urchin" },
    { id: "sampledeckbeta", name: "Sample Deck Beta", detail: "Sample deck — edit me (houses / set / tier)",
      cardList: "" },
  ];
  sampleDecks.forEach(function (d) {
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO decks (id, game_id, name, detail, cover_url, card_list, sample, created_at, updated_at)
       VALUES (?, 'samplekeyforge', ?, ?, '', ?, 1, ?, ?)`
    ).bind(d.id, d.name, d.detail, d.cardList, now, now));
  });
  stmts.push(db.prepare(
    `INSERT OR IGNORE INTO loans (id, game_id, borrower, date_out, due_date, returned_date, fee, created_at)
     VALUES ('sampleloan0', 'sampleflip7', 'Alex (sample)', ?, ?, '', '', ?)`
  ).bind(todayPlus(-5), todayPlus(9), now));
  await db.batch(stmts);
}

// Card images: JSON map of card title -> https image URL, from KeyForge
// auto-import. Stored as a JSON string; anything malformed reads back {}.
function parseCardImages(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) return cleanCardImages(v);
  if (typeof v !== "string" || !v) return {};
  try { return cleanCardImages(JSON.parse(v)); } catch (e) { return {}; }
}
function cleanCardImages(obj) {
  const out = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  Object.keys(obj).slice(0, 200).forEach(function (name) {
    const key = cleanStr(name, 160);
    const url = cleanStr(obj[name], 2000);
    if (key && /^https:\/\//i.test(url)) out[key] = url;
  });
  // Cap total size; drop entries from the end rather than storing a
  // truncated (unparseable) JSON string.
  let text = JSON.stringify(out);
  while (text.length > 12000) {
    const keys = Object.keys(out);
    if (!keys.length) break;
    delete out[keys[keys.length - 1]];
    text = JSON.stringify(out);
  }
  return out;
}

async function loadAll(db, includeCovers) {
  const games = (await db.prepare(
    `SELECT g.*, CASE WHEN c.game_id IS NULL THEN 0 ELSE 1 END AS has_cover
     FROM games g LEFT JOIN covers c ON c.game_id = g.id
     ORDER BY g.title COLLATE NOCASE`
  ).all()).results;
  const plays = (await db.prepare("SELECT * FROM plays ORDER BY date DESC, created_at DESC").all()).results;
  const decks = (await db.prepare(
    `SELECT d.*, CASE WHEN c.game_id IS NULL THEN 0 ELSE 1 END AS has_cover
     FROM decks d LEFT JOIN covers c ON c.game_id = d.id
     ORDER BY d.name COLLATE NOCASE`
  ).all()).results;
  const loans = (await db.prepare("SELECT * FROM loans ORDER BY date_out DESC, created_at DESC").all()).results;
  const out = {
    ok: true,
    games: games.map(function (g) {
      return {
        id: g.id, title: g.title, coverUrl: g.cover_url || "", hasCover: !!g.has_cover,
        acquiredDate: g.acquired_date || "", boughtWhere: g.bought_where || "", publisher: g.publisher || "", designer: g.designer || "", illustrator: g.illustrator || "",
        storage: g.storage || "", condition: g.condition || "",
        playersMin: g.players_min, playersMax: g.players_max,
        playMinutes: g.play_minutes, upc: g.upc || "", videoUrl: g.video_url || "",
        sample: !!g.sample,
        createdAt: g.created_at || "",
      };
    }),
    plays: plays.map(function (p) {
      return {
        id: p.id, gameId: p.game_id || "", gameTitle: p.game_title || "",
        date: p.date || "", players: JSON.parse(p.players_json || "[]"),
        winners: JSON.parse(p.winners_json || "[]"),
        scores: JSON.parse(p.scores_json || "{}"),
        decks: JSON.parse(p.decks_json || "[]"),
        notes: p.notes || "", sample: !!p.sample,
      };
    }),
    decks: decks.map(function (d) {
      return {
        id: d.id, gameId: d.game_id, name: d.name, detail: d.detail || "",
        coverUrl: d.cover_url || "", hasCover: !!d.has_cover,
        cardList: d.card_list || "", cardImages: parseCardImages(d.card_images),
        sample: !!d.sample,
      };
    }),
    loans: loans.map(function (l) {
      return {
        id: l.id, gameId: l.game_id, borrower: l.borrower || "",
        dateOut: l.date_out || "", dueDate: l.due_date || "",
        returnedDate: l.returned_date || "", fee: l.fee || "",
      };
    }),
  };
  if (includeCovers) {
    const covers = (await db.prepare("SELECT game_id, data_url FROM covers").all()).results;
    out.covers = {};
    covers.forEach(function (c) { out.covers[c.game_id] = c.data_url; });
    const removed = (await db.prepare("SELECT id FROM removed_ids").all()).results;
    out.removedIds = removed.map(function (r) { return r.id; });
  }
  return out;
}

async function freshGameId(db) {
  for (let tries = 0; tries < 50; tries++) {
    const id = randomId(6);
    const inGames = await db.prepare("SELECT id FROM games WHERE id = ?").bind(id).first();
    const inDecks = await db.prepare("SELECT id FROM decks WHERE id = ?").bind(id).first();
    const inRemoved = await db.prepare("SELECT id FROM removed_ids WHERE id = ?").bind(id).first();
    if (!inGames && !inDecks && !inRemoved) return id;
  }
  throw new Error("Could not mint a game ID");
}

async function saveGame(db, body) {
  const title = cleanStr(body.title, 160);
  if (!title) return fail("A game needs a title.");
  const now = new Date().toISOString();
  let id = cleanStr(body.id, 40);
  const existing = id ? await db.prepare("SELECT * FROM games WHERE id = ?").bind(id).first() : null;
  if (id && !existing) return fail("That game no longer exists.", 404);
  if (!id) id = await freshGameId(db);
  const coverUrl = cleanStr(body.coverUrl, 2000);
  if (coverUrl && !/^https?:\/\//i.test(coverUrl)) return fail("Cover URL must start with http:// or https://");
  const videoUrl = cleanStr(body.videoUrl, 2000);
  if (videoUrl && !/^https?:\/\//i.test(videoUrl)) return fail("Video link must start with http:// or https://");
  const fields = [
    title, coverUrl, cleanDate(body.acquiredDate), cleanStr(body.boughtWhere, 160),
    cleanStr(body.publisher, 160), cleanStr(body.designer, 160), cleanStr(body.illustrator, 160),
    cleanStr(body.storage, 160), cleanStr(body.condition, 300),
    cleanInt(body.playersMin, 1, 99), cleanInt(body.playersMax, 1, 99),
    cleanInt(body.playMinutes, 1, 100000), cleanUpc(body.upc), videoUrl,
  ];
  if (existing) {
    await db.prepare(
      `UPDATE games SET title=?, cover_url=?, acquired_date=?, bought_where=?, publisher=?, designer=?, illustrator=?, storage=?,
        condition=?, players_min=?, players_max=?, play_minutes=?, upc=?, video_url=?, updated_at=?
       WHERE id=?`
    ).bind(...fields, now, id).run();
    // Keep past-play title snapshots in step with a rename.
    await db.prepare("UPDATE plays SET game_title=? WHERE game_id=?").bind(title, id).run();
  } else {
    await db.prepare(
      `INSERT INTO games (id, title, cover_url, acquired_date, bought_where, publisher, designer, illustrator, storage, condition,
        players_min, players_max, play_minutes, upc, video_url, sample, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).bind(id, ...fields, now, now).run();
  }
  const coverError = await saveCover(db, id, body.coverData);
  if (coverError) return coverError;
  return json({ ok: true, id: id });
}

// Covers are keyed by game OR deck id in the same table; GET cover/<id> is
// generic. Returns a fail() response, or null on success/no change.
async function saveCover(db, id, coverData) {
  if (typeof coverData !== "string") return null;
  if (coverData === "") {
    await db.prepare("DELETE FROM covers WHERE game_id=?").bind(id).run();
    return null;
  }
  if (/^data:image\/(jpeg|png|webp);base64,/.test(coverData) && coverData.length < 600000) {
    await db.prepare("INSERT OR REPLACE INTO covers (game_id, data_url) VALUES (?, ?)")
      .bind(id, coverData).run();
    return null;
  }
  return fail("Cover image was too large or not an image.");
}

async function saveDeck(db, body) {
  const gameId = cleanStr(body.gameId, 40);
  const game = gameId ? await db.prepare("SELECT id FROM games WHERE id=?").bind(gameId).first() : null;
  if (!game) return fail("That game no longer exists.", 404);
  const name = cleanStr(body.name, 160);
  if (!name) return fail("A deck needs a name.");
  const coverUrl = cleanStr(body.coverUrl, 2000);
  if (coverUrl && !/^https?:\/\//i.test(coverUrl)) return fail("Cover URL must start with http:// or https://");
  const now = new Date().toISOString();
  let id = cleanStr(body.id, 40);
  const existing = id ? await db.prepare("SELECT * FROM decks WHERE id = ?").bind(id).first() : null;
  if (id && !existing) return fail("That deck no longer exists.", 404);
  if (!id) id = await freshGameId(db);
  const detail = cleanStr(body.detail, 300);
  // Card list is free text kept verbatim (parsed client-side). Absent means
  // "unchanged" on edit so an older client cannot wipe it; "" clears it.
  const cardList = typeof body.cardList === "string"
    ? body.cardList.slice(0, 8000)
    : (existing ? (existing.card_list || "") : "");
  // Card images (auto-import): object or JSON string. Absent = unchanged on
  // edit (same pattern as cardList); {} or "" clears.
  let cardImages;
  if (body.cardImages === undefined || body.cardImages === null) {
    cardImages = existing ? (existing.card_images || "") : "";
  } else if (body.cardImages === "") {
    cardImages = "";
  } else {
    const cleaned = parseCardImages(body.cardImages);
    cardImages = Object.keys(cleaned).length ? JSON.stringify(cleaned) : "";
  }
  if (existing) {
    await db.prepare(
      "UPDATE decks SET game_id=?, name=?, detail=?, cover_url=?, card_list=?, card_images=?, updated_at=? WHERE id=?"
    ).bind(gameId, name, detail, coverUrl, cardList, cardImages, now, id).run();
  } else {
    await db.prepare(
      `INSERT INTO decks (id, game_id, name, detail, cover_url, card_list, card_images, sample, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).bind(id, gameId, name, detail, coverUrl, cardList, cardImages, now, now).run();
  }
  const coverError = await saveCover(db, id, body.coverData);
  if (coverError) return coverError;
  return json({ ok: true, id: id });
}

async function deleteDeck(db, body) {
  const id = cleanStr(body.id, 40);
  const deck = await db.prepare("SELECT id FROM decks WHERE id=?").bind(id).first();
  if (!deck) return fail("That deck no longer exists.", 404);
  // Past plays keep their deckName snapshot; the id is never reused.
  await db.batch([
    db.prepare("DELETE FROM covers WHERE game_id=?").bind(id),
    db.prepare("INSERT OR IGNORE INTO removed_ids (id) VALUES (?)").bind(id),
    db.prepare("DELETE FROM decks WHERE id=?").bind(id),
  ]);
  return json({ ok: true });
}

async function removeGame(db, body) {
  const id = cleanStr(body.id, 40);
  const game = await db.prepare("SELECT id FROM games WHERE id=?").bind(id).first();
  if (!game) return fail("That game no longer exists.", 404);
  const gameDecks = (await db.prepare("SELECT id FROM decks WHERE game_id=?").bind(id).all()).results;
  const stmts = [
    db.prepare("DELETE FROM loans WHERE game_id=?").bind(id),
    db.prepare("DELETE FROM covers WHERE game_id=?").bind(id),
    db.prepare("UPDATE plays SET game_id='' WHERE game_id=?").bind(id),
    db.prepare("INSERT OR IGNORE INTO removed_ids (id) VALUES (?)").bind(id),
    db.prepare("DELETE FROM games WHERE id=?").bind(id),
  ];
  gameDecks.forEach(function (d) {
    stmts.push(db.prepare("DELETE FROM covers WHERE game_id=?").bind(d.id));
    stmts.push(db.prepare("INSERT OR IGNORE INTO removed_ids (id) VALUES (?)").bind(d.id));
  });
  stmts.push(db.prepare("DELETE FROM decks WHERE game_id=?").bind(id));
  await db.batch(stmts);
  return json({ ok: true });
}

function cleanNames(v) {
  if (!Array.isArray(v)) return [];
  const seen = {};
  const out = [];
  v.forEach(function (n) {
    const name = cleanStr(n, 60);
    const key = name.toLowerCase();
    if (name && !seen[key]) { seen[key] = 1; out.push(name); }
  });
  return out.slice(0, 30);
}

async function savePlay(db, body) {
  const gameId = cleanStr(body.gameId, 40);
  const game = gameId ? await db.prepare("SELECT id, title FROM games WHERE id=?").bind(gameId).first() : null;
  if (!game) return fail("Pick a game for this play.");
  const players = cleanNames(body.players);
  if (!players.length) return fail("Add at least one player.");
  const winners = cleanNames(body.winners).filter(function (w) {
    return players.some(function (p) { return p.toLowerCase() === w.toLowerCase(); });
  }).map(function (w) {
    return players.find(function (p) { return p.toLowerCase() === w.toLowerCase(); });
  });
  const scores = {};
  if (body.scores && typeof body.scores === "object") {
    players.forEach(function (p) {
      const s = cleanStr(body.scores[p], 30);
      if (s) scores[p] = s;
    });
  }
  const date = cleanDate(body.date) || todayPlus(0);
  const notes = cleanStr(body.notes, 1000);
  // Optional per-player deck picks. Invalid entries (deck of another game,
  // player not in this play, duplicate player) are dropped, not fatal. The
  // deck name is snapshotted so history survives the deck being deleted.
  const playDecks = [];
  if (Array.isArray(body.decks)) {
    const seenPlayers = {};
    for (const entry of body.decks.slice(0, 30)) {
      if (!entry || typeof entry !== "object") continue;
      const player = players.find(function (p) {
        return p.toLowerCase() === cleanStr(entry.player, 60).toLowerCase();
      });
      if (!player || seenPlayers[player.toLowerCase()]) continue;
      const deckId = cleanStr(entry.deckId, 40);
      if (!deckId) continue;
      const deck = await db.prepare("SELECT id, name FROM decks WHERE id=? AND game_id=?")
        .bind(deckId, game.id).first();
      if (!deck) continue;
      seenPlayers[player.toLowerCase()] = 1;
      playDecks.push({ player: player, deckId: deck.id, deckName: deck.name });
    }
  }
  const id = cleanStr(body.id, 60);
  if (id) {
    const existing = await db.prepare("SELECT id FROM plays WHERE id=?").bind(id).first();
    if (!existing) return fail("That play no longer exists.", 404);
    await db.prepare(
      `UPDATE plays SET game_id=?, game_title=?, date=?, players_json=?, winners_json=?,
        scores_json=?, decks_json=?, notes=? WHERE id=?`
    ).bind(game.id, game.title, date, JSON.stringify(players), JSON.stringify(winners),
      JSON.stringify(scores), JSON.stringify(playDecks), notes, id).run();
    return json({ ok: true, id: id });
  }
  const newId = "p" + randomId(10);
  await db.prepare(
    `INSERT INTO plays (id, game_id, game_title, date, players_json, winners_json, scores_json, decks_json, notes, sample, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).bind(newId, game.id, game.title, date, JSON.stringify(players), JSON.stringify(winners),
    JSON.stringify(scores), JSON.stringify(playDecks), notes, new Date().toISOString()).run();
  return json({ ok: true, id: newId });
}

async function saveLoan(db, body) {
  const gameId = cleanStr(body.gameId, 40);
  const game = gameId ? await db.prepare("SELECT id FROM games WHERE id=?").bind(gameId).first() : null;
  if (!game) return fail("Pick a game to lend.");
  const borrower = cleanStr(body.borrower, 80);
  if (!borrower) return fail("Who is borrowing it?");
  const id = cleanStr(body.id, 60);
  const returnedDate = cleanDate(body.returnedDate);
  if (!returnedDate) {
    const open = await db.prepare(
      "SELECT id FROM loans WHERE game_id=? AND (returned_date='' OR returned_date IS NULL) AND id<>?"
    ).bind(gameId, id || "").first();
    if (open) return fail("That game is already lent out. Return it first.");
  }
  const fields = [gameId, borrower, cleanDate(body.dateOut) || todayPlus(0),
    cleanDate(body.dueDate), returnedDate, cleanStr(body.fee, 40)];
  if (id) {
    const existing = await db.prepare("SELECT id FROM loans WHERE id=?").bind(id).first();
    if (!existing) return fail("That loan no longer exists.", 404);
    await db.prepare(
      `UPDATE loans SET game_id=?, borrower=?, date_out=?, due_date=?, returned_date=?, fee=? WHERE id=?`
    ).bind(...fields, id).run();
    return json({ ok: true, id: id });
  }
  const newId = "l" + randomId(10);
  await db.prepare(
    `INSERT INTO loans (id, game_id, borrower, date_out, due_date, returned_date, fee, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId, ...fields, new Date().toISOString()).run();
  return json({ ok: true, id: newId });
}

async function clearSamples(db) {
  const sampleGames = (await db.prepare("SELECT id FROM games WHERE sample=1").all()).results;
  const sampleGameIds = {};
  sampleGames.forEach(function (g) { sampleGameIds[g.id] = 1; });
  const allDecks = (await db.prepare("SELECT id, game_id, sample FROM decks").all()).results;
  const stmts = [db.prepare("DELETE FROM plays WHERE sample=1")];
  allDecks.forEach(function (d) {
    if (d.sample || sampleGameIds[d.game_id]) {
      stmts.push(db.prepare("DELETE FROM covers WHERE game_id=?").bind(d.id));
      stmts.push(db.prepare("INSERT OR IGNORE INTO removed_ids (id) VALUES (?)").bind(d.id));
      stmts.push(db.prepare("DELETE FROM decks WHERE id=?").bind(d.id));
    }
  });
  sampleGames.forEach(function (g) {
    stmts.push(db.prepare("DELETE FROM loans WHERE game_id=?").bind(g.id));
    stmts.push(db.prepare("DELETE FROM covers WHERE game_id=?").bind(g.id));
    stmts.push(db.prepare("UPDATE plays SET game_id='' WHERE game_id=?").bind(g.id));
    stmts.push(db.prepare("INSERT OR IGNORE INTO removed_ids (id) VALUES (?)").bind(g.id));
  });
  stmts.push(db.prepare("DELETE FROM games WHERE sample=1"));
  await db.batch(stmts);
  return json({ ok: true });
}

async function importAll(db, body) {
  const data = body.data;
  if (!data || !Array.isArray(data.games) || !Array.isArray(data.plays) || !Array.isArray(data.loans)) {
    return fail("That file is not a Board Game Library backup.");
  }
  const now = new Date().toISOString();
  const stmts = [
    db.prepare("DELETE FROM loans"), db.prepare("DELETE FROM plays"),
    db.prepare("DELETE FROM covers"), db.prepare("DELETE FROM decks"),
    db.prepare("DELETE FROM games"),
    db.prepare("DELETE FROM removed_ids"),
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', '1')"),
  ];
  const gameIds = {};
  data.games.slice(0, 5000).forEach(function (g) {
    const id = cleanStr(g.id, 40) || randomId(6);
    const title = cleanStr(g.title, 160);
    if (!title || gameIds[id]) return;
    gameIds[id] = 1;
    stmts.push(db.prepare(
      `INSERT INTO games (id, title, cover_url, acquired_date, bought_where, publisher, designer, illustrator, storage, condition,
        players_min, players_max, play_minutes, upc, video_url, sample, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, title, /^https?:\/\//i.test(g.coverUrl || "") ? cleanStr(g.coverUrl, 2000) : "",
      cleanDate(g.acquiredDate), cleanStr(g.boughtWhere, 160), cleanStr(g.publisher, 160), cleanStr(g.designer, 160), cleanStr(g.illustrator, 160), cleanStr(g.storage, 160),
      cleanStr(g.condition, 300), cleanInt(g.playersMin, 1, 99), cleanInt(g.playersMax, 1, 99),
      cleanInt(g.playMinutes, 1, 100000), cleanUpc(g.upc),
      /^https?:\/\//i.test(g.videoUrl || "") ? cleanStr(g.videoUrl, 2000) : "", g.sample ? 1 : 0,
      cleanStr(g.createdAt, 40) || now, now));
    const cover = data.covers && data.covers[id];
    if (typeof cover === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(cover) && cover.length < 600000) {
      stmts.push(db.prepare("INSERT OR REPLACE INTO covers (game_id, data_url) VALUES (?, ?)").bind(id, cover));
    }
  });
  const deckIds = {};
  (Array.isArray(data.decks) ? data.decks : []).slice(0, 20000).forEach(function (d) {
    const id = cleanStr(d.id, 40) || randomId(6);
    const gid = cleanStr(d.gameId, 40);
    const name = cleanStr(d.name, 160);
    if (!name || !gameIds[gid] || gameIds[id] || deckIds[id]) return;
    deckIds[id] = 1;
    const importedImages = parseCardImages(d.cardImages);
    stmts.push(db.prepare(
      `INSERT INTO decks (id, game_id, name, detail, cover_url, card_list, card_images, sample, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, gid, name, cleanStr(d.detail, 300),
      /^https?:\/\//i.test(d.coverUrl || "") ? cleanStr(d.coverUrl, 2000) : "",
      typeof d.cardList === "string" ? d.cardList.slice(0, 8000) : "",
      Object.keys(importedImages).length ? JSON.stringify(importedImages) : "",
      d.sample ? 1 : 0, now, now));
    const cover = data.covers && data.covers[id];
    if (typeof cover === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(cover) && cover.length < 600000) {
      stmts.push(db.prepare("INSERT OR REPLACE INTO covers (game_id, data_url) VALUES (?, ?)").bind(id, cover));
    }
  });
  data.plays.slice(0, 20000).forEach(function (p) {
    const players = cleanNames(p.players);
    if (!players.length) return;
    const playDecks = [];
    if (Array.isArray(p.decks)) {
      const seenPlayers = {};
      p.decks.slice(0, 30).forEach(function (entry) {
        if (!entry || typeof entry !== "object") return;
        const player = players.find(function (pl) {
          return pl.toLowerCase() === cleanStr(entry.player, 60).toLowerCase();
        });
        const deckName = cleanStr(entry.deckName, 160);
        if (!player || !deckName || seenPlayers[player.toLowerCase()]) return;
        seenPlayers[player.toLowerCase()] = 1;
        playDecks.push({ player: player, deckId: cleanStr(entry.deckId, 40), deckName: deckName });
      });
    }
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO plays (id, game_id, game_title, date, players_json, winners_json, scores_json, decks_json, notes, sample, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(cleanStr(p.id, 60) || "p" + randomId(10),
      gameIds[cleanStr(p.gameId, 40)] ? cleanStr(p.gameId, 40) : "",
      cleanStr(p.gameTitle, 160), cleanDate(p.date), JSON.stringify(players),
      JSON.stringify(cleanNames(p.winners)),
      JSON.stringify(p.scores && typeof p.scores === "object" ? p.scores : {}),
      JSON.stringify(playDecks),
      cleanStr(p.notes, 1000), p.sample ? 1 : 0, now));
  });
  const openByGame = {};
  data.loans.slice(0, 20000).forEach(function (l) {
    const gid = cleanStr(l.gameId, 40);
    if (!gameIds[gid]) return;
    let returned = cleanDate(l.returnedDate);
    if (!returned && openByGame[gid]) returned = cleanDate(l.dateOut) || todayPlus(0);
    if (!returned) openByGame[gid] = 1;
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO loans (id, game_id, borrower, date_out, due_date, returned_date, fee, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(cleanStr(l.id, 60) || "l" + randomId(10), gid, cleanStr(l.borrower, 80),
      cleanDate(l.dateOut), cleanDate(l.dueDate), returned, cleanStr(l.fee, 40), now));
  });
  (Array.isArray(data.removedIds) ? data.removedIds : []).slice(0, 5000).forEach(function (id) {
    const clean = cleanStr(id, 40);
    if (clean && !gameIds[clean] && !deckIds[clean]) {
      stmts.push(db.prepare("INSERT OR IGNORE INTO removed_ids (id) VALUES (?)").bind(clean));
    }
  });
  await db.batch(stmts);
  return json({ ok: true });
}

// KeyForge auto-import: look a deck up in the Master Vault by exact name,
// deck UUID, or a URL containing the UUID (keyforgegame.com/deck-details/…,
// decksofkeyforge.com/decks/…). Returns everything the deck form needs;
// nothing is saved here — David checks the filled form and taps Save.
const KF_SETS = {
  341: "Call of the Archons", 435: "Age of Ascension", 452: "Worlds Collide",
  453: "Mass Mutation", 479: "Dark Tidings", 496: "Winds of Exchange",
};
async function kfFetch(url) {
  const opts = { headers: { "Accept": "application/json", "User-Agent": "IAmAcrena Board Game Library" } };
  let timer = null;
  if (typeof AbortController !== "undefined") {
    const controller = new AbortController();
    opts.signal = controller.signal;
    timer = setTimeout(function () { controller.abort(); }, 10000);
  }
  try {
    return await fetch(url, opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function kfDeckResult(deck, linkedCards) {
  const byId = {};
  (linkedCards || []).forEach(function (c) { if (c && c.id) byId[c.id] = c; });
  const houses = (deck._links && Array.isArray(deck._links.houses))
    ? deck._links.houses.map(function (h) { return cleanStr(h, 60); }).filter(Boolean)
    : [];
  const cardIds = (deck._links && Array.isArray(deck._links.cards)) ? deck._links.cards : [];
  const notes = [];
  const cards = [];
  const cardImages = {};
  cardIds.forEach(function (cid) {
    const c = byId[cid];
    if (!c || !c.card_title) return;
    const title = cleanStr(c.card_title, 160);
    cards.push({ title: title, house: cleanStr(c.house, 60),
      maverick: !!c.is_maverick, anomaly: !!c.is_anomaly });
    const img = cleanStr(c.front_image, 2000);
    if (img && /^https:\/\//i.test(img) && !cardImages[title]) cardImages[title] = img;
  });
  if (cards.length !== 36) {
    notes.push("Master Vault returned " + cards.length + " cards, not 36 — check the list before saving.");
  }
  // Group by house in deck-house order. A maverick/anomaly is printed in a
  // house outside the deck's three; it occupies a slot in the house that is
  // short of 12 printed cards. Its name stays plain in the list (a
  // "(maverick)" suffix would break the client parser and image lookup), so
  // mavericks are called out in notes instead.
  const groups = {};
  houses.forEach(function (h) { groups[h] = []; });
  const strays = [];
  cards.forEach(function (c) {
    if (groups[c.house]) groups[c.house].push(c.title);
    else strays.push(c);
  });
  strays.forEach(function (c) {
    let target = null;
    houses.forEach(function (h) {
      if (target === null && groups[h].length < 12) target = h;
    });
    if (target === null) target = houses[0] || c.house || "Cards";
    if (!groups[target]) { groups[target] = []; houses.push(target); }
    groups[target].push(c.title);
    notes.push(c.title + " is a " + (c.anomaly ? "anomaly" : "maverick") +
      " (printed " + (c.house || "unknown house") + ", listed under " + target + ").");
  });
  cards.forEach(function (c) {
    if ((c.maverick || c.anomaly) && groups[c.house]) {
      notes.push(c.title + " is a " + (c.anomaly ? "anomaly" : "maverick") + ".");
    }
  });
  const lines = houses.filter(function (h) { return groups[h] && groups[h].length; })
    .map(function (h) {
      const counts = {}, order = [];
      groups[h].forEach(function (title) {
        if (!(title in counts)) { counts[title] = 0; order.push(title); }
        counts[title]++;
      });
      return h + ": " + order.map(function (title) {
        return counts[title] > 1 ? title + " x" + counts[title] : title;
      }).join(", ");
    });
  const expansion = (typeof deck.expansion === "number") ? deck.expansion : null;
  return json({
    ok: true,
    name: cleanStr(deck.name, 160),
    houses: houses,
    expansion: expansion,
    setName: (expansion !== null && KF_SETS[expansion]) ? KF_SETS[expansion] : "",
    cardCount: cards.length,
    cardList: lines.join("\n"),
    cardImages: cardImages,
    notes: notes,
  });
}
async function kfImport(body) {
  const query = cleanStr(body.query, 500);
  if (!query) return fail("Type a deck name, or paste its Master Vault link or deck ID.");
  const uuidMatch = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/.exec(query);
  let resp;
  try {
    if (uuidMatch) {
      resp = await kfFetch("https://www.keyforgegame.com/api/decks/" +
        encodeURIComponent(uuidMatch[0].toLowerCase()) + "/?links=cards");
    } else {
      resp = await kfFetch("https://www.keyforgegame.com/api/decks/?page=1&page_size=10&search=" +
        encodeURIComponent(query) + "&links=cards");
    }
  } catch (e) {
    return fail("KeyForge's Master Vault could not be reached. Check the name, or type the list in by hand.", 502);
  }
  if (resp.status === 404) {
    return fail(uuidMatch
      ? "Master Vault has no deck with that ID. Check the link and try again."
      : "No deck by that name in Master Vault. Check the spelling — it has to match the printed name.", 404);
  }
  if (!resp.ok) return fail("Master Vault lookup failed (" + resp.status + "). Try again in a bit.", 502);
  const data = await resp.json().catch(function () { return null; });
  if (!data) return fail("Master Vault sent something unreadable. Try again in a bit.", 502);
  const linkedCards = (data._linked && Array.isArray(data._linked.cards)) ? data._linked.cards : [];
  if (uuidMatch) {
    const deck = Array.isArray(data.data) ? data.data[0] : (data.data || data);
    if (!deck || !deck.name) return fail("Master Vault has no deck with that ID. Check the link and try again.", 404);
    return kfDeckResult(deck, linkedCards);
  }
  const decks = Array.isArray(data.data) ? data.data : [];
  const exact = decks.filter(function (d) {
    return d && typeof d.name === "string" && d.name.toLowerCase() === query.toLowerCase();
  });
  if (exact.length === 1) return kfDeckResult(exact[0], linkedCards);
  if (!decks.length) {
    return fail("No deck by that name in Master Vault. Check the spelling — it has to match the printed name.", 404);
  }
  const candidates = [];
  decks.forEach(function (d) {
    if (d && d.name && candidates.indexOf(d.name) === -1) candidates.push(cleanStr(d.name, 160));
  });
  return json({
    ok: false,
    error: exact.length > 1
      ? "More than one deck has that exact name — paste its Master Vault link or deck ID instead."
      : "No exact match for that name. Did you mean one of these?",
    candidates: candidates.slice(0, 10),
  });
}

async function upcLookup(body) {
  const upc = cleanUpc(body.upc);
  if (!upc) return fail("That does not look like a UPC/EAN barcode.");
  let resp;
  try {
    // Free UPC tier allows ~6 lookups/minute; one patient retry smooths a
    // scanning session instead of failing the game being added.
    for (let attempt = 0; attempt < 2; attempt++) {
      resp = await fetch("https://api.upcitemdb.com/prod/trial/lookup?upc=" + encodeURIComponent(upc), {
        headers: { "Accept": "application/json" },
      });
      if (resp.status !== 429 || attempt === 1) break;
      await new Promise(function (r) { setTimeout(r, 11000); });
    }
  } catch (e) {
    return fail("UPC lookup could not be reached. Type the title in instead.", 502);
  }
  if (resp.status === 429) {
    return fail("UPC lookup hit its free daily limit. Type the title in, or try again tomorrow.", 429);
  }
  if (resp.status === 400) return json({ ok: true, found: false, invalid: true, upc: upc });
  if (!resp.ok) return fail("UPC lookup failed (" + resp.status + "). Type the title in instead.", 502);
  const data = await resp.json().catch(function () { return null; });
  const item = data && Array.isArray(data.items) ? data.items[0] : null;
  if (!item) return json({ ok: true, found: false, upc: upc });
  let image = "";
  if (Array.isArray(item.images) && item.images.length) {
    image = cleanStr(item.images[0], 2000);
  }
  // Pull the cover down server-side so it is stored with the game instead of
  // hotlinking a retailer image that may vanish.
  let coverData = "";
  if (/^https?:\/\//i.test(image)) {
    try {
      const imgResp = await fetch(image);
      const type = imgResp.headers.get("Content-Type") || "";
      if (imgResp.ok && /^image\/(jpeg|png|webp)/.test(type)) {
        const buf = new Uint8Array(await imgResp.arrayBuffer());
        if (buf.length > 0 && buf.length < 400000) {
          let binary = "";
          for (let i = 0; i < buf.length; i += 8192) {
            binary += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
          }
          coverData = "data:" + type.split(";")[0] + ";base64," + btoa(binary);
        }
      }
    } catch (e) { /* cover is optional */ }
  }
  return json({
    ok: true, found: true, upc: upc,
    title: cleanStr(item.title, 160), brand: cleanStr(item.brand, 120),
    image: image, coverData: coverData,
  });
}

export async function onRequest(context) {
  const db = context.env.LIBRARY_DB;
  if (!db) return fail("Library database is not connected yet.", 500);
  const url = new URL(context.request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  // GET /board-game-library/api/cover/<gameId>
  if (context.request.method === "GET" && parts[parts.length - 2] === "cover") {
    await ensureSchema(db);
    const row = await db.prepare("SELECT data_url FROM covers WHERE game_id=?")
      .bind(decodeURIComponent(parts[parts.length - 1])).first();
    if (!row) return new Response("No cover.", { status: 404 });
    const match = /^data:(image\/(?:jpeg|png|webp));base64,(.*)$/.exec(row.data_url);
    if (!match) return new Response("Bad cover.", { status: 500 });
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Response(bytes, {
      headers: { "Content-Type": match[1], "Cache-Control": "private, max-age=86400" },
    });
  }
  if (context.request.method !== "POST") return fail("Method not allowed.", 405);
  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return fail("Bad request.");
  }
  try {
    await ensureSchema(db);
    switch (body.action) {
      case "load": return json(await loadAll(db, !!body.includeCovers));
      case "saveGame": return await saveGame(db, body);
      case "removeGame": return await removeGame(db, body);
      case "saveDeck": return await saveDeck(db, body);
      case "deleteDeck": return await deleteDeck(db, body);
      case "savePlay": return await savePlay(db, body);
      case "deletePlay":
        await db.prepare("DELETE FROM plays WHERE id=?").bind(cleanStr(body.id, 60)).run();
        return json({ ok: true });
      case "saveLoan": return await saveLoan(db, body);
      case "returnLoan": {
        const id = cleanStr(body.id, 60);
        await db.prepare("UPDATE loans SET returned_date=? WHERE id=? AND (returned_date='' OR returned_date IS NULL)")
          .bind(cleanDate(body.returnedDate) || todayPlus(0), id).run();
        return json({ ok: true });
      }
      case "deleteLoan":
        await db.prepare("DELETE FROM loans WHERE id=?").bind(cleanStr(body.id, 60)).run();
        return json({ ok: true });
      case "clearSamples": return await clearSamples(db);
      case "import": return await importAll(db, body);
      case "upcLookup": return await upcLookup(body);
      case "kfImport": return await kfImport(body);
      default: return fail("Unknown action.");
    }
  } catch (e) {
    return fail("Library error: " + (e && e.message ? e.message : "unknown"), 500);
  }
}
