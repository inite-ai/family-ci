/**
 * The family layout probe's measurements, run inside the rendered page:
 * `inite-standards layout` injects this file and calls
 * `window.__layoutProbe(opts)` once per device and scene. Plain browser JS,
 * no imports.
 *
 * Seeded from inite.ai's scripts/layout/in-page.js (03.11.2026: five rules,
 * read off the laid-out page, never off the source) and the family
 * responsive audit (20.11.2026). The rules:
 *
 * - heading-overflow, overlap, page-scroll, small-text, clipped-text: inite.ai's;
 * - menu-unreachable: a control in the header pushed outside the window;
 * - fixed-panel-offscreen: a fixed panel partly off the screen (health's chat
 *   ran 184px off the top of an open Fold);
 * - input-zoom: on touch, a text field under 16px (iOS zooms on focus);
 * - tap-target: under 24x24 with no 24px circle clear of its neighbours
 *   (WCAG 2.5.8; a link inside a sentence is exempt);
 * - demo-bar-cover: the demo bar drawn over a fixed control (the chat button);
 * - fixed-cover: fixed layers hiding more than 30% of the window;
 * - content-under-hinge: an h1/h2, a button or a field across the fold;
 * - text-200-clip: text cut or spilling at 200% text size (opts.text200);
 * - safe-area-missing: viewport-fit=cover and no env(safe-area-inset-*);
 * - table-no-scroll: a table wider than the window with no scroller;
 * - dialog-tall: an open dialog taller than the window or off it;
 * - text-under-fab: words of the page drawn under the shared chat button
 *   that no scroll can move clear of it (the page's last words, a page no
 *   taller than the window); a page pads its end with
 *   --inite-chat-fab-clearance, which ChatSheet sets. A hero on a long page
 *   scrolls clear and passes (sport's gate, 23.11.2026);
 * - component-unstyled: the shared chat's button or teaser drawn without
 *   its look: no fill, a teaser with no padding, a button under 44x44
 *   (22.11.2026: inite.food's teaser shipped flush to its border, and every
 *   geometry rule passed, because the probe measured where things sat, not
 *   whether they had their styles).
 *
 * Each finding carries a `key`: the element's tag and classes, which name the
 * component that drew it and stay put when the copy changes. The baseline
 * (.inite/layout-baseline.json) is keyed by it.
 */
