# devops/standards: the family contract, checked

The design is `.planning/family-standards-2026-10.md`. This directory is its
implementation, and it is not a workspace package on purpose: a new
`packages/*` entry would change the lockfile of every pnpm repo that has
`inite-shared/packages/*` in its workspace.

| Path | What |
|---|---|
| `bin/inite-standards.mjs` | the CLI: `check`, `lint`, `sizes`, `access`, `access-model`, `layout`, `protection`, `ci-verdict`, `drift`, `rules` |
| `lib/` | the rules (`checks.mjs`), what a product says (`copy-rules.mjs`, with its catalogues in `copy/`), the ratchets, the pin, secrets (`secrets.mjs` the tree, `secret-diff.mjs` what a change adds), the routes that meet no guard (`access-rules.mjs`), the access model (`access-model.mjs`: every route handler, server action and back-office page behind a guard that reads the product's one policy), workflow reading, GitHub reads, what a deploy may remove on the shared host (`host-safety.mjs`), every door to the host gated (`doors.mjs`), the env contract (`env-rules.mjs`, with `lib/shared-env.json`: the names the shared packages read), what a site shows search engines and assistants (`seo-rules.mjs`), how an API answers an error (`api-rules.mjs`), analytics and the cookie banner from `@inite/landing/consent` (`analytics-rules.mjs`), what can change is changed at runtime (`runtime-config-rules.mjs`) |
| `family/family.sh` | the wrapper every repo carries as `scripts/family.sh`, byte for byte |
| `family/gate.sh` | the one list of checks: pre-commit (`GATE_SCOPE=commit`, scoped) and full; `gate <PR>` hands over to `pr-gate.sh` |
| `family/pr-gate.sh` | the PR gate on your machine: the PR head in a clean worktree, the full gate, e2e, secrets, audit, then the `gate` status |
| `family/lock.sh` | the machine's two lanes: heavy steps two at a time with the memory for the second, in order of arrival (`~/.cache/inite/gate.lock`, `gate.lock.heavy/<n>`), light steps beside them, two at a time |
| `family/release.sh` | CalVer GitHub release of main's head, the only thing that deploys |
| `family/queue.sh` | several PRs of one repo through the gate once: one queue branch, one PR, one local gate, one merge |
| `cron/family-cron.sh` | the family's timer: a sidecar beside the app calls its own endpoints on a schedule; repos carry it as `scripts/family-cron.sh` |
| `family.json` | the family: repos, profiles, the Next and Node versions, script names |
| `templates/` | the thin `ci.yml`, the head of a deploy workflow, the hook, the config |
| `MANIFEST` | the files `family.sh` fetches; add a new file here |
| `lib/layout/` | the layout probe (`inite-standards layout`): the rules run inside the page (`in-page.js`), the devices (`devices.mjs`), the scenes (`scenes.mjs`), the family's public pages (`family-routes.json`) |
| `package.json` | not a workspace package: it only declares `playwright-core`, the optional peer `layout` borrows from the repo it runs in or from elsewhere (see the layout section) |
| `sources/` | the scripts that refresh `lib/copy/*.json` from the writer skill and godacademy (run by hand; never fetched) |
| `test/` | `node --test devops/standards/test/*.test.mjs` |

The shared workflows are in `.github/workflows/`: `ci.yml` (called by each
repo's thin ci.yml), `release-gate.yml` and `verify-deploy.yml` (called by each
deploy workflow), `drift.yml` (weekly, here), and `standards-test.yml` (this
directory's tests). `.github/actions/family` points a runner at this directory.

## In a repo

```sh
sh scripts/family.sh standards check          # conformance; --against origin/main as CI does
sh scripts/family.sh lint                     # = pnpm lint
sh scripts/family.sh gate                     # the full list on this checkout
sh scripts/family.sh gate 41                  # PR 41's head, clean worktree, then the `gate` status main requires
sh scripts/family.sh gate 41 --hotfix         # a production fix: its heavy steps go ahead of the runs waiting
sh scripts/family.sh release --dry            # what would go out
sh scripts/family.sh release --yes --watch    # release, then wait for the deploy and its verify
sh scripts/family.sh standards queue 41 42 43 # several PRs: one gate, one merge (below)
```

## Many PRs: one queue, one gate

Never merge a pile of PRs one by one with `gh pr update-branch` between them:
each update re-runs the full CI on every PR still open, so N PRs cost about
N²/2 runs. On 16.11.2026 about a hundred went in that way and the org hit its
Actions spending cap.

```sh
sh scripts/family.sh standards queue 41 42 43             # queue, gate here, merge, close the originals
sh scripts/family.sh standards queue --dry 41 42 43       # which merge cleanly; push nothing
sh scripts/family.sh standards queue --no-merge 41 42 43  # stop when the gate is green
sh scripts/family.sh standards queue --ci 41 42 43        # a repo still gated on Actions: wait for its checks
sh scripts/family.sh standards queue --repo inite-ai/strateg 7 8   # from anywhere
```

`family/queue.sh` clones the repo on its own (your checkout is not touched),
branches `queue/<date>-<prs>` off the default branch, merges each PR onto it
in the order given, opens one PR, gates it once on this machine
(`family/pr-gate.sh`; with `--ci`, waits for the checks main requires), and
merges it. GitHub marks a PR merged when its
head lands that way; one it does not is closed with a link to the queue. A PR
that conflicts with the ones before it, is not open, or targets another
branch is left out and named in the queue PR and at the end of the run (exit
3). Queue those again after the queue lands. When main requires an up-to-date
head and moved while the gate ran, the queue takes main in and gates once more
(up to three times). A red gate merges nothing and closes nothing.

## The gate runs on your machine

Owner, 17.11.2026 (the org hit its Actions spending cap; the standing rule
since 30.09: what can run locally lives in hooks and scripts): the family
gates like initeai-landing has since 21.10. Actions keeps the deploys and the
release gate; the timers run beside the app (below).

- **Every commit**: the pre-commit hook (`GATE_SCOPE=commit sh scripts/family.sh gate HEAD`)
  runs lint on the staged files (`lint --staged`), the typecheck, the tests the
  staged files reach (`vitest related`, jest `--findRelatedTests`, the staged
  pytest files, or the repo's `commands["test-related"]`) and the standards.
- **Before a merge**: `sh scripts/family.sh gate <PR>` (`family/pr-gate.sh`)
  checks the PR's exact head out in a worktree under `~/.cache/inite/gate-work`,
  installs from the lockfile, starts what `.inite/standards.json` `"gate"`
  names, runs the full gate (lint, typecheck, test, build, standards against
  the base), the repo's e2e, gitleaks over the PR's commits and the
  dependency audit, and only then sets the `gate` commit status. A PR behind
  its base exits 10 (update it, gate again); `--no-status` runs it and tells
  GitHub nothing; `--ref main` runs the same steps on a branch's head (the
  secret scan reads its tracked tree) and never sets a status. Never set
  `gate` by hand.
- **A missing tool fails the gate**: gitleaks, and each tree's audit tool
  (pip-audit for requirements.txt, pnpm, npm for package-lock.json and
  yarn.lock), with the install command in the message.
- **Every dependency tree is audited**: each tracked lockfile and
  requirements.txt outside node_modules (strateg's `marketing/` beside its
  Python root), or the directories `.inite/standards.json` `"gate": {"audit":
  [".", "marketing"]}` lists. A requirements.txt is resolved by the repo's
  Python and its pins audited. `.inite/audit-allow.json` holds for both: pip-audit
  passes over an advisory an entry still allows (`--ignore-vuln <advisory>`),
  and an expired entry fails the audit.
- **Two heavy runs at most, and only for the heavy steps**: every step runs
  in a lane of the machine (`family/lock.sh`), shared by every family repo
  and session. The heavy lane holds at most `INITE_GATE_HEAVY_SLOTS` (2)
  runs at once: slot 1 is `~/.cache/inite/gate.lock`, the directory older
  copies of lock.sh take, so an old run counts as a slot and old and new
  together never pass two; slots 2.. are `~/.cache/inite/gate.lock.heavy/<n>`.
  A second heavy run starts only while the machine has
  `INITE_GATE_HEAVY_MIN_FREE_GB` (40) of memory free (macOS free, inactive
  and speculative pages; Linux MemAvailable); under that it waits as if its
  slot were taken and says so. The heavy lane is the build, the layout probe
  and e2e always; the full test suite, prepare and each `also` step unless
  the repo says light. The light lane is the rest (install, Postgres and the
  services, lint, typecheck, the commit's related tests, standards, the
  secret scan, the audit), beside the heavy steps, at most
  `INITE_GATE_LIGHT_SLOTS` (2) at once. A gate holds a heavy slot only while
  a heavy step runs, and never a heavy and a light slot together. Waiters
  take a ticket and go in order of arrival: the oldest ticket takes the next
  free slot; `--hotfix` (or `INITE_GATE_HOTFIX=1`) goes ahead of the normal
  runs waiting, never ahead of the ones running, and runs every check the
  same. The wait names the holders and the place in line; a gone waiter's
  ticket is dropped and a gone holder's slot taken over. A repo moves a step
  with `"gate": {"lanes": {"test": "light", "lint": "heavy"}}` (an `also`
  step is `also.<name>`; the build, layout and e2e stay heavy).

`.inite/standards.json` `"gate"` is what the thin ci.yml used to pass the
shared workflow as `with:`:

```json
"gate": {
  "prepare": "pnpm -F \"@inite/*\" run build && pnpm exec prisma generate",
  "build": true,
  "postgres": true,
  "env": { "DATABASE_URL": "$GATE_DATABASE_URL" },
  "e2e": "sh scripts/gate-e2e.sh",
  "services": "docker-compose.test.yml"
}
```

`postgres` starts a throwaway `postgres:16` (or the image named) on a free
local port as `$GATE_DATABASE_URL`, removed after; `services` brings the
repo's own compose file up and down; `e2e` runs after the build.

To move a repo: its thin `ci.yml` runs on `workflow_dispatch` only, its
deploy's gate job grants `statuses: read` (the release gate reads `gate`),
the `"gate"` block holds its CI inputs, and main requires `gate` instead of
`ci` (the owner's call; `inite-standards protection <repo> --apply` adds
`gate`, it never removes `ci`). `gate-local` warns until 15.12.2026 on a
workflow that pull requests or work-branch pushes start (a free check the
owner keeps there is named in `"actions": { "pr": { "file.yml": "<why>" } }`)
and on a checkout whose hook git does not run.

## The rendered layout: inite-standards layout

The family responsive audit (20.11.2026) drew every family site on 29 screens
and found what no source check sees: health's chat panel 184px off the top of
an open Fold, menus pushed past the edge, 14px inputs that make iOS zoom, the
demo bar over the chat button, text cut at 200%. The probe is inite.ai's
`scripts/layout-probe.mjs` (03.11.2026), now the family's, with the audit's
checks added. Each rule is read off the laid-out page (`lib/layout/in-page.js`):

| Rule | Fails on |
|---|---|
| `heading-overflow`, `overlap`, `page-scroll`, `small-text`, `clipped-text` | inite.ai's five: a heading wider than its column or over the next one, a page wider than the window, text under 12px, text cut where no ellipsis says so |
| `menu-unreachable` | a control in the header pushed outside the window |
| `fixed-panel-offscreen` | a fixed panel (a chat, a drawer) partly off the screen |
| `input-zoom` | on touch, a text field under 16px (iOS zooms the page on focus) |
| `tap-target` | a target under 24x24 with no 24px circle clear of its neighbours (WCAG 2.5.8; a link inside a sentence is exempt) |
| `demo-bar-cover` | the demo bar drawn over a fixed control |
| `fixed-cover` | fixed layers hiding more than 30% of the window (base, demo and text200 scenes) |
| `content-under-hinge` | an h1/h2, a button or a field across the emulated fold (CDP `displayFeature`) |
| `text-200-clip` | text cut or spilling at 200% text size (CDP `Page.setFontSizes`) |
| `safe-area-missing` | `viewport-fit=cover` and no `env(safe-area-inset-*)` anywhere |
| `table-no-scroll` | a table wider than the window with no scroller around it |
| `dialog-tall` | an open dialog taller than the window, or off it |

Devices (`lib/layout/devices.mjs`): the gate's core set is 280x653,
320x568, 390x844, 844x390, 820x1180, 1114x720 with the Surface Duo's hinge and
1440x900; the full matrix adds the Galaxy Z Fold 6 and 7 (cover and open),
an imagined iPhone Duo in five poses (sizes per window and every DPR are estimates;
no such device ships), the Surface Duo single and spanned both ways, the
iPads, small phones and desktops. Scenes (`lib/layout/scenes.mjs`), each on a
fresh load: `base`, `menu` (the header's menu button opened), `chat` (the
chat button opened; ChatSheet's `[data-inite-chat-fab]` first), `demo` (a
demo route signed in as its persona, the demo bar shown) and `text200`.

A repo opts in with `.inite/layout-routes.json` (format at the top of
`lib/layout/routes.mjs`): each route `static` (drawn from the build),
`live` (needs production data) or `demo` (signed in as a persona). Then:

```sh
sh scripts/family.sh standards layout --seed      # the first record, .inite/layout-baseline.json
sh scripts/family.sh standards layout --gate      # what the PR gate runs after the build
sh scripts/family.sh standards layout --update    # a page fixed: drop what is gone, commit the shorter list
sh scripts/family.sh standards layout --live      # every route on production, the full matrix, a report
sh scripts/family.sh standards layout --family --issue   # every family site's public pages, one report issue
```

- **The gate**: `family/gate.sh` runs `layout --gate --against <ref>` after
  the build, on the repo's own `next start` (`"start"` in the routes file
  overrides it), on the core devices and scenes, static routes only (and a demo route marked
  `"gate": true`). A
  finding `.inite/layout-baseline.json` does not hold fails; the record is
  keyed `route|viewport|rule|component-key` (viewport is a device id, with
  `:scene` for the others) and only shrinks: against the base it may not gain
  a line (`layout-record`, a `check` rule, so it also runs without a browser
  too). A repo without the routes file is skipped with a notice.
- **Playwright** is an optional peer (`devops/standards/package.json`): this
  directory is fetched into every repo as plain files and installs nothing,
  so a dependency here would sit in no lockfile, and declaring it in a
  package the products install would change every product's lockfile on the
  next pin bump. The probe borrows `playwright-core`, `playwright` or
  `@playwright/test` from the repo it runs in (most have it for e2e), then
  `PLAYWRIGHT_FROM`, then inite-shared's checkout. Its own Chrome is used,
  else the installed Chrome; `INITE_LAYOUT_CHROME` names another binary.
- **Production pass**: a local command, not a workflow. The family runs its
  scans from a machine since 17.11.2026 (the security scan's workflow is
  dispatch-only for the same reason), and a browser on Actions would be
  installed on every run. `layout --family --issue` draws
  `lib/layout/family-routes.json` on the full matrix and rewrites the one open
  "Family layout scan" issue here; schedule it beside the security scan. On
  production the probe sends only GETs, blocks trackers and beacons, and
  takes two pages at a time.

## Timers beside the app, not on Actions

Owner, 17.11.2026: nothing extra on Actions. A workflow that curls the site
on a cron is billed a minute a run (every fifteen minutes is about 2 900
minutes a month). The family's timer is `cron/family-cron.sh`, a sidecar the
app's own deploy starts beside it on its host:

- the repo carries it as `scripts/family-cron.sh`, byte for byte (rule
  `family-cron`); the deploy copies it to `/opt/projects/<app>/family-cron.sh`
  and adds a service `<app>-cron` (image `curlimages/curl:8.22.0`, pinned by
  digest, `init: true`), the usage is at the top of the script;
- it calls the app over the compose network (`CRON_BASE`, e.g.
  `http://<app>:3000`) with the secret the app already holds (`CRON_SECRET`,
  as `Authorization: Bearer` or the header `CRON_AUTH` names); no new secret,
  nothing crosses to another product;
- `CRON_JOBS` is one job a line, `min hour day month weekday name METHOD path`,
  UTC; each call is logged (`docker logs <container>`), and Telegram hears
  when a job starts failing and when it answers again.

`timers-on-the-host` (a warning until 15.12.2026) names every workflow a cron
starts on GitHub's machines. A self-hosted job passes. A timer kept on
Actions on purpose (it builds, commits or releases, which the host must not)
is named in `.inite/standards.json` `"actions": { "schedule": { "file.yml":
"<why>" } }`.

## Access: every write route and every admin route meets a guard (`access-ratchet`)

24.12.2026: a product's own admin role was read as the platform's, and a demo
session was taken for a sign-in. Each product closed its own routes;
`access-ratchet` (`lib/access-rules.mjs`, `next` profile) keeps the class
closed. It reads the tracked route handlers (`app/**/route.ts`, `src/app`,
an app in a workspace) and holds two kinds:

| Route | The guard of the kit it meets |
|---|---|
| under an admin path (a segment `admin`: `/admin`, `/api/admin`), whatever its methods | `isSuperadmin(session)`, `isPlatformSuperadminClaim(claims)` (`@inite/auth/session`) or the kit session's `.isAdmin` (`@inite/auth/next`): `platform_role === "superadmin"`, nothing else |
| exports `POST`, `PUT`, `PATCH` or `DELETE` | the demo's write refusal: `demoWriteRefused`, `demoApiRefusal`, `guardDemoAction`, `requestIsDemo` (`@inite/auth/demo-guard`), `assertNotDemo`, `isDemo` (`@inite/auth/next`); an admin guard (a demo session is never an admin); or the kit's proxy in `proxy.ts` / `middleware.ts` (`auth.proxy(request, { demoWrites })`, anything but `"allow"`) where its `matcher` reaches the route and its `open` list does not name it |

The kit's own sign-in route (`export const { GET, POST } = auth.route` under
`/api/auth`) is the kit's. A repo's own wrapper counts when
`.inite/standards.json` names it and the file it names calls the kit's guard:
`"access": { "guards": { "requireAdmin": "lib/admin.ts" } }`. A wrapper that
reads a role of its own is not a guard, named or not.

