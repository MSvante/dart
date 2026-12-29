// End-to-end smoke test for index.html. Drives the real page in headless Chromium.
//   npm install          (once, installs Playwright)
//   npx playwright install chromium   (once, if no browser is cached)
//   npm test
// Set CHROME_PATH to use a specific Chromium/headless-shell binary instead.
import { chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import worker from "../worker/src/index.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const URL = pathToFileURL(path.join(root, "index.html")).href;
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
let failed = 0;

// A fake of worker/src/index.js, so tests never touch the network.
// api.games: id -> { key, game }; api.puts counts PUTs; api.down = true makes every request fail.
async function fakeApi(page) {
  const api = { games: new Map(), puts: 0, down: false };
  await page.route(/workers\.dev\/games/, async route => {
    const req = route.request(), cors = { "Access-Control-Allow-Origin": "*" };
    if (api.down) return route.abort();
    if (req.method() === "GET") return route.fulfill({ headers: cors, json: { games: [...api.games].map(([id, g]) =>
      ({ id, finishedAt: g.game.finishedAt, game: g.game })) } });
    if (req.method() === "PUT") {
      api.puts++;
      const id = req.url().split("/").pop(), body = req.postDataJSON(), had = api.games.get(id);
      if (had && had.key !== body.key) return route.fulfill({ status: 403, headers: cors, json: { error: "forbidden" } });
      api.games.set(id, body);
      return route.fulfill({ status: had ? 200 : 201, headers: cors, json: { ok: true } });
    }
    return route.fulfill({ status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET, PUT", "Access-Control-Allow-Headers": "Content-Type" } });
  });
  return api;
}

// Runs a game through the real Worker with a throwaway database. Returns [status, stored game or error].
async function workerPut(game) {
  let stored = null;
  const DB = { prepare: sql => ({ bind: (...a) => ({ first: async () => null, run: async () => { if (sql.startsWith("INSERT")) stored = JSON.parse(a[3]); } }) }) };
  const res = await worker.fetch(new Request("https://x/games/testgame1", { method: "PUT", body: JSON.stringify({ key: "k".repeat(24), game }) }), { DB });
  return [res.status, stored || (await res.json()).error];
}

async function fresh(mode = "skov") {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.api = await fakeApi(page);
  await page.goto(URL);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.click(`[data-mode="${mode}"]`);
  return { page, errors };
}
const darts = page => async (...vs) => { for (const v of vs) await page.click(`#padArea [data-p="${v}"]`); };
const scores = page => page.locator("#rows .sc").allTextContents();

// The worked example from docs/rules.md: 2 teams x 1 player, ends 363 vs 93.
async function playExample(page, names = []) {
  await page.click('[data-rmplayer="0:1"]'); await page.click('[data-rmplayer="1:1"]');
  for (const [i, n] of names.entries()) await page.fill(`[data-player="${i}:0"]`, n);
  await page.click("#startBtn");
  const D = darts(page);
  await D(45, 15, 0); await D(15, 0, 0);       // 15:   60 / 15
  await D(32, 16, 0); await D(0, 0, 0);        // 16:  108 / 8   (halved, rounded up)
  await D(40, 0, 0);  await D(36, 10, 0);      // D:   148 / 54
  await D(0, 0, 0);   await D(51, 17, 0);      // 17:   74 / 122
  await D(18, 18, 18); await D(36, 0, 0);      // 18:  128 / 158
  await D(60, 0, 0);  await D(57, 0, 0);       // T:   188 / 215
  await D(19, 0, 0);  await D(38, 19, 0);      // 19:  207 / 272
  await D(20, 20, 0); await D(0, 0, 0);        // 20:  247 / 136
  await page.click('#padArea [data-t="41"]'); await D(0);   // 41: 288 / 68
  await D(50, 25, 0); await D(25, 0, 0);       // bull: 363 / 93
}

async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`); }
}

await test("setup: starts with 2 teams of 2, caps at 4 teams and 4 players, floors at 2 and 1", async () => {
  const { page, errors } = await fresh();
  assert.equal(await page.locator("[data-team]").count(), 2);
  assert.equal(await page.locator("[data-rmteam]").count(), 0, "no remove-team button at 2 teams");
  await page.click("[data-addteam]"); await page.click("[data-addteam]");
  assert.equal(await page.locator("[data-team]").count(), 4);
  assert.equal(await page.locator("[data-addteam]").count(), 0, "add-team column gone at 4");
  for (let i = 0; i < 3; i++) await page.click('[data-addplayer="2"]');
  assert.equal(await page.locator('[data-player^="2:"]').count(), 4);
  assert.equal(await page.locator('[data-addplayer="2"]').count(), 0, "+ spiller gone at 4");
  await page.click('[data-rmplayer="0:1"]');
  assert.equal(await page.locator('[data-rmplayer^="0:"]').count(), 0, "no − at 1 player");
  await page.click('[data-rmteam="3"]'); await page.click('[data-rmteam="2"]');
  assert.equal(await page.locator("[data-team]").count(), 2);
  assert.deepEqual(errors, []);
});

await test("full game, 2 teams x 1 player, ends 363 vs 93", async () => {
  const { page, errors } = await fresh();
  await playExample(page);
  assert.ok(await page.isVisible("#end"));
  assert.match(await page.textContent("#winner"), /Vinder\s*Hold 1\s*363 point/);
  assert.deepEqual(await page.locator("#finalRows .sc").allTextContents(), ["363", "93"]);
  assert.deepEqual(errors, []);
});

await test("halving rounds down when the toggle is off (15 -> 7)", async () => {
  const { page } = await fresh();
  await page.click('[data-rmplayer="0:1"]'); await page.click('[data-rmplayer="1:1"]');
  await page.uncheck("#roundUp"); await page.click("#startBtn");
  const D = darts(page);
  await D(15, 0, 0); await D(15, 0, 0);       // 15: 15 / 15
  await D(16, 0, 0); await D(0, 0, 0);        // 16: 31 / 7
  assert.deepEqual(await scores(page), ["31", "7"]);
});

await test("undo steps back one dart, also into the previous player's turn", async () => {
  const { page } = await fresh();
  await page.click("#startBtn");                // 2 teams x 2 players
  const D = darts(page);
  await D(15, 0, 30);                           // player 1 done
  assert.match(await page.textContent("#who"), /Spiller 2/);
  await page.click("#undoBtn");
  assert.match(await page.textContent("#who"), /Spiller 1\s*15 · –/);
  await page.click("#undoBtn");
  assert.match(await page.textContent("#who"), /Spiller 1\s*15$/);
});

await test("a game in progress survives a reload, mid-turn darts included", async () => {
  const { page, errors } = await fresh();
  await page.click("#startBtn");
  await darts(page)(15, 0, 0, 45);
  await page.reload();
  assert.ok(await page.isVisible("#game"));
  assert.match(await page.textContent("#who"), /Spiller 2\s*45/);
  assert.deepEqual(errors, []);
});

await test("a finished game is saved once, and saved again with the same id after an undo", async () => {
  const { page, errors } = await fresh();
  await playExample(page, ["Bent", "Lotte"]);
  await page.waitForFunction(() => /Gemt i historikken/.test(document.getElementById("saveMsg").textContent));
  const api = page.api;
  assert.equal(api.games.size, 1);
  const [id, saved] = [...api.games][0];
  assert.equal(saved.game.turns.length, 20);
  assert.deepEqual(saved.game.teams.map(t => t.players[0]), ["Bent", "Lotte"]);
  await page.reload();                              // re-rendering the end screen must not send again
  await page.waitForTimeout(300);
  assert.equal(api.puts, 1);
  await page.click("#endUndo");                     // back into the last turn: 25 then a new last dart
  await darts(page)(50);
  await page.waitForFunction(() => /Gemt/.test(document.getElementById("saveMsg").textContent));
  await page.waitForTimeout(200);
  assert.equal(api.games.size, 1, "same game id, not a new row");
  assert.equal(api.puts, 2);
  assert.deepEqual(api.games.get(id).game.turns.at(-1), [25, 0, 50]);
  assert.deepEqual(errors, []);
});

await test("a game finished offline waits in the outbox and is sent on the next visit", async () => {
  const { page, errors } = await fresh();
  page.api.down = true;
  await playExample(page);
  await page.waitForFunction(() => /Ikke gemt endnu/.test(document.getElementById("saveMsg").textContent));
  assert.equal(page.api.games.size, 0);
  page.api.down = false;
  await page.reload();
  await page.waitForFunction(() => /Gemt i historikken/.test(document.getElementById("saveMsg").textContent));
  assert.equal(page.api.games.size, 1);
  assert.equal(await page.evaluate(() => localStorage.getItem("skovhugger.outbox")), "{}");
  assert.deepEqual(errors, []);
});

await test("history: game list, old game table, player board and player card", async () => {
  const { page, errors } = await fresh();
  await playExample(page, ["Bent", "Lotte"]);
  await page.click("#againBtn");                    // second game: same teams, new id
  const D = darts(page);
  for (let r = 0; r < 10; r++) {                    // Bent misses everything, Lotte hits once a round
    const pad = { 0: 15, 1: 16, 2: 40, 3: 17, 4: 18, 5: 60, 6: 19, 7: 20, 9: 25 };
    if (r === 8) { await D(0); await page.click('#padArea [data-t="41"]'); continue; }
    await D(0, 0, 0); await D(pad[r], 0, 0);
  }
  await page.waitForFunction(() => /Gemt/.test(document.getElementById("saveMsg").textContent));
  assert.equal(page.api.games.size, 2);

  await page.click("#endHistBtn");
  await page.waitForFunction(() => document.querySelectorAll("#histBody .g").length === 2);
  assert.match(await page.textContent("#histMeta"), /2 spil/);
  await page.click("#histBody .g >> nth=1");        // the older game: the worked example
  assert.ok(await page.isVisible("#hgame"));
  assert.match(await page.textContent("#hgBody .winner"), /Vinder\s*Hold 1\s*363 point/);
  await page.click('#hgBody [data-card="bent"]');
  assert.ok(await page.isVisible("#player"));
  assert.match(await page.textContent("#pBody"), /Bent/);
  assert.match(await page.locator("#pBody .side").innerText(), /2 spil · 1 sejr/);
  await page.click("#player [data-back]");
  await page.click("#hgame [data-back]");
  await page.click('#histTabs [data-tab="players"]');
  assert.equal(await page.textContent("#histTitle"), "Tavlen");
  assert.deepEqual(await page.locator("#histBody tr[data-card] td:first-child").allTextContents(), ["Lotte", "Bent"]);   // 1 win each; Lotte has the higher average
  await page.click("#history [data-back]");
  assert.ok(await page.isVisible("#end"));
  assert.deepEqual(errors, []);
});

// ---------- landing page and Jorden rundt ----------
const marks = page => async (...ms) => { for (const m of ms) await page.click(`#padArea [data-m="${m}"]`); };
const target = page => page.locator("#padArea [data-m='1']").textContent();
const savedGame = async page => {
  await page.waitForFunction(() => /Gemt/.test(document.getElementById("saveMsg").textContent));
  return [...page.api.games.values()].at(-1).game;
};
async function startRundt(names = ["Bent", "Lotte"], opts = {}) {
  const { page, errors } = await fresh("rundt");
  await page.click('[data-rmplayer="0:1"]'); await page.click('[data-rmplayer="1:1"]');
  for (const [i, n] of names.entries()) await page.fill(`[data-player="${i}:0"]`, n);
  if (opts.jump) await page.check("#jump");
  if (opts.match) await page.check("#match");
  await page.click("#startBtn");
  return { page, errors, M: marks(page) };
}

await test("landing: pick a game, go back and pick the other, switch from the menu, teams are kept", async () => {
  const { page, errors } = await fresh("skov");
  assert.equal(await page.textContent("#setupTitle"), "Skovhugger");
  assert.ok(await page.isVisible("#roundUp")); assert.ok(await page.isHidden("#jump"));
  await page.fill('[data-team="0"]', "Øksen");
  await page.click("#toHome"); await page.click('[data-mode="rundt"]');
  assert.equal(await page.textContent("#setupTitle"), "Jorden rundt");
  assert.equal(await page.inputValue('[data-team="0"]'), "Øksen");
  assert.ok(await page.isHidden("#roundUp"));
  assert.equal(await page.isChecked("#jump"), false); assert.equal(await page.isChecked("#match"), false);
  await page.click("#startBtn"); await marks(page)(1);
  page.on("dialog", d => d.accept());
  await page.click("#menuBtn"); await page.click("#menuHomeBtn");
  assert.ok(await page.isVisible("#home"));
  await page.click('[data-mode="skov"]'); await page.click("#startBtn");
  assert.ok(await page.isVisible('#padArea [data-p="45"]'));
  assert.deepEqual(errors, []);
});

await test("setup: match play is only for 2 teams and turns the jump option off", async () => {
  const { page } = await fresh("rundt");
  await page.check("#jump"); await page.check("#match");
  assert.ok(await page.isDisabled("#jump")); assert.equal(await page.isChecked("#jump"), false);
  assert.equal(await page.locator("[data-addteam]").count(), 0);
  await page.uncheck("#match"); await page.click("[data-addteam]");
  assert.ok(await page.isDisabled("#match"));
});

await test("Jorden rundt: bull ends it, the round is finished, and fewest darts in it wins", async () => {
  const { page, errors, M } = await startRundt();
  assert.equal(await target(page), "1");
  assert.equal(await page.locator('#padArea [data-m="2"]').count(), 0, "no double key without the option");
  for (let i = 0; i < 6; i++) { await M(1, 1, 1); await M(1, 1, 1); }   // both have hit 18
  await M(1, 0, 1); await M(1, 0, 1);                                    // both have hit 20
  assert.equal(await target(page), "Bull"); assert.equal(await page.textContent("#rundt .aim"), "Bull");
  await M(0, 1);                                                         // Bent home with dart 2
  assert.ok(await page.isVisible("#game"), "Lotte still gets her turn");
  assert.equal(await page.textContent("#roundPill"), "Sidste runde");
  await M(1);                                                            // Lotte home with dart 1: turn ends by itself
  assert.match(await page.textContent("#winner"), /Vinder\s*Hold 2\s*Bull ramt efter 22 pile/);
  const g = await savedGame(page);
  assert.deepEqual([g.mode, g.jump, g.match, g.bull, g.turns.length], ["rundt", false, false, true, 16]);
  assert.deepEqual(await workerPut(g), [201, g]);
  await page.click("#endUndo");
  assert.equal(await target(page), "Bull", "undo gives back the dart before");
  await M(0, 1);
  assert.match(await page.textContent("#winner"), /Uafgjort/);
  assert.deepEqual(errors, []);
});

await test("Jorden rundt: the board shows what is done, the target and where the others are", async () => {
  const { page, M } = await startRundt();
  const fill = n => page.getAttribute(`#rundt [data-n="${n}"]`, "fill");
  await M(1, 1, 1); await M(1, 0, 0);
  assert.equal(await page.textContent("#rundt .aim"), "4");
  assert.deepEqual([await fill(3), await fill(4), await fill(5)], ["var(--ink)", "var(--red)", "var(--hair)"]);
  assert.equal(await page.locator("#rundt [data-n='2'] + text + .ring").count(), 1, "Hold 2 needs 2");
  assert.equal(await page.locator("#rundt .ring").count(), 1);
  assert.deepEqual(await page.locator("#rows .sc").allTextContents(), ["4", "2"]);
});

await test("Jorden rundt: double and triple jump 2 and 3, but never past the bull", async () => {
  const { page, M } = await startRundt([], { jump: true });
  await M(2); assert.equal(await target(page), "3");
  await M(3); assert.equal(await target(page), "6");
  await M(0); await M(0, 0, 0);
  await M(3, 3, 3); await M(0, 0, 0);                                    // 6 -> 15
  await M(3); assert.equal(await target(page), "18");
  await M(1); assert.equal(await target(page), "19");
  await M(3); await M(0, 0, 0);
  assert.equal(await target(page), "Bull", "T19 stops at the bull");
  assert.equal(await page.locator('#padArea [data-m="2"]').count(), 0, "one key for both bulls");
  await M(1); await M(0, 0, 0);
  assert.match(await page.textContent("#winner"), /Hold 1/);
  const g = await savedGame(page);
  assert.equal((await workerPut(g))[0], 201);
});

await test("Jorden rundt: teammates share a position, and nobody throws for a team that is home", async () => {
  const { page } = await fresh("rundt");
  const M = marks(page);
  await page.click('[data-rmplayer="1:1"]'); await page.click("#startBtn");   // 2 against 1
  await M(1, 1, 1);
  assert.match(await page.textContent("#who"), /Spiller 1\s*Hold 2/); assert.equal(await target(page), "1");
  await M(0, 0, 0);
  assert.match(await page.textContent("#who"), /Spiller 2\s*Hold 1/); assert.equal(await target(page), "4");
  await M(1, 1, 1);                                                      // 6 hit
  for (let i = 0; i < 2; i++) { await M(1, 1, 1); await M(0, 0, 0); await M(1, 1, 1); }   // 18 hit
  await M(1, 1, 1);
  assert.match(await page.textContent("#lastMsg"), /er i mål/);
  assert.match(await page.textContent("#who"), /Hold 2/);
  await page.reload();
  assert.match(await page.textContent("#who"), /Hold 2/, "resumes after reload");
  await M(0, 0, 0);
  assert.ok(await page.isVisible("#end"));
  assert.equal((await workerPut(await savedGame(page)))[0], 201);
});

await test("match play: fewest darts wins, equal is shared, nobody hits = again, all 21 are played", async () => {
  const { page, errors, M } = await startRundt(["Bent", "Lotte"], { match: true });
  await M(0, 1); await M(1);                                             // 1 to Lotte
  assert.match(await page.textContent("#lastMsg"), /1 vundet af Hold 2/);
  assert.equal(await target(page), "2");
  await M(0, 0, 0); await M(0, 0, 0);
  assert.equal(await target(page), "2"); assert.match(await page.textContent("#lastMsg"), /kast igen/);
  await M(0, 1); await M(0, 1);                                          // 2 shared
  assert.match(await page.textContent("#rundt .big"), /1 op/);
  for (let n = 3; n <= 20; n++) { await M(1); await M(0, 0, 0); }        // decided long before the end
  assert.ok(await page.isVisible("#game"));
  assert.equal(await target(page), "Bull");
  assert.match(await page.textContent("#roundPill"), /21 af 21/);
  assert.equal((await page.locator("#rundt .holes span").allTextContents()).join(" ").replace(/\s+/g, " "), "1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 Bull");
  await M(0, 0, 0); await M(1);
  assert.match(await page.textContent("#winner"), /Hold 1\s*18–2 i mål · 1 delt/);
  const g = await savedGame(page);
  assert.equal(g.match, true); assert.deepEqual(await workerPut(g), [201, g]);
  assert.deepEqual(errors, []);
});

await test("history keeps the two games apart", async () => {
  const { page, errors, M } = await startRundt();
  for (let i = 0; i < 6; i++) { await M(1, 1, 1); await M(0, 0, 0); }
  await M(1, 1, 1); await M(1, 0, 0);
  await savedGame(page);
  page.on("dialog", d => d.accept());
  await page.click("#endHomeBtn"); await page.click('[data-mode="skov"]');
  await page.click("#startBtn"); await page.click("#menuBtn"); await page.click("#newBtn");
  await page.fill('[data-player="0:0"]', "Bent");
  await page.click("#startBtn");
  for (let i = 0; i < 400 && await page.isVisible("#game"); i++) await page.locator("#padArea button").first().click();
  await page.waitForFunction(() => /Gemt/.test(document.getElementById("saveMsg").textContent));
  await page.click("#endHistBtn");
  await page.waitForFunction(() => /^1 spil/.test(document.getElementById("histMeta").textContent));
  assert.match(await page.textContent("#histBody"), /halvering|Lige/);
  await page.click('[data-hmode="rundt"]');
  assert.match(await page.textContent("#histBody .g"), /Klassisk[\s\S]*Hold 1\s*21 pile/);
  await page.click("#histBody .g");
  assert.match(await page.textContent("#hgBody"), /Bull ramt efter 21 pile/);
  await page.click('#hgBody [data-card="lotte"]');
  assert.match(await page.locator("#pBody .side").innerText(), /1 spil · 0 sejre/);
  assert.equal(await page.textContent("#pBody .big"), "5");              // 1 of 21 darts
  await page.click("#player [data-back]"); await page.click("#hgame [data-back]");
  await page.click('#histTabs [data-tab="players"]');
  assert.match(await page.textContent("#histBody"), /21 pile\s*Hurtigst til bull/);
  assert.deepEqual(errors, []);
});

await test("the Worker refuses broken Jorden rundt games and still takes Skovhugger games", async () => {
  const teams = [{ name: "A", players: ["a"] }, { name: "B", players: ["b"] }], finishedAt = "2026-12-29T12:00:00.000Z";
  const base = { mode: "rundt", jump: false, match: false, teams, finishedAt };
  const race = []; for (let i = 0; i < 6; i++) race.push([1, 1, 1], [0, 0, 0]); race.push([1, 1], [0, 0, 0]);
  const st = async g => (await workerPut(g))[0];
  assert.equal(await st({ ...base, turns: race }), 201, "from before the bull was added: ends on 20");
  assert.equal(await st({ ...base, bull: true, turns: race }), 400, "bull missing");
  assert.equal(await st({ ...base, bull: true, turns: [...race.slice(0, -2), [1, 1, 1], [0, 0, 0]] }), 201);
  assert.equal(await st({ ...base, turns: race.slice(0, -1) }), 400, "unfinished");
  assert.equal(await st({ ...base, turns: [...race, [0, 0, 0]] }), 400, "extra turn");
  assert.equal(await st({ ...base, turns: [[2, 1, 1], ...race.slice(1)] }), 400, "double without the option");
  assert.equal(await st({ ...base, match: true, turns: race }), 400, "wrong rules");
  assert.equal(await st({ ...base, mode: "501", turns: race }), 400, "unknown game");
  assert.deepEqual(await workerPut({ teams, roundUp: true, turns: Array(20).fill([0, 0, 0]), finishedAt }),
    [201, { roundUp: true, teams, turns: Array(20).fill([0, 0, 0]), finishedAt }]);
});

// Games in progress when a new version is published. Uses the version before Jorden rundt, from git history.
await test("a Skovhugger game started in the old version goes on in this one", async () => {
  const old = execFileSync("git", ["show", "0796e55:index.html"], { cwd: root, encoding: "utf8" });
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await fakeApi(page);
  let html = old;
  await page.route("http://app.test/", r => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://app.test/");
  await page.click("#startBtn"); await darts(page)(15, 0, 0, 45);
  html = readFileSync(path.join(root, "index.html"), "utf8");
  await page.reload();
  assert.ok(await page.isVisible("#game")); assert.ok(await page.isVisible("#strip"));
  assert.match(await page.textContent("#who"), /Spiller 2\s*45/);
  await darts(page)(0, 0);
  assert.equal((await scores(page))[0], "60");
  assert.deepEqual(errors, []);
});

// The first published Jorden rundt ended on 20. A game started there keeps that rule, and the next one gets the bull.
await test("a Jorden rundt game started before the bull was added still ends on 20", async () => {
  const page = await browser.newPage(), errors = [], M = marks(page);
  page.on("pageerror", e => errors.push(e.message));
  page.api = await fakeApi(page);
  let html = execFileSync("git", ["show", "43bc687:index.html"], { cwd: root, encoding: "utf8" });
  await page.route("http://app.test/", r => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://app.test/");
  await page.click('[data-mode="rundt"]');
  await page.click('[data-rmplayer="0:1"]'); await page.click('[data-rmplayer="1:1"]'); await page.click("#startBtn");
  for (let i = 0; i < 6; i++) { await M(1, 1, 1); await M(0, 0, 0); }
  html = readFileSync(path.join(root, "index.html"), "utf8");
  await page.reload();
  assert.equal(await target(page), "19");
  await M(1, 1); await M(0, 0, 0);
  assert.match(await page.textContent("#winner"), /Hold 1\s*20 ramt efter 20 pile/);
  const g = await savedGame(page);
  assert.equal(g.bull, undefined); assert.deepEqual(await workerPut(g), [201, g]);
  await page.click("#againBtn");
  for (let i = 0; i < 6; i++) { await M(1, 1, 1); await M(0, 0, 0); }
  await M(1, 1);
  assert.equal(await target(page), "Bull");
  assert.deepEqual(errors, []);
});

await test("Jorden rundt: teams alternate player by player, also in match play", async () => {
  for (const match of [false, true]) {
    const { page } = await fresh("rundt"), M = marks(page), seen = [];
    if (match) await page.check("#match");
    await page.click("#startBtn");
    for (let i = 0; i < 5; i++) { seen.push((await page.textContent("#who")).replace(/\D+/g, "")); await M(0, 0, 0); }
    assert.deepEqual(seen, ["11", "12", "21", "22", "11"]);               // player, team
    for (let i = 0; i < 400 && await page.isVisible("#game"); i++) await page.locator("#padArea button").last().click();
    const g = await savedGame(page);
    assert.equal(g.alternate, true); assert.deepEqual(await workerPut(g), [201, g]);
  }
});

await test("a Jorden rundt game started when a whole team threw at a time keeps that order", async () => {
  const page = await browser.newPage(), M = marks(page);
  page.api = await fakeApi(page);
  let html = execFileSync("git", ["show", "7f783e9:index.html"], { cwd: root, encoding: "utf8" });
  await page.route("http://app.test/", r => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://app.test/");
  await page.click('[data-mode="rundt"]'); await page.click("#startBtn");
  await M(1, 1, 1);
  html = readFileSync(path.join(root, "index.html"), "utf8");
  await page.reload();
  assert.match(await page.textContent("#who"), /Spiller 2\s*Hold 1/);
  for (let i = 0; i < 400 && await page.isVisible("#game"); i++) await page.locator("#padArea button").last().click();
  const g = await savedGame(page);
  assert.equal(g.alternate, undefined); assert.deepEqual(await workerPut(g), [201, g]);
  await page.click("#againBtn"); await M(1, 1, 1);
  assert.match(await page.textContent("#who"), /Spiller 1\s*Hold 2/, "the next game alternates");
});

await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
