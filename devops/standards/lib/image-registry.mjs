// The family's images live in one registry: ghcr.io/inite-ai/<name>.
//
// Owner's decision, 25.12.2026: image delivery moves to the GitHub Container
// Registry. A package there is private unless its owner publishes it; the
// build job pushes with the workflow's own token (`packages: write`), the
// deploy job reads with it (`packages: read`, .github/actions/ghcr-pull),
// and no registry token lives on the host or in a repo's secrets.
// A build cache (mode=max) holds every layer of every build stage, so it is
// kept where the image is, with the image's visibility.
//
// private-image-registry fails a workflow, composite action, deploy script
// or compose file that
//   - names a family image on Docker Hub: mikefluff/<name>,
//     <DOCKERHUB_USERNAME>/<name>, docker.io/mikefluff/<name>;
//   - writes a build cache to a registry that is not ghcr.io/inite-ai
//     (`cache-to: type=registry,ref=...`, `--cache-to`). The Actions cache
//     (type=gha), a local one and an inline one are not a registry.
// A third-party image (postgres:16, traefik:v3) stays where it lives.
//
// A line that is right as it stands says so on the line or the one above:
//   # image-registry: <reason of 8+ characters>
import { deployFiles, variables } from './host-safety.mjs';

export const ID = 'private-image-registry';
export const PRIVATE_REGISTRY = 'ghcr.io/inite-ai';

const SKIP = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|coverage|__tests__|__mocks__|tests?|e2e|fixtures)\//;
const MARK = /(?:#|\/\/)\s*image-registry:\s*\S.{7,}/;

/** Every compose file of the repo: a developer's local one names the image the same way. */
export function composeFiles(files) {
  return files.filter((f) => !SKIP.test(f) && /(?:^|\/)[^/]*compose[^/]*\.ya?ml$/.test(f));
}

const NAME = String.raw`(?:\$\{\{[^}]*\}\}|\$\{[^}]*\}|\$\w+|[\w.-])+`;
const HUB_USER = String.raw`\$\{\{\s*(?:secrets|vars|env)\.DOCKER(?:HUB)?_USER(?:NAME)?\s*\}\}|\$\{DOCKER(?:HUB)?_USER(?:NAME)?(?::?[-?][^}]*)?\}|\$DOCKER(?:HUB)?_USER(?:NAME)?\b|__DOCKER(?:HUB)?_USER(?:NAME)?__`;
// `mikefluff/x` as an image, not as a path (github.com/mikefluff/x, /Users/mikefluff/x).
const HUB_IMAGE = new RegExp(String.raw`(?<![\w./@:-])(?:(?:docker\.io|index\.docker\.io|registry-1\.docker\.io)/)?(?:mikefluff|${HUB_USER})/(${NAME})`, 'g');

/** The Docker Hub family images one line names: ['mikefluff/initerent', ...]. */
export function hubImages(line) {
  const out = [];
  for (const m of line.matchAll(HUB_IMAGE)) out.push(m[0].replace(/:[^/]*$/, ''));
  return out;
}

/** The name an image keeps when it moves: the last path segment, tag dropped. */
function movedName(ref) {
  const last = ref.slice(ref.lastIndexOf('/') + 1);
  return /^[a-z0-9][a-z0-9._-]*$/.test(last) ? last : '<name>';
}

const CACHE_TO = /(?:\bcache-to\s*:|--cache-to[=\s])\s*["']?([^"'\n]*)/;

/**
 * What is wrong with one `cache-to` value, or null. `vars`: the file's own
 * variables, so `${{ env.IMAGE }}:buildcache` is read through `IMAGE:`.
 * A reference nothing in the file resolves (an action's input, a step's
 * output) is checked where its value is set.
 */
export function cacheProblem(value, vars = {}) {
  if (!/\btype=registry\b/.test(value)) return null;
  const raw = /\bref=((?:\$\{\{[^}]*\}\}|[^,\s"'])+)/.exec(value)?.[1];
  if (!raw) return null;
  const ref = raw.replace(/\$\{\{\s*env\.(\w+)\s*\}\}|\$\{(\w+)\}|\$(\w+)/g, (all, a, b, c) => vars[a ?? b ?? c] ?? all);
  if (ref.startsWith(`${PRIVATE_REGISTRY}/`)) return null;
  if (hubImages(ref).length) return `the build cache goes to Docker Hub (${raw}): a cache is kept where the image is, write it to ${PRIVATE_REGISTRY}/<name>:buildcache`;
  if (/^(?:\$\{\{[^}]*\}\}|\$\{?\w+\}?)/.test(ref)) return null;
  return `the build cache goes to ${raw}, outside ${PRIVATE_REGISTRY}: a cache is kept where the image is, write it to ${PRIVATE_REGISTRY}/<name>:buildcache`;
}

/** Problems in one file's text: [{ line, problem }]. One problem per image per line. */
export function registryProblems(text) {
  const out = [];
  const lines = text.split('\n');
  const vars = variables(text);
  lines.forEach((line, i) => {
    if (/^\s*(?:#|\/\/)/.test(line) || MARK.test(line) || (i > 0 && MARK.test(lines[i - 1]))) return;
    const code = line.replace(/\s#\s.*$/, '');
    const cache = CACHE_TO.exec(code);
    if (cache) {
      const p = cacheProblem(cache[1], vars);
      if (p) out.push({ line: i + 1, problem: p });
      return;
    }
    // Reading a cache from Docker Hub is the same reference as writing it; one finding (the cache-to line) is enough.
    if (/\bcache-from\b/.test(code)) return;
    for (const ref of new Set(hubImages(code))) {
      out.push({ line: i + 1, problem: `${ref} is a family image on Docker Hub: push and pull ${PRIVATE_REGISTRY}/${movedName(ref)} (the job's own token reads it, .github/actions/ghcr-pull)` });
    }
  });
  return out;
}

const SHOWN = 12;

export const IMAGE_REGISTRY_RULES = [
  {
    id: ID,
    profiles: ['next', 'node', 'python'],
    what: `family images and their build cache live in ${PRIVATE_REGISTRY}, not on Docker Hub`,
    run(repo) {
      const out = [];
      const files = [...new Set([...deployFiles(repo.files), ...composeFiles(repo.files)])].filter((f) => !SKIP.test(f));
      for (const f of files) for (const p of registryProblems(repo.read(f) ?? '')) out.push(`${f}:${p.line}: ${p.problem}`);
      return out.length > SHOWN ? [...out.slice(0, SHOWN), `... and ${out.length - SHOWN} more`] : out;
    },
  },
];