Every other route is listed in `.inite/access-allow.json` with the reason it
needs none (a machine's signature, a letter's token, a page's beacon):

```json
[{ "route": "app/api/webhooks/billing/route.ts", "reason": "machine: billing's signature" }]
```

**The ratchet.** `sh scripts/family.sh standards access --baseline` writes
today's unguarded routes to that file, once, each with the reason
`baseline 2026-12-24, review`. From that commit the rule fails only a new
route that neither meets a guard nor is listed with its own reason; a route
added later cannot take the baseline's reason. The owner of the product then
works the list down: guard the route and strike it, or replace the reason with
the real one.

**Before the baseline** the rule warns and never fails: a repo with unguarded
routes and no `.inite/access-allow.json` gets `! access-ratchet` and the list,
and `check` passes. So a pin bump that brings this rule turns no product red;
the rule starts to hold on the day the repo commits its baseline (or lists the
rule under `"strict"`). A repo with nothing unguarded needs no file. A listed
route that meets a guard since is a note, not a failure, so a newer kit that
recognises more cannot fail a pin bump either.

`sh scripts/family.sh standards access` prints the count and the problems,
`--json` every route held with its methods and whether it is guarded. The rule
reads names in a file, not the flow: it finds the route nobody thought about,
it does not prove a guard is used right. The handlers are still tested by the
product.

## The access model: one policy, asked on the server (`access-model`)

25.12.2026: a demo pass found staff personas opening money pages by their
address on four products; the menu hid the link and nothing on the server
asked. The rules, the shared code (`@inite/auth/access`) and the adoption
steps are `docs/ACCESS-MODEL.md`; the family's state and order are
`docs/ACCESS-MODEL-ROLLOUT.md`. `access-model` (`lib/access-model.mjs`, `next`
and `node` profiles) is the check. Where `access-ratchet` above asks that a
write is not a demo's and an admin path is the operator's, this one asks who
in the company may open the section:

| Unit | Held to |
|---|---|
| every exported method of an `app/**/route.ts`, reads included | a declared guard in its own statement (or a local function it calls) |
| every export of a `'use server'` file, every inline `'use server'` | the same |
| every `page.tsx` under a back-office root (`"backoffice"`, `"access": { "pages" }`) | a declared guard in the page file; a layout's guard is not the page's |
| a menu, sidebar or shell that decides by a role literal | importing the policy |
| every export of a `'use server'` file, again | returning its refusal: no `throw` of a forbidden or demo error, no dropped `await refuseDemoWrite();` (a thrown refusal is React error 441 and the error screen in production) |

A declared guard is a name in `"access": { "guards" }` whose file is the
policy (`"access": { "policy" }`), imports it or imports the kit's permission
engine; the kit's `requirePermission` / `hasPermission` where a file imports
them; the kit's admin guard where it refuses; or a machine's door named with
`"kind": "machine"` and what it checks. A wrapper that asks only for a session
cannot be named one. What needs no guard is listed in `"access": { "public" }`
by file, `file#export` or `directory/`, each with a `reason` and the `date`
it was decided.

```sh
sh scripts/family.sh standards access-model            # what is open beyond the record
sh scripts/family.sh standards access-model --report   # counts by kind and status, and the signals; never fails
sh scripts/family.sh standards access-model --all      # every open unit and why
sh scripts/family.sh standards access-model --seed     # once: .inite/access-baseline.json
sh scripts/family.sh standards access-model --update   # strike what was closed
```

**Before the record** the rule warns and never fails, as `access-ratchet`
does: a pin bump that brings it turns no product red. `--seed` writes today's
open units once, and refuses until the repo names its policy and its matrix
test (`"access": { "matrix" }`, a test that imports the policy; where the
product has a demo it calls `personaProblems`). From that commit a new unit
without a guard fails, a struck unit's line fails until removed, and against
the base the record gains no line. Not debt, no date: a product adopts it in
its own PR.

It reads names, not the flow: it finds the handler nobody thought about, and
the matrix test (`accessMatrix`, `@inite/auth/access-matrix`) proves the
guards. `--report` also counts, without failing on them, a row read by its id
with no company beside it, tenant code that reads the session's own role, a
status chosen by an error's text, and whether a test holds the demo's
personas.

## Secrets in a change (`no-secrets`)

Three checks, each further out than the last:

| Where | What |
|---|---|
| `no-secrets` (every commit and the PR gate; `lib/secret-diff.mjs`) | the lines the staged diff adds and the lines the branch adds against the ref: the key shapes of `secrets` plus `sk-proj-`, `sk-or-v1-` and `sk_` with 32 or more hex characters; an env file the change brings in (`.env`, `.env.*`, but not `.example`, `.sample`, `.template`, `.dist`, `.defaults`) |
| `secrets` (every commit; `lib/secrets.mjs`) | the whole tracked tree: env files, credential files, the fixed-prefix key shapes |
| gitleaks (the PR gate; `family/pr-gate.sh`) | the PR's tree and each of its commits, with the repo's own `.gitleaks.toml` |

`no-secrets` needs no tool and only reads what the change adds, so it never
fails a repo for what it already held. It prints the file, the line and the
kind (`lib/client.ts:41: OpenRouter key`), never the match. A key-shaped
placeholder passes (`isPlaceholder`); a false positive is named by its path in
`.inite/standards.json` `"secrets": { "allow": ["^docs/keys\\.md$"] }`, the list
`secrets` already reads. A test that needs a key-shaped value assembles it at
run time (`test/secret-diff.test.mjs`), so no scanner finds one in the file.

## CI minutes

The shared `ci.yml` keeps every job in a concurrency group keyed by the
caller's workflow and PR, so a new push cancels the stale run even where a
repo's thin ci.yml lost its own group. A pull request that touches only prose
(`.planning/`, `docs/`, Markdown at the repo's root, `LICENSE`, issue and PR
templates) runs `inite-standards check` and skips the install and the gate.
Markdown under `content/` or `app/` is a page and gets the full gate.

Dependency updates: group them and keep the interval monthly with
`rebase-strategy: disabled`; Dependabot otherwise rebases every open update PR
each time main moves, and each rebase is a full CI run. Merge the month's
updates with the queue.

`.inite/standards.json` holds the profile (`next`, `node`, `python`), the gate
step overrides (`commands`), the deploy workflows (`deploy.workflows`) and the
debt: a rule the repo does not meet yet, with the reason. Debt only shrinks:
CI refuses a new entry, and a paid one fails until it is struck. The two
numeric records are `.inite/file-size-baseline.json` and
`.inite/lint-baseline.json`; `--update` lowers them, nothing raises them, and
`--seed` writes the first one only where none exists.
A file's size record, and its entries in `.inite/security-baseline.json`,
follow it through a pure rename (git's own detection, 90% alike): the old name
leaves the record, the new one takes the same number, and a rename that also
grows the file, or its sinks, fails like any growth.

`strict` is the other half of the ratchet: the rules a product has adopted.
A rule with a family `enforce` date warns everywhere until that day; listed
in a repo's `"strict": ["ui-no-emoji", ...]` it fails there now (owner,
22.11.2026: a rule is an error for a product as soon as the product is
migrated; the family date is the backstop). A strict id names a rule, is
never debt at the same time, and is never struck: the list only grows.

`adopted` in family.json is the same step taken by the family at once
(owner, 26.12.2026): a rule named there fails now in every repo, a new one
included, and is no repo's debt. Its `except` names the repos that have not
met it yet, each with the reason (a pull request, a decision that is open);
there the rule keeps its `enforce` date, the repo may still name it as debt
until `introduced`, and the repo's own `"strict"` still makes it an error at
once. The list only shrinks: `check` in an excepted repo that meets the rule
says to strike it. It exists because one line under `"strict"` in each of
twenty repos is twenty pull requests for one decision.

## Copy: no slop (`copy-no-slop`, `copy-slop-record`)

What a product says is held to the owner's rules on copy (23.11.2026): the
`writer` skill's catalogue for ru/en/es/pt (`lib/copy/writer.json`, from its
`lint_patterns.py`) and the owner's book rules for Russian (`lib/copy/godacademy.json`,
the stop lists of godacademy's `books/*/notes/slop-stoplist.txt`, and the
classes of its `scripts/js-slop-scan.py`, ported in `lib/copy/ru.mjs` with the
filters a site needs: "поддержка", a price, a reminder, a retry are literal).
`sources/from-writer.py` and `sources/from-godacademy.py` refresh the two JSON
files; nothing edits them by hand.

