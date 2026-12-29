# Dart

A score app for two darts games: *Skovhugger* and *Jorden rundt* (around the clock). You pick the game on the first screen.

Skovhugger is a team version of "halve-it": everyone aims at the same target, and a team that misses the whole round has its score cut in half.

**Play it here: https://msvante.github.io/dart/** (built for a phone held at the dartboard, in Danish.)

<p>
  <img src="docs/img/setup.png" width="190" alt="Setup screen with two teams side by side">
  <img src="docs/img/game.png" width="190" alt="Game screen in the 16 round">
  <img src="docs/img/chop.png" width="190" alt="A team's score being chopped in half">
</p>

## Skovhugger in 30 seconds

- 2–4 teams, each with 1–4 players.
- There are 10 rounds, played in this order: **15 · 16 · double · 17 · 18 · triple · 19 · 20 · 41 · bull**.
- Each round, every player on every team throws three darts at the round's target. The team adds up what hit.
- If **nobody on the team** hits the target in a round, the team's score is **halved** (rounded up by default).
- The team with the most points after 10 rounds wins.

The full rules, with edge cases and a worked example, are in [docs/rules.md](docs/rules.md).

## Jorden rundt in 30 seconds

- Hit 1, then 2, then 3, up to 20, and finish on the bull (outer or inner). A hit moves you on at once, also in the middle of a turn. Teammates share a position.
- The first team to hit the bull wins. The round is finished first; if more teams get there, fewest darts in that round wins.
- Option: a double moves you 2 ahead and a triple 3. Off by default.
- Option: **match play**, for 2 teams. Both aim at the same target, and the fewest darts wins it. All 21 targets are played. Off by default.

<p>
  <img src="docs/img/home.png" width="190" alt="Landing page with the two games">
  <img src="docs/img/rundt.png" width="190" alt="Jorden rundt: the board shows what is hit and what is next">
  <img src="docs/img/rundt-match.png" width="190" alt="Jorden rundt as match play">
</p>

## Using the app

1. **Setup.** Pick a game. **‹ Vælg spil** takes you back to pick the other one. Name the teams and players. Tap the dashed **+** column to add a team. Tap **Start spil**.
2. **Throw.** Every dart is one tap: **Miss**, or the value it scored (e.g. `17 · 34 · 51`). The green dot shows which dart you're on. After the third dart, the app moves to the next player.
3. **Fix mistakes.** The ↺ button in the top right undoes one dart at a time. It can step back into the previous player's turn.
4. **Halving.** When a team misses a whole round, its old score is shown being chopped in two, and the new score appears in red.
5. **End.** After the bull round you get the winner, the final standings and a round-by-round table. From there you can play again with the same teams.
6. **History.** Every finished game is saved to a shared history, from any phone. **Historik** shows all games, a player board and a card per player.

The game in progress is saved on the phone. You can lock the screen, reload or close the tab without losing it.

A screen-by-screen guide is in [docs/user-guide.md](docs/user-guide.md).

## Documentation

| Document | For | Contents |
|---|---|---|
| [docs/rules.md](docs/rules.md) | Players | The rules, how each round scores, halving and rounding, ties, a worked example |
| [docs/user-guide.md](docs/user-guide.md) | Players | Each screen and button, undo, menu, saving, troubleshooting |
| [docs/architecture.md](docs/architecture.md) | Developers | Code layout, state and storage format, scoring engine, rendering, input, undo |
| [docs/design.md](docs/design.md) | Designers / developers | The visual system, and why the UI looks and behaves as it does (with the decision history) |
| [docs/development.md](docs/development.md) | Developers | Running locally, tests, screenshots, deploying, how to change rules or limits |
| [docs/adr/](docs/adr/README.md) | Developers | Architecture decisions: the history backend, and why its API is open |
| [CLAUDE.md](CLAUDE.md) | Claude Code | Short working notes for AI-assisted changes |

## Tech in one paragraph

The whole app is one static file, [`index.html`](index.html), with inline CSS and plain JavaScript. It has no framework, no build step and no runtime dependencies. No fonts or analytics are loaded. The game in progress lives in the browser's `localStorage`, under the key `skovhugger.v1`. Finished games go to a small Cloudflare Worker + D1 database in [`worker/`](worker), which the history screens read. GitHub Pages serves the file straight from the `main` branch. [`package.json`](package.json) exists only for the Playwright tests.

```bash
npm install && npx playwright install chromium   # once
npm test                                         # end-to-end smoke tests
```

## License

No license file has been added yet. All rights are reserved by the author until one is.
