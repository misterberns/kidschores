---
name: diagnosing-bugs
description: "Use for: finding the cause of a bug, failure or slowdown in KidsChores (FastAPI backend, React frontend, scheduled jobs, kiosk, push, Docker setup) before changing anything. Use it whenever something is reported broken, throwing, failing, flaky, wrong or slow, when a first fix did not hold, or when asked to debug or diagnose. Keywords: debug, diagnose, bug, broken, not working, error, access denied, wrong points, streak, regression, flaky, slow. NOT for: new features, releases (docs/RELEASE.md)."
metadata:
  source: adapted from github.com/mattpocock/skills v1.3.2 (558baad), skills/engineering/diagnosing-bugs, MIT, see LICENSE.txt; adapted 2026-12-29
---

# Diagnosing bugs in KidsChores

One idea carries this skill: **get one command that goes red on this exact bug before forming a theory.** With
that command, finding the cause is mostly mechanical. Without it, a fix is a guess, and nothing can show that it
worked.

**This repository is public.** Keep real names, email addresses, hostnames, IP addresses, tokens and database
contents out of tests, fixtures, issues and commit messages. Rebuild the case with made-up data.

## 0. Is a family's instance down right now?

Restore service first and diagnose second. Before a restart or rollback, save what it would erase: recent logs,
the container's state, the time, the running version (`/api/health`) and what changed last. Back up the database
before anything that could write to it. A restart that "fixed" it is a clue, not a cause.

For a small bug whose cause is visible in the error itself, use phases 1 and 5 and skip the rest. Say that you did.

## 1. Build the red command

Look for a known answer first: search `CHANGELOG.md`, the GitHub issues and `git log` for the symptom. A match is
a hypothesis to test, not a verdict.

Then build the quickest check that shows the symptom as it was reported. If a test tool is missing, set it up as
`CONTRIBUTING.md` describes; do not skip the check.

| Where it shows | Good red command |
|---|---|
| API, points, claims, streaks, permissions, jobs | from `backend/`: `python -m pytest tests/<file> -k <name>` (temporary SQLite database, no running stack) |
| Component or hook | from `frontend/`: `npm test -- <file>` |
| Types or build | from `frontend/`: `npm run build` |
| Whole page, sign-in, kiosk | one Playwright test against a local stack (below) |
| Scheduled job | call the job function in a test and check the rows it should have written |
| Wrong only sometimes | a loop that counts failures out of N runs |
| Slow | a timing taken several times, or a query plan |
| Worked before | the same test on the old and new version, or `git bisect run` in a separate worktree |

**Playwright resets the database it points at.** Without explicit addresses it can also pick a deployed instance
and test the wrong version. Always name a local stack started with `ENVIRONMENT=development` whose data you can
lose, and set both addresses:

```bash
cd e2e
API_URL=http://localhost:3103 FRONTEND_URL=http://localhost:3103 npx playwright test <file> --project chromium
```

The frontend container has no source mount, so run `docker compose build frontend` and restart it after a frontend
change, or you will be testing the old code.

**Phase 1 is done when you have run one command, seen it fail, and it is:**

- **Exact:** it fails on the reported symptom, not on something nearby, and would pass once fixed.
- **Repeatable:** same answer each run, or a measured failure rate for an intermittent bug.
- **Quick:** seconds where possible. Narrow the scope or skip setup to get there.
- **Runnable without a person.** If someone has to click, ask for that one step and say what to report back.

Then prove the check itself is sound: it should pass on something known to work. A check that fails on
everything says nothing about this bug.

**If you catch yourself reading code to build a theory before this command exists, stop and build it.**

**If you cannot build one,** say so and list what you tried. Ask for the missing piece: the role and device used,
the browser console, or permission to add temporary logging. For a rare failure, the next step is logging that
will catch it, not a speculative fix.

## 2. Shrink it

Remove kids, chores, settings and steps one at a time, re-running after each. Stop when removing anything left
makes it pass. What remains is where the cause lives, and usually becomes the regression test.

## 3. Hypothesize

Write three to five possible causes, ranked, before testing any. One idea on its own anchors you to it. Each needs
a prediction that could prove it wrong:

> If X is the cause, then changing Y makes the failure stop, and Z should show ...

Drop any idea that has no prediction. Always consider what changed recently (a commit, an upgrade, a dependency),
and whether the test itself is wrong. Two kinds of cause are easy to miss in this app:

- **Who is signed in.** A parent, a kid and a kiosk device see different data. Reproduce it as the reported role.
- **What time it is.** Timestamps are stored in UTC while "today" is the family's local day, so a bug may appear
  only in the evening. Use `backend/app/timeutil.py` and fix the clock in the test.

Share the ranked list in a line each before testing. Whoever reported it may rule one out at once. Carry on
without waiting.

## 4. Test one thing at a time

Each probe answers one prediction. Change one variable, run the red command, record the result, put it back.
Rule causes out in writing so they are not tried twice.

- Prefer looking (a debugger, a query, the network tab) to adding logs.
- Tag temporary log lines with one unique marker such as `[DEBUG-a4f2]`, so one search finds them all.
- For slowness, measure a baseline and narrow down by halves. Logs rarely show it.

The cause is found when you can turn the failure on and off with it.

## 5. Fix, and prove it

1. Turn the shrunken case into a failing test where the bug really happens, and watch it fail. If no test can
   reach it, say so: that is a finding about the code.
2. Make the smallest fix that addresses the cause.
3. Watch the test pass, then run the **original** red command from phase 1 and watch it pass too.
4. Run the suite for each side you touched. If the change affects what a kid can see or do, also run
   `e2e/ui/kid-journey.spec.ts`.

Fix the reason the data went bad, not only the bad data. Corrected rows go wrong again if their cause remains.

## 6. Clean up and report

- Search for the debug marker and remove every hit. Delete throwaway scripts, and undo test settings.
- Look for the same mistake elsewhere, and name what you found.
- Follow `CLAUDE.md` and `CONTRIBUTING.md` for commits and pull requests. This skill grants no extra permission
  to commit, push, release or deploy.

Report, in plain words:

1. **Cause**, and the evidence that proves it.
2. **Fix**, or the proposed fix if it needs approval.
3. **Proof:** the red command, failing before and passing after.
4. **What is still unproven**, and what will catch it if it returns.

## Verification

The diagnosis is complete only if you can answer yes to all four: Did the red command fail before the fix? Does
that same command pass now? Can you turn the failure on and off with the cause? Is every debug marker gone?
If any answer is no, report the cause as "likely", not "found".