It reads locale files (JSON, and string literals of a `.ts` dictionary under
`locales/`, `messages/`, `i18n/`...), content (`.md`/`.mdx` under `content/`,
`blog/`, `app/`...), the content a product ships as data (every string of a
`.json`, and `.md`/`.mdx`, under `content/` at the root, or under the roots the
repo names instead in `.inite/standards.json` `"copy": { "content":
["content/programmes", "data/courses"] }`) and mail templates (`mail/`,
`emails/`), never docs, tests or a README, and prints each hit as
`file:line key [lang] CLASS: "snippet"`. Content a product already had when
the rule began reading it (26.11.2026) warns until `copy-no-slop`'s date only
where the product does not hold the rule under `"strict"`. Where it does, the
rule is an error now, and that content fails every commit from the pin that
reads it: break3-frontend and initehealth-landing, 27.11.2026. `copy --seed`
holds it only where the product has no record yet; a record that exists is
never raised for it, so those lines are rewritten, before or with the pin
bump.

```sh
sh scripts/family.sh standards copy                  # hits beyond the record
sh scripts/family.sh standards copy --all --json     # every hit, for a report
sh scripts/family.sh standards copy --seed           # the first record, once
sh scripts/family.sh standards copy --update         # lower the record after a rewrite
```

- `copy-no-slop` warns until its `enforce` date in family.json and lists every
  hit `.inite/copy-slop-baseline.json` (file, key, class, count) does not hold;
  under `"strict"` it fails now.
