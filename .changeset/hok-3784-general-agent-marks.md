---
'@hokusai/scan': minor
'@hokusai/core': patch
---

Public agent attribution protocol 2.0.0 (HOK-3784). General Cursor and Copilot marks now count: the `cursoragent@cursor.com` and `Copilot@users.noreply.github.com` co-authors, `cursor/` branches and Copilot Autofix. A PR with several tools' marks is named `multiple` and lists them in `agents`, instead of losing its agent status. VS Code's automatic `copilot@github.com` line is not agent evidence, and a PR with only that mark is unknown. The Cursor ID is now `cursor`.
