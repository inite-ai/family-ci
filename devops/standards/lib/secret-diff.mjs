// No secret in what a change adds (24.12.2026): `no-secrets` reads the lines
// the staged diff adds (the pre-commit hook) and the lines the branch adds
// against the ref (the PR gate), and the env files either one brings in.
//
// `secrets` (lib/secrets.mjs) reads the whole tracked tree with a narrower
// list, and the PR gate runs gitleaks over the tree and the PR's commits
// (family/pr-gate.sh; a repo's .gitleaks.toml comes along). This one needs
// no tool and runs on every commit, before the secret is in history.
//
// It reports the file, the line and the kind. Never the match.
import { execFileSync } from 'node:child_process';

import { isPlaceholder, PATTERNS } from './secrets.mjs';

export const DIFF_PATTERNS = [
  ...PATTERNS,
  // A word of its own: "task_<hex>" is not a key.
  ['OpenAI project key', '(?<![A-Za-z0-9])sk-proj-[A-Za-z0-9_-]{32,}'],
  ['OpenRouter key', '(?<![A-Za-z0-9])sk-or-v1-[A-Za-z0-9]{32,}'],
  ['secret key (sk_ and hex)', '(?<![A-Za-z0-9])sk_[a-f0-9]{32,}'],
].map(([kind, re]) => [kind, new RegExp(re)]);

const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$/;
const ENV_OK = /\.(?:example|sample|template|dist|defaults)$/;
const SKIPPED = /(?:\.lock|lock\.json|lock\.yaml)$|(?:^|\/)vendor\//;

const allowed = (file, allow) => allow.some((a) => new RegExp(a).test(file));

/** The env files among the paths a change adds or renames in. */
export function envFilesAdded(files, allow = []) {
  return files.filter((f) => ENV_FILE.test(f) && !ENV_OK.test(f) && !allowed(f, allow)).map((f) => `${f}: env file`);
}

/** "file:line: kind" for each added line of a unified diff that looks like a secret. Pure. */
export function diffProblems(diff, allow = []) {
  const out = [];
  let file = null;
  let line = 0;
  for (const row of String(diff ?? '').split('\n')) {
    if (row.startsWith('+++ ')) {
      const name = row.slice(4).replace(/\t.*$/, '');
      file = name === '/dev/null' ? null : name.replace(/^"?b\//, '').replace(/"$/, '');
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (file === null || row.startsWith('-') || row.startsWith('\\') || row.startsWith('diff --git')) continue;
    if (row.startsWith('+') && !SKIPPED.test(file) && !allowed(file, allow)) {
      for (const [kind, re] of DIFF_PATTERNS) {
        const m = re.exec(row);
        if (m && !isPlaceholder(m[0])) {
          out.push(`${file}:${line}: ${kind}`);
          break;
        }
      }
    }
    line += 1;
  }
  return out;
}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

/** The staged change and, against a ref, the branch's change: [name-only args, diff args] each. */
function changes(against) {
  const base = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
  const out = [[...base, '--cached']];
  if (against && against !== 'HEAD') out.push([...base, `${against}...HEAD`]);
  return out;
}

/** Problems of the repo's staged change and of its change against the ref. */
export function secretDiffProblems(repo, against = null) {
  if (!repo.root) return [];
  const allow = repo.config?.secrets?.allow ?? [];
  const found = new Set();
  for (const args of changes(against)) {
    const names = git(repo.root, [...args, '--name-only', '--diff-filter=AR', '-z']).split('\0').filter(Boolean);
    for (const p of envFilesAdded(names, allow)) found.add(p);
    for (const p of diffProblems(git(repo.root, [...args, '-U0', '--diff-filter=ACMR']), allow)) found.add(p);
  }
  if (!found.size) return [];
  return [...found, 'rotate each one and take it out of the change (out of the branch, if it was committed); a false positive is named by its path in .inite/standards.json secrets.allow'];
}

export const SECRET_DIFF_RULES = [
  {
    id: 'no-secrets',
    profiles: ['next', 'node', 'python'],
    debtable: false,
    what: 'no key-shaped string and no env file in what the change adds (the staged diff, the branch against the ref)',
    run: (repo, ctx) => secretDiffProblems(repo, ctx?.against),
  },
];