- `copy-slop-record` fails from today and is never debt: against the base the
  record does not rise, and a key the change touched gains no hit of any class.
- A line that is right as it is says why: `ui-allow: <reason>` on it or the line
  above (Markdown, a `.ts` dictionary), or, where JSON has no comments,
  `.inite/standards.json` `"copy": { "allow": { "<file>#<key>": "<reason>" } }`
  (`#<CLASS>` after the key allows one class only).

Every workflow that reaches the host (a job on a self-hosted runner, or a
deploy over ssh) is a deploy, whatever its name: `deploy-every-door` holds it
to the release rule (release + dispatch, release-gate.yml, verify-deploy.yml,
concurrency), and refuses a dispatch-only "staging" that reaches a database.
A read-only diagnostic is named in `host.ops` as `{ "file.yml": "<why>" }`;
one that starts containers, migrates or seeds is not read-only.

A workflow a pull request starts (`pull_request`, `pull_request_target`) runs
on GitHub's runners, never on the host's self-hosted one: `ci-off-the-host`,
never debt (06.11.2026, an E2E build on a pull request swapped the production
host to a stop). It warns until its `enforce` date in family.json.

## Brain in the registry

The weekly drift report also holds the family registry
(`packages/landing/src/ecosystem.ts`) to the code: a member lists `brain` in
`uses` exactly when one of its repos depends on `@inite/knowledge` (a
`package.json` it tracks, or a vendored tarball). family.json names each
repo's member (`member`). It is a drift check (`lib/registry.mjs`, column
`brain-registry`), not a rule of `check`: it reads the product repo and the
registry at once, and the copy of this directory a product's hook fetches
carries no registry.

