---
applyTo: '**'
---

# Adapter Contract

- Put all vendor-specific code (ids, flags, env vars, file paths, id shapes, protocol values, text) inside
  `// ===== vendor adapters: BEGIN/END =====` in `fleet`. Core never names a vendor, quoted or bare.
- Never branch on vendor in core (`vendor === '…'`, `a.id === '…'`); call an adapter field instead.
- Before adding an adapter field, check whether an existing seam fits (`env` may be a function, `prepareRun`,
  `check`, `parser().end`, `acp.configure`). Add a field only if it is meaningful for every vendor.
- Make every new adapter field optional, single-purpose, guarded in core (`a.x ? a.x(...) : default`), and list it
  in the adapter-contract comment at the top of the adapter section. Absent ⇒ exactly the previous behaviour.
- Never let one adapter reference another adapter's object or helpers.
- Read capabilities only through `capsOf(vendor)` and features only through `vendorInfo(v).on(id)`.
- Express a fundamental limit as a `caps` entry and a version-dependent behaviour as a `features` entry
  (`since`/`verified` = the version actually checked live; `probe` only if `--help` reliably shows it).
- Refuse unsupported requests with exit 3 and a `text.refusals` entry stating what, why, and what to do instead.
  If disabling a feature would silently weaken a guarantee, refuse rather than degrade.
- A new vendor adopts fleet's existing semantics (live `send` never interrupts; `--queue` only for owned ACP runs);
  never add a fleet flag to expose one vendor's behaviour.
- A vendor child that fails to start fails that run only — never `die()`/`process.exit` from child event handlers.
- Keep tests vendor-free: captured fixtures and fake binaries on a temp PATH, built from observed output.
- Never regenerate `tests/fixtures/golden.json` entries for vendors you did not change; only add keys.
