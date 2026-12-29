# DropLAN agent rules

## Product

DropLAN is a file-transfer tool that shows a timeline of transfers, not a messenger. Read `docs/PRODUCT_PRINCIPLES.md` (vocabulary and "will not build" list) before UI work, and the relevant docs in `/docs` before coding.

- UI icons rule: Every button and CTA must have an icon (`lucide-react` on Mac, inline SVG on phone web, vector/Material icons on Android), including tabs, popups, and toast actions. Always keep the visible label; icon-only buttons require an `aria-label` (or `contentDescription` on Android).

## Always, for every task

- Versioning & releases: bump the version (`npm run version:set -- <major|minor|patch>`) for every code change according to semver — `major` (`X.0.0`) for breaking protocol/architecture changes, `minor` (`X.Y.0`) for new features or capabilities, `patch` (`X.Y.Z`) for bug fixes, security patches, docs, or polish. Record entries under the bumped `## [X.Y.Z]` heading in `docs/CHANGELOG.md` (pushing `X.Y.0` to `main` automatically publishes a GitHub Release via `.github/workflows/release.yml`).
- Update docs with every change: README (root and docs index), CHANGELOG, TODO, plus every doc the change touches (API, ARCHITECTURE, DECISIONS, STATE_MANAGEMENT, FOLDER_STRUCTURE, SECURITY, KNOWN_ISSUES, SETUP). Remove stale text.
- Write unit tests (Vitest) and e2e tests (Playwright) for new behavior; a regression test for every bug fixed. Deterministic only: no fixed sleeps, isolated ports and temp folders, clean up processes.
- Run `npm run verify` and make it pass before saying "done". No `.skip`/`.only` or weakened assertions. If something cannot run here, say exactly what and why and report "not fully verified".
- Never run git commands. The owner handles git. End with the list of files changed.
- Final report: what changed, tests added, commands run with pass/fail counts, docs updated, remaining manual checks.

## Security invariants (do not weaken; see docs/SECURITY.md and docs/AUDIT.md)

- Treat file names, text, URLs, and device names as untrusted: render as text only, never build HTML from data.
- The renderer never supplies filesystem paths to the main process; use ids and validate in main.
- Phones never see other devices' names or attribution. Admin and localhost-only routes stay protected.
- New IPC channels need an allowlist entry, input validation in main, and tests.

## Style

- Chat replies: terse, bullets, no filler.
- Code, tests, and docs are written in full. The terse style applies to chat prose only, never to deliverables, and there is no token cutoff on deliverables.
- Keep changes scoped; no unsolicited refactors.