## Pins follow main

A repo carries inite-shared as a submodule or as vendored tarballs
(`vendor/inite-<pkg>-<version>-<sha>.tgz`), and `shared-pin` fails a pin more
than 7 days behind main. Nobody moves them by hand:

- `.github/workflows/pin-bump.yml` (GitHub's runners) runs after a push to
  main that changes `packages/`, daily, and by hand. Each family repo behind
  main gets one PR on `chore/inite-shared-pin`, opened or refreshed, with
  GitHub auto-merge on: it lands when that repo's required checks pass, never
  around them. A red bump stays open and is listed in the Monday drift report.
- A repo whose `pull_request` or `push` workflows run on a self-hosted runner
  is skipped (the bump would build on the production host); move its tests
  to GitHub's runners and it is bumped like the rest.
- In a repo, by hand: `sh scripts/family.sh standards pin` lists the pins,
  `... pin --update` moves them to main's head. Tarballs are re-packed by
  `lib/vendor.mjs`, which keeps each tarball's subset and exports and builds
  against the package's own dependencies; it replaces the per-repo
  `scripts/sync-inite-shared.mjs` copies.
- A package the repo does not vendor yet: import the part it needs, then
  `... pin --update --add inbox` (with `--at <sha>` to pack it at the commit
  the other tarballs carry). A packed part that imports another workspace
  package (`@inite/inbox/ai-memory-consent` imports `@inite/knowledge`) is
  built against that package's own vendored tarball, packed first and widened
  by what the part imports; the part declares it as a peer, and a sibling the
  repo lacks is vendored with it, so the repo installs both.

### A public repo carries no tarball (`no-private-vendor`)

A tarball is the compiled package, committed; in a public repo that publishes
private code (25.12.2026: three public repos carried them). So:

- `pin --update` (and the bump) writes a tarball only into a repo GitHub
  itself answers "private" for. A public repo, one GitHub was not asked
  about, and one where family.json and GitHub disagree are all refused
  (`lib/visibility.mjs`).
- family.json names each family repo `"visibility": "public" | "private"`.
  `inite-standards visibility --family` and the Monday drift report hold
  that to GitHub's answer.
- `inite-standards visibility --org`, and the drift report, read the tree of
  every public repo of the organisation, family or not, for the same
  findings: a public repo outside the family packs with nobody's rule.
- `no-private-vendor`, in `check`: a public repo (or one whose visibility
  nobody can tell) tracks no `inite-<pkg>-*.tgz` of a private package, no
  `vendor/inite-*.SOURCE` and no copy of a private package
  (`lib/kit-packages.json` lists them). Never debt. What a change adds fails
  at once; what main already had warns until the rule's `enforce` date.
- A public repo takes the packages from the private registry instead, pinned
  by version (`"@inite/<pkg>": "npm:@inite-ai/<pkg>@<version>-g<sha>"`):
  `devops/publish/README.md`. `shared-pin` and the bump read that pin like a
  tarball's.

The workflow needs `FAMILY_PIN_TOKEN` on inite-shared: a fine-grained token
(owner inite-ai, the family repos, Contents and Pull requests: Read and
write, Metadata: Read) or a GitHub App with the same permissions. Each
family repo needs "Allow auto-merge" on (Settings, General).

## One database client per process (`single-infra-client`, `infra-client-process-wide`)

25.12.2026: billing listed its `PrismaService` in the providers of 33 NestJS
modules. Nest builds a provider once per module that lists it, so one process
opened 33 clients, each with a pool of its own, against the one Postgres the
family shares. Studio's worker built a postgres.js client in each of 13 job
files. On 27.10.2026 Atlas held 27 connections against a budget of 10: its
Next build copied the module that builds the client into every chunk group,
and the client was kept on `globalThis` only outside production.
`lib/infra-clients.mjs` holds the class closed with two rules:

- `single-infra-client` (every profile): inside one package (the nearest
  `package.json`; for Python the nearest `pyproject.toml`, `requirements.txt`
  or `setup.py`; otherwise the repo) a database client is built in one file,
  and a Nest class that builds one is in the `providers` of one module. The
  others import that module (make it `@Global()` or export the service).
- `infra-client-process-wide` (a package that depends on `next`): the file
  that builds the client keeps it on `globalThis` in every environment
  (`g.prisma ??= create()`), not behind `NODE_ENV !== 'production'`.

Built means `new PrismaClient(`, a class that `extends PrismaClient`,
`new Pool(` / `new Client(` in a file that imports `pg`, a call of
postgres.js or knex under the name it was imported by, `new DataSource(`,
`TypeOrmModule.forRoot(`, `new MongoClient(`, `mongoose.connect(`; in Python
`create_engine(`, `create_async_engine(`, `asyncpg.create_pool(` and the
psycopg pools. Tests, seeds, `migrate.*`, `scripts/`, `prisma/` beside a
`package.json`, generated and vendored code are not read: each is a process of
its own. A wrapper around a client built elsewhere (`drizzle(sql)`,
`new PrismaPg(pool)`) is not a client. Redis, queues and HTTP agents are not
held by these rules.

A second client is sometimes right: LISTEN/NOTIFY and advisory locks need a
connection that is never handed back to a pool, a migration CLI reads a data
source of its own, a second entry point in the same package is another
process. The repo names the file (or the module) with the reason, in
`.inite/standards.json`:

```json
"infraClients": { "allow": { "src/store/pg-notify.ts": "LISTEN needs a connection of its own" } }
```

A named file that builds no client fails until it is struck. The rules read
names in a file, not the flow: a factory called twice with two URLs is one
file and passes, and so does a pool sized past what the server allows. They
find the client nobody counted; the budget (pool size times processes against
`max_connections`) is still the product's to keep. Both rules only warn until
31.01.2027 (`enforce`), and a repo may record either as debt until the same
day (`introduced`).

## Images in ghcr.io/inite-ai (`private-image-registry`)

Owner's decision, 25.12.2026: the family's images live in the GitHub
Container Registry, `ghcr.io/inite-ai/<name>`, pushed and read with the
workflow's own token (`devops/README.md`, "Images"). `lib/image-registry.mjs`
reads every workflow, composite action, deploy script and compose file:

- a family image on Docker Hub (`mikefluff/<name>`,
  `<DOCKERHUB_USERNAME>/<name>`, `docker.io/mikefluff/<name>`) is a problem,
  named with the reference it takes in the registry;
- a build cache written to a registry that is not `ghcr.io/inite-ai`
  (`cache-to: type=registry,ref=...`, `--cache-to`) is a problem. A cache is
  kept where the image is; the Actions cache, a local and an inline one pass;
- a third-party image stays where it lives;
- a line that is right as it stands says so on the line or the one above:
  `# image-registry: <reason>`.

Adopted by the family on 26.12.2026 (family.json `adopted`): it fails now in
every repo except the ones listed there, which have not finished the move.
For those it is a warning until 15.01.2027, then a failure unless named as
debt.

## API errors: application/problem+json

`api-errors-problem-json` (`lib/api-rules.mjs`) lists every route handler
(`app/api/**/route.{ts,js}` in a `next` repo) that answers a 4xx or 5xx with
`NextResponse.json(` or `Response.json(`. The family's error shape is RFC 9457
Problem Details from `@inite/api-kit`'s `problem(status, code, detail?)`:
`application/problem+json`, `type` `https://inite.ai/api/problems/<code>`, and
`error` kept as a string for the front ends that read it; `readProblem(res)`
reads it and the older shapes on the client.

Detection is a regex, on purpose: a call's arguments (to the closing
parenthesis) holding a literal `status: 4xx|5xx`. A status in a variable, a
`new Response(JSON.stringify(...))` or a wrapper defined elsewhere is not seen.
An error whose shape another standard fixes (OAuth's `{ error }`, a provider's
webhook) says so on its line or the one above: `// problem-json: <reason>`.
The rule only warns until 31.01.2027 (`enforce`), and a repo may record it as
debt until the same day (`introduced`).

