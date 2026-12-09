---
applyTo: '**'
---

# Change Checklist

- Run `npm test && npm run check` before calling a change done; run socket tests outside any sandbox (they `EPERM` inside).
- Diff `tests/fixtures/golden.json` against the previous commit; only keys for the vendor you touched may change.
- Keep the source guard green (`tests/adapters.test.js` scans core for vendor ids and `vendor ===` branches).
- Update `docs/commands.md` (flags, per-vendor mapping tables, limits) and `docs/architecture.md` (contract, seams)
  when behaviour or the adapter contract changes; add a `CHANGELOG.md` `Unreleased` line.
- Never edit `dist/` by hand; regenerate it with `python3 tools/build_release.py`.
- Keep `fleet` and `ui.js` dependency-free; use only Node built-ins (no npm packages, no TOML/YAML/SQLite parsers).
- Never edit a user's TOML config blindly; print the snippet to paste instead (see the Codex `installHooks`).
- Keep machine-specific paths, user names, hosts, model/provider names from private gateways, and secrets out of
  shipped files and fixtures.
