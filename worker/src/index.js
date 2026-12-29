// Dart game store (Skovhugger and Jorden rundt): a Cloudflare Worker in front of one D1 table (see ../schema.sql).
//
//   GET /games       -> { games: [{ id, finishedAt, game }] }, newest first
//   PUT /games/:id   <- { key, game }   create the game, or replace it if `key` matches the one it was created with
//
// No accounts. A phone makes a random id + secret key when a game starts; only the holder of the key
// can change that game later (e.g. after "Fortryd sidste pil" on the end screen). Nothing can be deleted
// through the API. Every game is checked against the app's shape before it is stored.

const ROUNDS = 10, MIN_TEAMS = 2, MAX_TEAMS = 4, MAX_PLAYERS = 4, MAX_NAME = 40, MAX_BODY = 32 * 1024;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
});

async function sha256(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isName = s => typeof s === "string" && s.length <= MAX_NAME;

// A turn in any of the three formats the app has used (see docs/architecture.md, turnValue).
function validTurn(t) {
  if (typeof t === "number") return isInt(t, 0, 180);
  if (!Array.isArray(t) || t.length > 3) return false;
  return t.every(d => typeof d === "number" ? isInt(d, 0, 60)
    : d && typeof d === "object" && isInt(d.n, 0, 25) && isInt(d.m, 1, 3));
}

// Jorden rundt: darts are 0-3 and who throws next depends on the hits, so the game is replayed to see that it
// ends exactly with the last turn. Same rules as replay() in ../../index.html.
// alternate: player 1 of every team throws, then player 2 of every team. Without it a whole team throws before the next.
// bull: the bull (21) comes after 20. Games from before it was added don't have it and end on 20.
function rundtFinished({ teams, turns, jump, match, bull, alternate }) {
  const last = bull ? 21 : 20;
  let i = 0;
  const home = teams.map(() => false), pos = teams.map(() => 1);
  const okTurn = t => Array.isArray(t) && t.length >= 1 && t.length <= 3 && t.every(d => isInt(d, 0, jump ? 3 : 1));
  const slots = teams.flatMap((t, ti) => t.players.map((_, pi) => [ti, pi]));
  if (alternate) slots.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  // every player whose team is not home throws once; false on a missing or impossible turn
  const round = play => slots.every(([ti]) => home[ti] || (okTurn(turns[i]) && play(ti, turns[i++])));
  if (match) {
    for (let n = 1; n <= last;) {
      let hit = false;
      if (!round((ti, t) => {
        const at = t.findIndex(d => d);
        if (at >= 0) hit = true;
        return at < 0 ? t.length === 3 : at === t.length - 1;   // a hit ends the turn
      })) return false;
      if (hit) n++;
    }
  } else {
    while (!home.includes(true)) {
      if (!round((ti, t) => {
        for (const d of t) {
          if (home[ti]) return false;                           // darts after the last target
          if (!d) continue;
          if (pos[ti] === last) home[ti] = true; else pos[ti] = Math.min(last, pos[ti] + d);
        }
        return home[ti] || t.length === 3;
      })) return false;
    }
  }
  return i === turns.length;
}

// Returns a clean copy with only the known fields, or a string saying what is wrong.
function cleanGame(g) {
  if (!g || typeof g !== "object") return "game missing";
  const { teams, turns, roundUp, finishedAt } = g;
  if (!Array.isArray(teams) || teams.length < MIN_TEAMS || teams.length > MAX_TEAMS) return "bad teams";
  for (const t of teams) {
    if (!t || !isName(t.name) || !Array.isArray(t.players) || t.players.length < 1 || t.players.length > MAX_PLAYERS
      || !t.players.every(isName)) return "bad team";
  }
  const when = new Date(finishedAt);
  if (typeof finishedAt !== "string" || isNaN(when) || when > Date.now() + 864e5) return "bad finishedAt";
  const common = { teams: teams.map(t => ({ name: t.name, players: [...t.players] })), turns, finishedAt: when.toISOString() };
  if (g.mode === "rundt") {
    const match = g.match === true, jump = g.jump === true, bull = g.bull === true, alternate = g.alternate === true;
    if (match && (teams.length !== 2 || jump)) return "bad rules";
    if (!Array.isArray(turns) || !rundtFinished({ teams, turns, jump, match, bull, alternate })) return "game not finished";
    return { mode: "rundt", jump, match, ...(bull && { bull }), ...(alternate && { alternate }), ...common };
  }
  if (g.mode !== undefined && g.mode !== "skov") return "unknown game";
  const players = teams.reduce((n, t) => n + t.players.length, 0);
  if (!Array.isArray(turns) || turns.length !== ROUNDS * players) return "game not finished";
  if (!turns.every(validTurn)) return "bad turn";
  return { roundUp: roundUp !== false, ...common };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === "/games" && req.method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, finished_at, data FROM games ORDER BY finished_at DESC LIMIT 5000").all();
      return json({ games: results.map(r => ({ id: r.id, finishedAt: r.finished_at, game: JSON.parse(r.data) })) });
    }

    const m = url.pathname.match(/^\/games\/([A-Za-z0-9_-]{8,40})$/);
    if (m && req.method === "PUT") {
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: "too large" }, 413);
      let body;
      try { body = JSON.parse(text); } catch { return json({ error: "bad json" }, 400); }
      if (!body || typeof body.key !== "string" || body.key.length < 16 || body.key.length > 80) return json({ error: "bad key" }, 400);
      const game = cleanGame(body.game);
      if (typeof game === "string") return json({ error: game }, 400);

      const id = m[1], hash = await sha256(body.key), now = new Date().toISOString();
      const row = await env.DB.prepare("SELECT key_hash FROM games WHERE id = ?1").bind(id).first();
      if (row && row.key_hash !== hash) return json({ error: "forbidden" }, 403);
      await env.DB.prepare(
        `INSERT INTO games (id, key_hash, finished_at, data, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET finished_at = excluded.finished_at, data = excluded.data, updated_at = excluded.updated_at
         WHERE games.key_hash = excluded.key_hash`)
        .bind(id, hash, game.finishedAt, JSON.stringify(game), now).run();
      return json({ ok: true, id }, row ? 200 : 201);
    }

    return json({ error: "not found" }, 404);
  },
};