## The public mirror: inite-ai/family-ci

GitHub refuses a public repo's call to a private repo's reusable workflow, and
auth, billing and brain are public. They call `inite-ai/family-ci` instead: a
public, generated copy of the reusable workflows, the `family`,
`deploy-compose` and `ghcr-pull` actions and this directory (decided by the owner on 29.10.2026). inite-shared stays
the source of truth; private repos keep calling inite-shared. After a change
here merges, run `sh devops/standards/sync-family-ci.sh` from a clean main
(`--dry` first). The checker accepts either path. Nothing secret lives in
what is mirrored.

## Analytics and the cookie banner: @inite/landing/consent

`analytics-shared-consent` (`lib/analytics-rules.mjs`, owner's decision
15.11.2026) lists every hand-rolled tag loader in a `next` or `node` repo's
sources (gtag/js, GTM, Yandex Metrica, the Meta pixel), and a repo that reads
an analytics id (`NEXT_PUBLIC_GA_MEASUREMENT_ID`, `NEXT_PUBLIC_YM_ID`, ...)
without importing `@inite/landing/consent`. The module holds inite.ai's rules:
the regions asked first, Consent Mode v2 defaults, Metrica and the pixel gated
on an answer, the CSP hosts. A site names only its ids. A copy of the family
bootstrap served as a file passes; a loader that must stay says why on its line
or the one above: `analytics-loader: <reason>`. Warns until 31.12.2026, and a
repo may record it as debt until the same day.

