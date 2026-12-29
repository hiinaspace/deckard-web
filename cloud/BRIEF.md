# Load Cockatrice decks and card lists

For an agent on a fresh Linux machine. Read `AGENTS.md` and `docs/packs.md` first.

Cockatrice is a free card table program. It saves decks as `.cod` files and card lists as `cards.xml`, both XML. This app reads text decklists, packs and Card Game Simulator games, but neither of these.

## Done when

- **`.cod` decks.** Dropping a `.cod` file on the page, or choosing it with the file button, loads its main deck through the current card source, as if the same lines had been typed into **Load decklist**. Sideboard cards stay out, and the status line says how many were left out.
- **`cards.xml`.** The **Cards from** box accepts the URL of a Cockatrice card list, and the same file can be dropped on the page. It becomes a `CardSource` (`src/sources.ts`), so **Load decklist** and `.cod` decks resolve against it. Support the v4 format and the older v3 one. A card printed in several sets is one card, with the first printing that has a picture. A card with no picture shows as a plain named card.
- Take the format from Cockatrice's own schema and parser on GitHub (`Cockatrice/Cockatrice`), and name the files you used in a code comment. Read them; don't copy code, because that project is GPL and this one is public domain.
- Malformed XML, the wrong root element, and an empty list each give a clear status message and leave the table alone.
- Playwright tests in `tests/` cover all of the above with small invented fixtures. Use no real card names or art, and no network.
- `docs/packs.md` says what is read and what isn't, and the README has one line about it.
- `npm run build` and `npm run verify` pass, or fail exactly as they do on `main`.

Node 24 is expected. The tests take the browser from `CHROMIUM_PATH`. Skip the headset and Steam Frame instructions in `AGENTS.md`. Pushing to `main` publishes the site, so don't.

## Working rules

- This is one task on one machine: start no other sessions or subagents. Aim to finish within an hour; at 90 minutes, push what works and report.
- Start your work from `origin/main`, not from the branch this brief is on, and leave this file out of your commits.
- Push early and after each working step, to the branch this session was given (never `main`). Anything unpushed is lost when the machine goes away. Don't open a pull request.
- Commit as `Hiina <hiina@hiina.space>` (set `user.name` and `user.email` in this clone), and end each message with `Assisted-by: Claude:<your model id>`. No `Signed-off-by`.
- If the network policy blocks something, report the host and what it was for. Don't work around the policy.

## Report, in the final message

1. The branch and commit, and what changed in two or three sentences.
2. The exact check commands and their results, including checks that failed or were skipped, and why.
3. About the machine: minutes from start to the first passing test run, total minutes, what had to be installed, hosts that were blocked, peak disk use.
4. What was not checked.
