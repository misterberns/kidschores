# Release Checklist

The canonical checklist for cutting a KidsChores release. This exists because the
0.8.0 → 0.9.0 arc bumped `VERSION`/`CHANGELOG` on every release while README,
SECURITY.md, `.env.example`, and the screenshots silently froze at 0.8.0 —
nothing enumerated them. Now something does.

## Version numbers

Since 1.0.0 a version is `MAJOR.MINOR.PATCH`, and each part answers one question for
the person who runs the app. Take the first row that fits anything in the release.

| Raise | When | Examples |
|---|---|---|
| **MAJOR** (2.0.0) | Updating needs something from them, or breaks something they use | a setting is renamed or newly required, a port or data folder moves, going back to the older version would not work, an API path that tokens use is removed or changed |
| **MINOR** (1.1.0) | The app can do something new, or a page works differently | a new page, button, setting or optional environment variable, a redesign |
| **PATCH** (1.0.1) | Nothing new to learn | bug fixes, wording, speed, library and security updates |

- A feature is never a PATCH, however small. (0.14.2 and 0.18.2 were features.)
- A MAJOR release starts its changelog entry with what to do before updating.
- Pull requests do not touch the number. They add a line under `[Unreleased]` in
  `CHANGELOG.md`, and the release picks the number from what is listed there.
- A published number is never reused. A bad release is fixed by the next PATCH.
- Only the newest release gets fixes.
- Releases before 1.0.0 did not follow these rules and keep their numbers.

## 1. Set the version

- [ ] `python scripts/version.py set X.Y.Z`. It edits `VERSION`, `frontend/package.json`
      and its lockfile, `backend/app/main.py` and both places in `README.md`, and dates
      the `[Unreleased]` changelog entry. It refuses a lower number or an empty entry.
- [ ] On a MAJOR release, update the supported-versions table in `SECURITY.md`

CI runs `python scripts/version.py check`, so a place that disagrees fails the pull request.

## 2. Content surfaces (judgment — update what the release changed)

- [ ] `CHANGELOG.md` — read the entry as a user would (every release)
- [ ] `README.md` feature list / tech stack / env-var table / architecture tree —
      if the release added features, env vars, routers, or changed Docker bases/ports
- [ ] `.env.example` — if env vars were added/changed
- [ ] `CONTRIBUTING.md` — if test/dev workflow or project structure changed
- [ ] `ROADMAP.md` — strike shipped items, note deferrals
- [ ] **Screenshots** — if the UI changed visibly, recapture the key pages:
      ```bash
      cd e2e && API_URL=http://192.168.87.35:3104 FRONTEND_URL=http://192.168.87.35:3104 \
        npx playwright test -g "capture all screenshots" --project=screenshots
      ```
      (Run against the freshly-bumped test instance — or, for pre-merge captures,
      against the rebuilt LOCAL stack with `API_URL=http://localhost:3103
      FRONTEND_URL=http://localhost:3103`. The onboarding/login sets have
      their own test: `-g "capture onboarding screenshots"`. `screenshots/` must
      keep exactly 26 files — see CLAUDE.md.)
      **⚠ e2e/.env pins the NAS test instance (:3104) as the default target for ALL
      e2e runs.** A pre-merge "full suite green" or screenshot capture without the
      explicit localhost override validates the OLD deployed version, not your
      branch (near-miss in the v0.12.0 arc — the first capture showed v0.11
      rendering). Command-line env vars beat `.env`; always pass them for
      pre-merge runs.
      **Then EYEBALL EVERY recaptured image, both themes — never a sample.**
      The v0.10.0 invisible-Allowance-card bug was IN allowance-light.png and
      shipped because only 5 of 26 captures were reviewed. The axe
      `ui/contrast.spec.ts` gate catches text-contrast programmatically, but
      layout/visual regressions still need human eyes on all of them.

## 3. Ship

- [ ] Release PR (`release/vX.Y.Z` from `github/main`) → CI green → merge
- [ ] Sync remotes: `git fetch github main && git merge --ff-only github/main && git push forgejo main`
- [ ] Tag: `git tag -a vX.Y.Z -m "..." && git push github vX.Y.Z && git push forgejo vX.Y.Z`
- [ ] GitHub release (`gh release create vX.Y.Z ...`)
- [ ] Forgejo release (`POST /api/v1/repos/wakanda/kidschores-app/releases`)

## 4. Deploy

- [ ] Build images (`scripts/kc-build.sh`), `docker save` → `scp -O` → `docker load`
      on the GT (registry pull is blocked by step-ca trust)
- [ ] **Save the `forgejo.wakanda.lan:8443/wakanda/...` names, not the `ghcr.io` ones.**
      `docker load` brings only the tags that were saved, and the NAS composes name the
      forgejo image. `kc-build.sh` adds that tag. Before `up`, confirm on the GT that
      `docker image inspect forgejo.wakanda.lan:8443/wakanda/kidschores-ui:X.Y.Z` (and
      `-backend`) succeeds, and use `up --pull never`. A missing tag makes `up` try the
      registry and stop with `manifest unknown` (2026-11-11; the old container keeps running)
- [ ] **Prod** (`/volume1/gt-stacks/kidschores/`): DB backup first
      (in-container `VACUUM INTO`), compose `.bak`, bump image tags,
      `docker compose -p kidschores-ui --env-file stack.env config --quiet` gate,
      `up -d --force-recreate`; verify both hostnames 200 through Traefik +
      running `app.version`
- [ ] **Test instance** (`/volume1/gt-stacks/kidschores-test/`, `:3104`): same bump
      (project `kidschores-test`) — it is the default local e2e target, don't let it drift
- [ ] Homelab repo: sync `nas-bringup/stacks/kidschores*/` mirrors +
      `portainer-stacks/kidschores-stack.yml`, write the CHANGE record

## Backlog / known gaps

- No PR template / no e2e README (low priority)