## Runtime, not build: @inite/runtime-config

Owner's decision (16.11.2026): configuration and secrets that can change are
changed at runtime, without a build or a release. Two rules
(`lib/runtime-config-rules.mjs`) hold it; both warn until 31.01.2027
(`enforce`), and a repo may record either as debt until the same day.

| Rule | Fails on |
|---|---|
| `config-runtime-not-build` (`next`, `node`) | a `process.env.NEXT_PUBLIC_*` read, a Dockerfile `ARG`, or a workflow build-arg, except the toolchain's own (`NODE_VERSION`, `GIT_SHA`, `TARGETPLATFORM`, ...) and family.json `runtimeConfig.buildTime` |
| `config-secrets-runtime` (`next`, `node`, `python`) | a secret-shaped env name (`isSecretName`) read from the env that is not a bootstrap name and is not declared to `@inite/runtime-config` (an upper-case literal in a file that imports it; in Python, a module that imports `runtime_config`) |

The exceptions live in one place, family.json `runtimeConfig`, each with its
reason:

- `buildTime`: the site's own origin (`NEXT_PUBLIC_APP_URL`,
  `NEXT_PUBLIC_SITE_URL`). Nothing else. `env-public-build-args` now asks only
  these names to be build args; every other `NEXT_PUBLIC_*` is a public
  runtime setting, read on the server and handed to the page.
- `bootstrap` and `bootstrapPatterns`, plus the store's own `BOOTSTRAP`
  pattern (`DATABASE_URL`, `SECRETS_KEY`, anything with SIGNING, WEBHOOK,
  SESSION, JWT, AUTH, OAUTH, CRON, UNSUBSCRIBE, CONFIRM, IP_HASH; a test holds
  it equal to `packages/runtime-config/src/registry.ts`): the store's key and
  database, sign-in, signing and webhook secrets, the family's billing
  credential, data-at-rest encryption keys, database passwords.

A read that must stay where it is says why on its line or the one above:
`runtime-config: <reason of 8+ characters>` (a Storybook build with no server
to ask, a test fixture). A new exception for the whole family is a line in
family.json with its reason, reviewed here.

How a product adopts the store, and the one-time import that keeps a deploy
from changing anything: `packages/runtime-config/README.md`.