// Runs in the page (Playwright's evaluate), not in Node: these are the page's globals.
/* global window, document, getComputedStyle, NodeFilter, SVGElement, scrollX, scrollY, innerWidth, innerHeight */
'use strict'
{
  const TOL = 1
  const FLOOR = 12
  const SKIP_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'OPTION', 'TITLE'])
  const CONTROLS = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=link],[role=menuitem],summary,label[for]'
  const DIALOGS = 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]'
  const DEMO_BARS = '[data-inite-demo-bar],[data-demo-bar],#inite-demo-bar,.inite-demo-bar'
  let marks = 0
  // The layout viewport: on a phone a page wider than the screen zooms out and
  // innerWidth grows with it; the html element's box stays the device's.
  let VW = 0
  let VH = 0
  const styles = new Map()
  const clippers = new Map()
  const styleOf = (el) => {
    let cs = styles.get(el)
    if (!cs) styles.set(el, (cs = getComputedStyle(el)))
    return cs
  }

  /** Classes that name a component; state and animation classes are left out so the key holds still. */
  function classSig(el) {
    const raw = typeof el.className === 'string' ? el.className : el.getAttribute('class') || ''
    return raw.split(/\s+/).filter((c) => c && !/^(reveal|is-|in-view|visible|animate-|group\/|peer\/|__)/.test(c)).join('.')
  }

  /** tag.classes; a bare tag is named under its nearest ancestor that has classes. */
  function sig(el) {
    const own = (n) => n.tagName.toLowerCase() + (classSig(n) ? '.' + classSig(n) : '')
    let s = own(el)
    if (!classSig(el)) {
      for (let n = el.parentElement, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
        if (classSig(n)) { s = own(n) + ' ' + s; break }
      }
    }
    return s.slice(0, 200)
  }

  function path(el) {
    const parts = []
    for (let n = el, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
      const c = classSig(n).split('.').slice(0, 3).join('.')
      parts.unshift(n.tagName.toLowerCase() + (c ? '.' + c : ''))
    }
    return parts.join(' > ')
  }

  const snippet = (el) => (el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80)

  function visible(el) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const r = el.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  }

  const inWindow = (r) => r.bottom > 0 && r.top < VH && r.right > 0 && r.left < VW
  const fixedAncestor = (el) => {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) if (styleOf(n).position === 'fixed') return n
    return null
  }

  /** Where the element's text is drawn, each run cut to a descendant that clips it. */
  function textRect(el) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.data.trim() || !n.parentElement || !visible(n.parentElement)) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      let r = range.getBoundingClientRect()
      for (let a = n.parentElement; a && a !== el; a = a.parentElement) {
        if (styleOf(a).overflowX !== 'visible') {
          const c = a.getBoundingClientRect()
          r = { left: Math.max(r.left, c.left), right: Math.min(r.right, c.right), top: r.top, bottom: r.bottom }
          break
        }
      }
      if (r.right - r.left < 1) continue
      left = Math.min(left, r.left); right = Math.max(right, r.right)
      top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom)
    }
    return right > left ? { left, right, top, bottom, width: right - left } : { left: 0, right: 0, top: 0, bottom: 0, width: 0 }
  }

  function shotRect(el) {
    const r = el.getBoundingClientRect()
    const pad = 24
    const x = Math.max(0, r.left + scrollX - pad)
    const y = Math.max(0, r.top + scrollY - pad)
    return { x: Math.round(x), y: Math.round(y), width: Math.round(Math.min(r.width + pad * 2, document.documentElement.scrollWidth - x)), height: Math.round(Math.min(r.height + pad * 2, 900)) }
  }

  const isRowParent = (p) => {
    if (!p) return false
    const cs = styleOf(p)
    return cs.display.includes('grid') || (cs.display.includes('flex') && !cs.flexDirection.startsWith('column'))
  }

  function columnOf(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const p = n.parentElement
      if (isRowParent(p) && p.children.length > 1) return { col: n, row: p }
    }
    return { col: el.parentElement, row: null }
  }

  function contentBox(el) {
    const r = el.getBoundingClientRect()
    const cs = styleOf(el)
    const px = (v) => parseFloat(v) || 0
    return { left: r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft), right: r.right - px(cs.borderRightWidth) - px(cs.paddingRight), top: r.top + px(cs.borderTopWidth) + px(cs.paddingTop), bottom: r.bottom - px(cs.borderBottomWidth) - px(cs.paddingBottom) }
  }

  const intersect = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > TOL && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > TOL

  function displayFamilies(extra) {
    const root = getComputedStyle(document.body)
    const names = [...(extra || [])]
    for (const v of ['--font-display', '--font-display-cyr', '--font-heading']) {
      const first = root.getPropertyValue(v).split(',')[0].replace(/['"]/g, '').trim().toLowerCase()
      if (first) names.push(first)
    }
    return names
  }

  function headingCandidates(fams) {
    const out = new Set(document.querySelectorAll('h1, h2, h3, h4'))
    if (fams.length) {
      for (const el of document.body.querySelectorAll('*')) {
        if (out.has(el) || SKIP_TEXT.has(el.tagName)) continue
        let direct = false
        for (const n of el.childNodes) if (n.nodeType === 3 && n.data.trim()) direct = true
        if (!direct) continue
        const cs = styleOf(el)
        if (parseFloat(cs.fontSize) < 20) continue
        if (fams.some((f) => cs.fontFamily.toLowerCase().includes(f))) out.add(el)
      }
    }
    return [...out].filter((el) => visible(el) && !el.closest('[aria-hidden="true"] svg'))
  }

  function checkHeading(el, push) {
    const cs = styleOf(el)
    const inline = cs.display === 'inline' || cs.display === 'contents'
    const t = textRect(el)
    if (t.width < 1) return
    const { col, row } = columnOf(el)
    const box = col ? col.getBoundingClientRect() : null
    const own = !inline && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + TOL
    const past = box ? Math.max(t.right - box.right, box.left - t.left) : 0
    if (own || past > TOL) {
      push({ rule: 'heading-overflow', key: sig(el), el, shot: row || col || el,
        numbers: { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, textWidth: Math.round(t.width), columnWidth: box ? Math.round(box.width) : null, overflowPx: Math.round(Math.max(past, own ? el.scrollWidth - el.clientWidth : 0)), fontSize: parseFloat(cs.fontSize) } })
    }
    if (!row) return
    for (const sib of row.children) {
      if (sib === col || !visible(sib)) continue
      const scs = styleOf(sib)
      if (scs.position === 'absolute' || scs.position === 'fixed') continue
      if (intersect(box, sib.getBoundingClientRect())) continue
      const b = contentBox(sib)
      const ix = Math.min(t.right, b.right) - Math.max(t.left, b.left)
      const iy = Math.min(t.bottom, b.bottom) - Math.max(t.top, b.top)
      if (ix > TOL && iy > parseFloat(cs.fontSize) / 2) push({ rule: 'overlap', key: sig(el) + ' ~ ' + sig(sib), el, numbers: { overlapX: Math.round(ix), overlapY: Math.round(iy), fontSize: parseFloat(cs.fontSize) }, shot: row })
    }
  }

  function checkPageScroll(push) {
    const de = document.documentElement
    if (de.scrollWidth <= VW) return
    const offenders = []
    const walk = (el) => {
      for (const c of el.children) {
        const cs = styleOf(c)
        if (cs.display === 'none' || cs.position === 'fixed') continue
        const r = c.getBoundingClientRect()
        if (r.right > VW + TOL && r.width > 0) { offenders.push(c); continue }
        if (cs.overflowX === 'visible') walk(c)
      }
    }
    walk(document.body)
    if (!offenders.length) {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n && offenders.length < 5; n = w.nextNode()) {
        if (!n.data.trim() || !n.parentElement) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        if (range.getBoundingClientRect().right > VW + TOL) offenders.push(n.parentElement)
      }
    }
    const first = offenders[0]
    push({ rule: 'page-scroll', key: first ? sig(first) : 'document', el: first || null, numbers: { scrollWidth: de.scrollWidth, innerWidth: VW, offenders: offenders.length }, text: first ? snippet(first) : '', shot: first || null })
  }

  function clipperOf(el) {
    if (clippers.has(el)) return clippers.get(el)
    let res = null
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      if (n !== document.body && styleOf(n).overflowX !== 'visible') { res = n; break }
    }
    clippers.set(el, res)
    return res
  }

  function renderedSize(el) {
    const size = parseFloat(styleOf(el).fontSize)
    if (!(el instanceof SVGElement) || !el.getScreenCTM) return size
    const m = el.getScreenCTM()
    return m ? size * Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : size
  }

  function checkClip(node, el, push, vertical) {
    const clip = clipperOf(el)
    if (!clip) return
    const ccs = styleOf(clip)
    if (styleOf(el).textOverflow === 'ellipsis' || ccs.textOverflow === 'ellipsis' || ccs.webkitLineClamp !== 'none') return
    const range = document.createRange()
    range.selectNodeContents(node)
    const t = range.getBoundingClientRect()
    if (t.width < 1) return
    const c = clip.getBoundingClientRect()
    const cutX = /hidden|clip/.test(ccs.overflowX) && clip.scrollWidth > clip.clientWidth + TOL ? Math.max(t.right - c.right, c.left - t.left) : 0
    const cutY = vertical && /hidden|clip/.test(ccs.overflowY) && clip.scrollHeight > clip.clientHeight + TOL ? Math.max(t.bottom - c.bottom, c.top - t.top) : 0
    // Wholly outside is hidden on purpose (a slide off stage); partly outside is cut.
    const insideX = Math.min(t.right, c.right) - Math.max(t.left, c.left)
    const insideY = Math.min(t.bottom, c.bottom) - Math.max(t.top, c.top)
    if ((cutX > TOL || cutY > TOL) && insideX > TOL && insideY > TOL) {
      push({ rule: 'clipped-text', key: sig(clip) + ' > ' + sig(el), el, numbers: { scrollWidth: clip.scrollWidth, clientWidth: clip.clientWidth, cutPx: Math.round(Math.max(cutX, cutY)) }, shot: clip })
    }
  }

  function checkText(push, vertical) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const seen = new Set()
    const shown = new Map()
    let count = 0
    for (let node = walker.nextNode(); node && count < 30000; node = walker.nextNode()) {
      if (!node.data.trim()) continue
      const el = node.parentElement
      if (!el || SKIP_TEXT.has(el.tagName)) continue
      count++
      if (!shown.has(el)) shown.set(el, visible(el))
      if (!shown.get(el)) continue
      if (!seen.has(el)) {
        seen.add(el)
        const size = renderedSize(el)
        if (size < FLOOR - 0.05) push({ rule: 'small-text', key: sig(el), el, numbers: { fontSize: Math.round(size * 100) / 100 }, shot: el })
      }
      checkClip(node, el, push, vertical)
    }
  }

  // --- The audit's rules ---------------------------------------------------

  function checkMenu(push) {
    for (const bar of document.querySelectorAll('header, [role=banner], body > nav')) {
      const br = bar.getBoundingClientRect()
      if (br.top > 200 || !visible(bar)) continue
      for (const c of bar.querySelectorAll(CONTROLS)) {
        if (!visible(c)) continue
        const r = c.getBoundingClientRect()
        if (r.right <= VW + TOL && r.left >= -TOL) continue
        if (r.left >= VW || r.right <= 0) {
          // Wholly outside: a drawer parked off stage is fine; a header that pushed it out is not.
          if (fixedAncestor(c) !== fixedAncestor(bar) || styleOf(c).transform !== 'none') continue
        }
        let scroller = null
        for (let n = c.parentElement; n && n !== bar.parentElement; n = n.parentElement) if (/auto|scroll/.test(styleOf(n).overflowX)) { scroller = n; break }
        if (scroller) {
          const sr = scroller.getBoundingClientRect()
          if (sr.right <= VW + TOL && sr.left >= -TOL) continue
        }
        push({ rule: 'menu-unreachable', key: sig(c), el: c, shot: bar, numbers: { left: Math.round(r.left), right: Math.round(r.right), innerWidth: VW } })
      }
    }
  }

  function outermostFixed() {
    const out = []
    for (const el of document.body.querySelectorAll('*')) {
      const cs = styleOf(el)
      if (cs.position !== 'fixed' || cs.display === 'none') continue
      if (el.parentElement && fixedAncestor(el.parentElement)) continue
      if (!visible(el)) continue
      out.push(el)
    }
    return out
  }

  const transparent = (cs) => /rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) && cs.boxShadow === 'none' && cs.backdropFilter === 'none' && cs.backgroundImage === 'none'

  function checkFixedPanels(fixed, push) {
    for (const el of fixed) {
      if (el.matches(DIALOGS)) continue
      const r = el.getBoundingClientRect()
      if (r.width < 120 || r.height < 80 || !inWindow(r)) continue
      const off = { top: -r.top, bottom: r.bottom - VH, left: -r.left, right: r.right - VW }
      const worst = Math.max(off.top, off.bottom, off.left, off.right)
      if (worst > 2) push({ rule: 'fixed-panel-offscreen', key: sig(el), el, shot: el, numbers: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), offPx: Math.round(worst) } })
    }
  }

  function checkInputs(push) {
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (el.matches('input[type=hidden],input[type=checkbox],input[type=radio],input[type=range],input[type=file],input[type=color],input[type=submit],input[type=button],input[type=image],input[type=reset]') || !visible(el)) continue
      const size = parseFloat(styleOf(el).fontSize)
      if (size < 16 - 0.05) push({ rule: 'input-zoom', key: sig(el), el, shot: el, numbers: { fontSize: size } })
    }
  }

  function checkTargets(push) {
    const list = [...document.querySelectorAll(CONTROLS)].filter(visible)
    const rects = list.map((e) => e.getBoundingClientRect())
    list.forEach((e, i) => {
      const r = rects[i]
      if (r.width >= 24 && r.height >= 24) return
      const p = e.parentElement
      // WCAG 2.5.8 exception: a link inside a sentence.
      if (e.tagName === 'A' && styleOf(e).display === 'inline' && p && /^(P|LI|SPAN|TD|DD|BLOCKQUOTE|LABEL|SMALL|EM|STRONG)$/.test(p.tagName) && p.textContent.length > e.textContent.length + 20) return
      // Spacing exception: a 24px circle on its centre meets no other target.
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2
      for (let j = 0; j < rects.length; j++) {
        if (j === i || list[j].contains(e) || e.contains(list[j])) continue
        const o = rects[j]
        if (Math.hypot(Math.max(o.left - cx, 0, cx - o.right), Math.max(o.top - cy, 0, cy - o.bottom)) < 12) {
          push({ rule: 'tap-target', key: sig(e), el: e, shot: e, numbers: { width: Math.round(r.width), height: Math.round(r.height) } })
          return
        }
      }
    })
  }

  function demoBars(fixed) {
    const bars = new Set(document.querySelectorAll(DEMO_BARS))
    for (const el of fixed) {
      const r = el.getBoundingClientRect()
      if (r.bottom >= VH - 2 && r.width >= VW * 0.8 && r.height <= 120 && /\bdemo\b/i.test(el.textContent || '')) bars.add(el)
    }
    return [...bars].filter(visible)
  }

  // The shared chat's own controls: each must be drawn as itself.
  const CHAT_CONTROLS = '[data-inite-chat-fab],[data-inite-chat-teaser]'
  function checkUnstyled(push) {
    for (const el of document.querySelectorAll(CHAT_CONTROLS)) {
      if (!visible(el)) continue
      const cs = styleOf(el)
      const r = el.getBoundingClientRect()
      const teaser = el.hasAttribute('data-inite-chat-teaser')
      const why = []
      if (/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) && cs.backgroundImage === 'none') why.push('no fill')
      if (teaser && (parseFloat(cs.paddingLeft) < 4 || parseFloat(cs.paddingTop) < 2)) why.push('no padding')
      if (!teaser && (r.width < 44 - TOL || r.height < 44 - TOL)) why.push('under 44x44')
      if (why.length) push({ rule: 'component-unstyled', key: sig(el), el, shot: el, text: why.join(', '), numbers: { width: Math.round(r.width), height: Math.round(r.height), paddingLeft: parseFloat(cs.paddingLeft) } })
    }
  }

  // Text under the chat button: a text node of the page (not the chat's own,
  // not a fixed layer's) whose box meets the button's.
  function checkTextUnderFab(push) {
    const fab = document.querySelector('[data-inite-chat-fab]')
    if (!fab || !visible(fab)) return
    const f = fab.getBoundingClientRect()
    const root = fab.closest('[data-inite-chat-root]')
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const seen = new Set()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement
      if (!el || !n.textContent.trim() || seen.has(el) || (root && root.contains(el)) || SKIP_TEXT.has(el.tagName)) continue
      if (fixedAncestor(el) || !visible(el)) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue
        // Only words the person cannot scroll out from under the button: the
        // page has fewer pixels left to scroll than the line reaches below the
        // button's top. A hero on a long page scrolls clear and passes; the
        // last words of a page pass with --inite-chat-fab-clearance.
        const left = Math.max(0, (document.scrollingElement || document.documentElement).scrollHeight - (scrollY + innerHeight))
        if (r.right > f.left + TOL && r.left < f.right - TOL && r.bottom > f.top + TOL && r.top < f.bottom - TOL && left < r.bottom - f.top + TOL) {
          seen.add(el)
          push({ rule: 'text-under-fab', key: sig(el), el, shot: fab, text: snippet(el), numbers: { fabTop: Math.round(f.top), textBottom: Math.round(r.bottom) } })
          break
        }
      }
    }
  }

  function checkDemoBar(fixed, push) {
    for (const bar of demoBars(fixed)) {
      const b = bar.getBoundingClientRect()
      for (const c of document.querySelectorAll(CONTROLS)) {
        if (bar.contains(c) || !visible(c) || !fixedAncestor(c)) continue
        const r = c.getBoundingClientRect()
        if (!intersect(r, b)) continue
        const x = Math.min(Math.max(r.left + r.width / 2, 0), VW - 1), y = Math.min(Math.max(r.top + r.height / 2, 0), VH - 1)
        const top = document.elementFromPoint(x, y)
        if (top && bar.contains(top)) push({ rule: 'demo-bar-cover', key: sig(c), el: c, shot: bar, numbers: { controlBottom: Math.round(r.bottom), barTop: Math.round(b.top) } })
      }
    }
  }

  function checkCover(fixed, push) {
    const boxes = []
    for (const el of fixed) {
      const cs = styleOf(el)
      if (cs.pointerEvents === 'none' || el.matches(DIALOGS)) continue
      let r = el.getBoundingClientRect()
      if (r.width >= VW * 0.95 && r.height >= VH * 0.95) continue
      if (transparent(cs)) {
        const kids = [...el.children].filter(visible).map((k) => k.getBoundingClientRect())
        if (!kids.length) continue
        r = { left: Math.min(...kids.map((k) => k.left)), right: Math.max(...kids.map((k) => k.right)), top: Math.min(...kids.map((k) => k.top)), bottom: Math.max(...kids.map((k) => k.bottom)) }
      }
      if (inWindow(r)) boxes.push({ r, el })
    }
    if (!boxes.length) return
    let hit = 0
    const N = 40
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const x = ((i + 0.5) * VW) / N, y = ((j + 0.5) * VH) / N
      if (boxes.some(({ r }) => x >= r.left && x < r.right && y >= r.top && y < r.bottom)) hit++
    }
    const pct = Math.round((100 * hit) / (N * N))
    if (pct > 30) push({ rule: 'fixed-cover', key: 'viewport', el: null, text: boxes.map((b) => sig(b.el)).join(' + ').slice(0, 200), numbers: { pct, layers: boxes.length } })
  }

  /** The fold: from opts (CDP's displayFeature) or the browser's segments. */
  function hingeBand(opts) {
    if (opts.hinge) return { vertical: opts.hinge.orientation === 'vertical', from: opts.hinge.offset, to: opts.hinge.offset + opts.hinge.maskLength }
    const segs = window.viewport && window.viewport.segments
    if (!segs || segs.length < 2) return null
    const [a, b] = segs
    if (b.x > a.x) return { vertical: true, from: a.x + a.width, to: b.x }
    return { vertical: false, from: a.y + a.height, to: b.y }
  }

  function checkHinge(opts, push) {
    const band = hingeBand(opts)
    if (!band) return
    const crosses = (lo, hi) => lo < band.to && hi > band.from
    for (const el of document.querySelectorAll('h1, h2, button, input:not([type=hidden]), select, textarea, [role=button]')) {
      if (!visible(el)) continue
      const box = el.getBoundingClientRect()
      if (!inWindow(box)) continue
      const r = /^H[12]$/.test(el.tagName) ? textRect(el) : box
      if (r.width < 1) continue
      if (band.vertical ? crosses(r.left, r.right) : crosses(r.top, r.bottom)) push({ rule: 'content-under-hinge', key: sig(el), el, shot: el, numbers: { from: band.from, to: band.to, start: Math.round(band.vertical ? r.left : r.top), end: Math.round(band.vertical ? r.right : r.bottom) } })
    }
  }

  function checkSafeArea(push) {
    const vm = document.querySelector('meta[name=viewport]')
    if (!vm || !/viewport-fit\s*=\s*cover/i.test(vm.content)) return
    let css = '', blocked = 0
    for (const s of document.styleSheets) {
      try { for (const r of s.cssRules) css += r.cssText + '\n' } catch { blocked++ }
    }
    for (const el of document.querySelectorAll('[style]')) css += el.getAttribute('style') + '\n'
    if (!/safe-area-inset/.test(css)) push({ rule: 'safe-area-missing', key: 'document', el: null, text: vm.content, numbers: { blockedSheets: blocked } })
  }

  function checkTables(push) {
    for (const t of document.querySelectorAll('table')) {
      if (!visible(t)) continue
      const r = t.getBoundingClientRect()
      if (r.right <= VW + TOL && r.left >= -TOL) continue
      let ok = false
      for (let n = t.parentElement; n && n !== document.body; n = n.parentElement) {
        if (/auto|scroll/.test(styleOf(n).overflowX)) { const s = n.getBoundingClientRect(); ok = s.right <= VW + TOL && s.left >= -TOL; break }
      }
      if (!ok) push({ rule: 'table-no-scroll', key: sig(t), el: t, shot: t, numbers: { width: Math.round(r.width), right: Math.round(r.right), innerWidth: VW } })
    }
  }

  function checkDialogs(push) {
    for (const d of document.querySelectorAll(DIALOGS)) {
      if (!visible(d)) continue
      const r = d.getBoundingClientRect()
      if (r.height > VH + TOL || r.top < -TOL || r.bottom > VH + TOL) push({ rule: 'dialog-tall', key: sig(d), el: d, shot: d, numbers: { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), innerHeight: VH } })
    }
  }

  const COVER_SCENES = new Set(['base', 'demo', 'text200'])

  /**
   * opts: { touch, scene, text200, hinge: {orientation, offset, maskLength} | null, displayFamilies: [] }
   * Returns [{ rule, key, selector, text, numbers, count, shot }].
   */
  window.__layoutProbe = function (opts = {}) {
    styles.clear()
    clippers.clear()
    VW = document.documentElement.clientWidth || innerWidth
    VH = document.documentElement.clientHeight || innerHeight
    const found = new Map()
    const push = (v) => {
      const rule = opts.text200 && /^(clipped-text|heading-overflow|overlap)$/.test(v.rule) ? 'text-200-clip' : v.rule
      const key = rule === v.rule ? v.key : v.rule + ': ' + v.key
      const id = rule + '|' + key
      const had = found.get(id)
      if (had) { had.count++; return }
      const el = v.el
      if (el && !el.dataset.layoutProbe) el.dataset.layoutProbe = String(++marks)
      found.set(id, { rule, key, selector: el ? path(el) : 'html', text: v.text ?? (el ? snippet(el) : ''), numbers: v.numbers, count: 1, shot: v.shot ? shotRect(v.shot) : null })
    }
    for (const el of headingCandidates(displayFamilies(opts.displayFamilies))) checkHeading(el, push)
    checkPageScroll(push)
    checkText(push, !!opts.text200)
    const fixed = outermostFixed()
    checkMenu(push)
    checkFixedPanels(fixed, push)
    if (opts.touch) checkInputs(push)
    checkTargets(push)
    checkDemoBar(fixed, push)
    checkUnstyled(push)
    checkTextUnderFab(push)
    if (COVER_SCENES.has(opts.scene || 'base')) checkCover(fixed, push)
    checkHinge(opts, push)
    checkSafeArea(push)
    checkTables(push)
    checkDialogs(push)
    return [...found.values()]
  }
}
