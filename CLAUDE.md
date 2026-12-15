# Claude Code

Follow `AGENTS.md` (the team's agent rules): @AGENTS.md

## Commit author on `lane-a`

Every commit on `lane-a` is authored by `valeriusxix <valeriusxix@users.noreply.github.com>`, never by
Claude. Before the first commit in a session, set it in the clone:

```bash
git config user.name valeriusxix
git config user.email valeriusxix@users.noreply.github.com
```

Check `git log -1 --format='%an <%ae>'` before pushing. Never author or co-author a commit as Claude:
no `Co-Authored-By`, `Claude-Session` or other AI trailers in commit messages or pull requests.
