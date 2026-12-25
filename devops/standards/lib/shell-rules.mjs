// One back office, one mark, as rules (owner, 24.11.2026; docs/BACKOFFICE-SHELL.md):
//
//   backoffice-shell             a signed-in root layout renders BackofficeShell
//                                (@inite/landing/backoffice);
//   backoffice-no-local-sidebar  no sidebar, drawer or bottom bar of a
//                                product's own in those layouts;
//   brand-mark-only              the mark is BrandMark: no copy of the drawn
//                                letters, no local FamilyMark/Wordmark/Logo, no
//                                "INITE Food" in text or logo file in a header,
//                                a drawer, a sign-in or an onboarding page;
//   backoffice-no-overrides      nothing in a product names [data-inite-bo].
//
// A product names its signed-in root layouts in .inite/standards.json
// "backoffice": ["src/app/(app)/[companySlug]/layout.tsx"]; a layout that looks
// signed in and is neither named, above a named one nor under one is a problem.
//
// They warn until family.json "enforce" names their day; a product adopts them
// in its migration PR ("strict", which only grows). There is no other way out:
// none is in "introduced", `debtable` is false, and no comment is read here.
import path from 'node:path';

import { uiFiles } from './ui-rules.mjs';

const LAYOUT_FILE = /(?:^|\/)layout\.[cm]?[jt]sx?$/;
const SIGNED_IN = /\/(?:\((?:backoffice|app|dashboard|admin)\)|admin|dashboard|\[(?:companySlug|companyId|orgSlug|clinicSlug)\])\//;
/** The storefront a company's customers see, the landing, and a person's own cabinet (profile, account) are not back offices. */
const NOT_BACKOFFICE = /\/(?:app\/\[slug\]|site\/\[lang\]|\(booking\)|\(public[^)]*\)|\(landing\)|login|register|callback|inite-shared|profile|account|cabinet)\//;

/**
 * inite.ai's operator console is not a product's back office: the owner's own
 * tool over every product's data (app/(app)/admin, app/[lang]/admin, its nav in
 * components/admin), which no customer signs in to, so it is out of these rules'
 * scope (coordinator on the owner's word, 26.11.2026). app/(app)/layout.tsx is
 * the root of inite.ai's unlocalized surfaces (sign-in, the cabinet, the
 * storefronts, the console) and renders only <Document>. Known by the repo's
 * package name, so no product's admin goes out with it.
 */
const OPERATOR_CONSOLE = { pkg: 'initeai-website', layouts: /^app\/(?:\(app\)\/(?:admin\/|layout\.[jt]sx?$)|\[lang\]\/admin\/)/ };
const operatorConsole = (pkg, f) => pkg?.name === OPERATOR_CONSOLE.pkg && OPERATOR_CONSOLE.layouts.test(f);

/** Layouts that look like a back office's; `pkg` is the repo's package.json. */
export function signedInLayouts(files, pkg = null) {
  return files.filter((f) => LAYOUT_FILE.test(f) && !/(?:^|\/)(?:inite-shared|vendor|node_modules)\//.test(f) && SIGNED_IN.test(`/${f}`) && !NOT_BACKOFFICE.test(`/${f}`) && !operatorConsole(pkg, f));
}

const declared = (repo) => (Array.isArray(repo.config.backoffice) ? repo.config.backoffice : []);
const within = (dir, f) => `${path.posix.dirname(f)}/`.startsWith(`${dir}/`);

const EXT = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];

/** The repo's own files a file reaches by import, itself first. */
export function reaches(repo, from, limit = 400) {
  const known = new Set(repo.files);
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length && seen.size < limit) {
    const f = queue.shift();
    const text = repo.read(f) ?? '';
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)['"]((?:\.{1,2}|[@~])\/[^'"]+)['"]/g)) {
      const spec = m[1];
      const app = f.split('/src/').length > 1 ? `${f.split('/src/')[0]}/src` : f.startsWith('src/') ? 'src' : '';
      const bases = spec.startsWith('.') ? [path.posix.join(path.posix.dirname(f), spec)] : [path.posix.join(app, spec.slice(2)), spec.slice(2)];
      const hit = bases.flatMap((b) => EXT.map((e) => b + e)).find((c) => known.has(c));
      if (hit && !seen.has(hit)) {
        seen.add(hit);
        queue.push(hit);
      }
    }
  }
  return [...seen];
}

