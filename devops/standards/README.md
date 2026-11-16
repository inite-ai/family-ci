# devops/standards: the family contract, checked

The design is `.planning/family-standards-2026-10.md`. This directory is its
implementation, and it is not a workspace package on purpose: a new
`packages/*` entry would change the lockfile of every pnpm repo that has
`inite-shared/packages/*` in its workspace.

| Path | What |
|---|---|
| `bin/inite-standards.mjs` | the CLI: `check`, `lint`, `sizes`, `protection`, `ci-verdict`, `drift`, `rules` |
| `lib/` | the rules (`checks.mjs`), the ratchets, the pin, secrets, workflow reading, GitHub reads, what a deploy may remove on the shared host (`host-safety.mjs`), every door to the host gated (`doors.mjs`), the env contract (`env-rules.mjs`, with `lib/shared-env.json`: the names the shared packages read), what a site shows search engines and assistants (`seo-rules.mjs`), how an API answers an error (`api-rules.mjs`), analytics and the cookie banner from `@inite/landing/consent` (`analytics-rules.mjs`) |
| `family/family.sh` | the wrapper every repo carries as `scripts/family.sh`, byte for byte |
| `family/gate.sh` | the one list of checks: pre-commit (`GATE_SCOPE=commit`) and CI (full) |
| `family/release.sh` | CalVer GitHub release of main's head, the only thing that deploys |
| `family.json` | the family: repos, profiles, the Next and Node versions, script names |
| `templates/` | the thin `ci.yml`, the head of a deploy workflow, the hook, the config |
| `MANIFEST` | the files `family.sh` fetches; add a new file here |
| `test/` | `node --test devops/standards/test/*.test.mjs` |

The shared workflows are in `.github/workflows/`: `ci.yml` (called by each
repo's thin ci.yml), `release-gate.yml` and `verify-deploy.yml` (called by each
deploy workflow), `drift.yml` (weekly, here), and `standards-test.yml` (this
directory's tests). `.github/actions/family` points a runner at this directory.

## In a repo

```sh
sh scripts/family.sh standards check          # conformance; --against origin/main as CI does
sh scripts/family.sh lint                     # = pnpm lint
sh scripts/family.sh gate                     # what CI runs
sh scripts/family.sh release --dry            # what would go out
sh scripts/family.sh release --yes --watch    # release, then wait for the deploy and its verify
```

`.inite/standards.json` holds the profile (`next`, `node`, `python`), the gate
step overrides (`commands`), the deploy workflows (`deploy.workflows`) and the
debt: a rule the repo does not meet yet, with the reason. Debt only shrinks:
CI refuses a new entry, and a paid one fails until it is struck. The two
numeric records are `.inite/file-size-baseline.json` and
`.inite/lint-baseline.json`; `--update` lowers them, nothing raises them, and
`--seed` writes the first one only where none exists.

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

The workflow needs `FAMILY_PIN_TOKEN` on inite-shared: a fine-grained token
(owner inite-ai, the family repos, Contents and Pull requests: Read and
write, Metadata: Read) or a GitHub App with the same permissions. Each
family repo needs "Allow auto-merge" on (Settings, General).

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
public, generated copy of the three reusable workflows, the `family` action
and this directory (decided by the owner on 29.10.2026). inite-shared stays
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
