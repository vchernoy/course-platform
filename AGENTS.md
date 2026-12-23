# Instructions for AI agents

For every agent that works in this repository (Claude, Codex and others). `CLAUDE.md` points here.

## Merging pull requests

Merge a pull request, without asking first, once all of these are true:

1. **Conflicts are resolved.** If the branch conflicts with `main`, merge `main` into it and resolve them first.
2. **Checks are green** on the latest commit: every CI job (`check`, `build`, `browser`) and the Vercel build.
3. **An independent review has passed.** The reviewer is a person or an agent that didn't write the change, and its findings are fixed or filed as issues. If the change was more than a trivial edit after the review, the reviewer looks at it again.

Never skip or weaken a test to get green. A merge to `main` deploys https://activepress.app.
