# Dependencies

Runtime: Node.js >=20 (MIT plus Node's third-party notices); built-in modules
only. No npm runtime/development packages are downloaded by tests.

Optional user-installed integrations: Claude Code and Codex CLIs and their
model services. Each has its own license/account requirements. They are not
bundled. Install from vendor documentation and verify the required capabilities.
A public executable version does not necessarily support socket/queue messaging.

Release tooling: Python >=3.11 standard library (PSF license), npm distributed
with Node, and GitHub Actions checkout@v4/setup-node@v4/setup-python@v5/
upload-artifact@v4. GitHub CLI is used only for preparing a future draft release.
No other project is required.