const LOCAL_NAV = /(?:function|const|class)\s+\w*(?:Sidebar|SideBar|SideNav|NavDrawer|MobileMenu|MobileNav|BottomNav|BottomBar)\w*\b/;
const CHROME = /(?:^|\/)[^/]*(?:header|navbar|navigation|sidebar|drawer|topbar|adminlayout|authframe|authshell|login|sign-?in|onboarding)[^/]*(?:\/[^/]+)?\.[cm]?[jt]sx?$/i;
const LETTERS = /M316\.046 106\.669|M54\.9929 111\.981|M173\.848 58\.959|M31\.86121,10\.75348/;
// A component (capitalised) named for a mark; a `*Logo` one only when its own
// first lines draw or name INITE. A client's `companyLogo` value is not a mark.
const LOCAL_MARK = /(?:function|const)\s+(?:FamilyMark|Wordmark|BrandMark|EducationLogo)\b|(?:function|const)\s+[A-Z]\w*Logo\b(?=[^\n]*\n?[\s\S]{0,400}?(?:\binite\b|\/logo[\w-]*\.(?:svg|png)))/;
// The name alone where a mark stands; a heading's text is the page's title, not its mark.
const NAME_AS_TEXT = /<(?!h[1-6]\b)[a-zA-Z][\w.]*(?:\s[^<>]*)?>\s*(?:INITE[\s.]+[A-Za-z]{3,}|inite\.[a-z]{2,})\s*</;
const LOGO_FILE = /\bsrc=\{?\s*['"`][^'"`]*logo[^'"`]*\.(?:svg|png|webp|jpe?g)/i;

/**
 * inite-shared draws the mark and the shell; its own sources are what the
 * rules point products to, not copies of them. Known by the drawing's file.
 */
const KIT = /^(?:packages\/landing\/(?:src\/marks|src\/components\/(?:BrandMark|FamilyMark|Wordmark|AuthFrame|FamilyFooter|FamilyHeader)|src\/backoffice|backoffice\.css)|packages\/og\/src\/logo|devops\/standards\/lib\/shell-rules)/;
const ownSource = (repo, f) => repo.files.includes('packages/landing/src/marks/word.ts') && KIT.test(f);

const lineOf = (text, re) => {
  const at = text.search(re);
  return at < 0 ? 0 : text.slice(0, at).split('\n').length;
};

export const SHELL_RULES = [
  {
    id: 'backoffice-shell',
    profiles: ['next', 'node'],
    debtable: false,
    what: 'every signed-in root layout renders the family back office (BackofficeShell, @inite/landing/backoffice)',
    run(repo) {
      const named = declared(repo);
      const out = [];
      for (const f of named) {
        if (!repo.tracked(f)) out.push(`.inite/standards.json "backoffice" names ${f}, which is not in the repo`);
        else if (!reaches(repo, f).some((g) => /<BackofficeShell\b/.test(repo.read(g) ?? ''))) out.push(`${f}: does not render BackofficeShell`);
      }
      for (const f of signedInLayouts(repo.files, repo.pkg)) {
        const dir = path.posix.dirname(f);
        if (!named.some((n) => n === f || within(path.posix.dirname(n), f) || within(dir, n))) out.push(`${f}: looks signed in and is not under a layout named in .inite/standards.json "backoffice"`);
      }
      return out;
    },
  },
  {
    id: 'backoffice-no-local-sidebar',
    profiles: ['next', 'node'],
    debtable: false,
    what: "no sidebar, drawer or bottom bar of the product's own in a back office",
    run(repo) {
      const roots = [...new Set([...declared(repo).filter((f) => repo.tracked(f)), ...signedInLayouts(repo.files, repo.pkg)])];
      const out = new Set();
      for (const root of roots)
        for (const f of reaches(repo, root)) {
          const text = repo.read(f) ?? '';
          if (/(?:^|\/)(?:__tests__|inite-shared)\//.test(f) || /<BackofficeShell\b/.test(text)) continue;
          const named = LOCAL_NAV.test(text) && /\bhref=/.test(text) && /\.map\(/.test(text);
          const aside = /<aside\b[\s\S]*<nav\b/.test(text) && /\bfixed\b|\bsticky\b/.test(text);
          if (named || aside) out.add(`${f}:${lineOf(text, named ? LOCAL_NAV : /<aside\b/)}: a menu of the product's own; pass its items to BackofficeShell's nav`);
        }
      return [...out].sort();
    },
  },
  {
    id: 'brand-mark-only',
    profiles: ['next', 'node'],
    debtable: false,
    what: "the product's mark is BrandMark (@inite/landing) and nothing else",
    run(repo) {
      const out = [];
      for (const f of uiFiles(repo.files, { locales: false })) {
        if (ownSource(repo, f)) continue;
        const text = repo.read(f);
        if (!text) continue;
        if (LETTERS.test(text)) out.push(`${f}:${lineOf(text, LETTERS)}: a copy of the drawn letters; <BrandMark mark={...} />`);
        else if (LOCAL_MARK.test(text)) out.push(`${f}:${lineOf(text, LOCAL_MARK)}: a mark of its own; <BrandMark mark={...} />`);
        else if (CHROME.test(f)) {
          if (NAME_AS_TEXT.test(text)) out.push(`${f}:${lineOf(text, NAME_AS_TEXT)}: the name set as text where the mark stands; <BrandMark mark={...} />`);
          else if (LOGO_FILE.test(text)) out.push(`${f}:${lineOf(text, LOGO_FILE)}: a logo file where the mark stands; <BrandMark mark={...} />`);
        }
      }
      return out;
    },
  },
  {
    id: 'backoffice-no-overrides',
    profiles: ['next', 'node', 'python'],
    debtable: false,
    what: 'nothing in a product restyles the back office ([data-inite-bo...])',
    run(repo) {
      const out = [];
      for (const f of repo.files) {
        if (ownSource(repo, f) || !/\.(?:css|scss|less|[cm]?[jt]sx?|html|j2)$/.test(f) || /(?:^|\/)(?:inite-shared|vendor|node_modules|dist|__tests__|tests?|e2e)\//.test(f) || /\.(?:test|spec)\./.test(f)) continue;
        const text = repo.read(f);
        if (!text || !text.includes('data-inite-bo')) continue;
        // A style rule, a style tag's selector or Tailwind's arbitrary variant; a query in a script is not one.
        const re = /\.(?:css|scss|less)$/.test(f) ? /data-inite-bo/ : /\[&[^\]]*data-inite-bo|\[data-inite-bo[^\]]*\][^'"`\n{]*\{|\.style[\s\S]{0,40}data-inite-bo/;
        if (re.test(text)) out.push(`${f}:${lineOf(text, re)}: restyles the back office; its look is the family's`);
      }
      return out;
    },
  },
];
