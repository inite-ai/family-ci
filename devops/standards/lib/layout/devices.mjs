// The screens the layout probe draws on. CORE is the gate's set (every PR of
// a repo with .inite/layout-routes.json); FULL is the family responsive
// audit's matrix (20.11.2026), drawn on production by `layout --live`.
//
// Sizes are CSS pixels as the browser reports them. Where a device is not
// in Chrome's device list the size and the DPR are estimates from the panel's
// resolution and are marked so (`estimate`): the Galaxy Z Fold 6/7 numbers
// from Samsung's published panels, the iPhone Duo from the reported
// prototypes (no shipping device, every DPR is a guess). A hinge is emulated
// with CDP's Emulation.setDeviceMetricsOverride `displayFeature`, which also
// sets window.viewport.segments and the viewport-segment media queries.

const UA = {
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  fold: 'Mozilla/5.0 (Linux; Android 14; SM-F956B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  duo: 'Mozilla/5.0 (Linux; Android 11; Surface Duo) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

const DUO_HINGE_V = { orientation: 'vertical', offset: 540, maskLength: 34 };
const DUO_HINGE_H = { orientation: 'horizontal', offset: 540, maskLength: 34 };

/** One screen: id, CSS size, DPR, user agent (null = desktop), touch, class, optional hinge. */
function d(id, width, height, dpr, ua, cls, extra = {}) {
  return { id, width, height, dpr, ua: ua ? UA[ua] : null, mobile: !!ua && ua !== 'ipad', touch: !!ua, cls, ...extra };
}

export const DEVICES = [
  // Small phones and phones
  d('p320', 320, 568, 2, 'ios', 'small phone'),
  d('p360', 360, 740, 3, 'android', 'small phone'),
  d('p390', 390, 844, 3, 'ios', 'phone'),
  d('p390L', 844, 390, 3, 'ios', 'phone landscape'),
  d('p412', 412, 915, 2.625, 'android', 'phone'),
  // Foldables: the audit's three, then the Z Fold 6 and 7 with their covers
  d('fold280', 280, 653, 3, 'fold', 'foldable folded'),
  d('fold717L', 717, 512, 2, 'fold', 'foldable open, landscape'),
  d('fold884', 884, 1104, 2, 'fold', 'foldable open'),
  d('zfold6c', 344, 845, 2.8125, 'fold', 'Galaxy Z Fold 6 cover', { estimate: true }),
  d('zfold6', 884, 1029, 2.1, 'fold', 'Galaxy Z Fold 6 open', { estimate: true }),
  d('zfold6L', 1029, 884, 2.1, 'fold', 'Galaxy Z Fold 6 open, landscape', { estimate: true }),
  d('zfold7c', 384, 896, 2.8125, 'fold', 'Galaxy Z Fold 7 cover', { estimate: true }),
  d('zfold7', 875, 971, 2.25, 'fold', 'Galaxy Z Fold 7 open', { estimate: true }),
  d('zfold7L', 971, 875, 2.25, 'fold', 'Galaxy Z Fold 7 open, landscape', { estimate: true }),
  // Surface Duo: one screen, spanned both ways
  d('duo540', 540, 720, 2.5, 'duo', 'Duo single'),
  d('duo1114', 1114, 720, 2.5, 'duo', 'Duo spanned, hinge vertical', { hinge: DUO_HINGE_V }),
  d('duo720v', 720, 1114, 2.5, 'duo', 'Duo spanned, hinge horizontal', { hinge: DUO_HINGE_H }),
  // iPhone Duo: the five poses (per window; every DPR an estimate)
  d('ipduoOut', 382, 580, 3, 'ios', 'iPhone Duo outer', { estimate: true }),
  d('ipduoOutL', 594, 368, 3, 'ios', 'iPhone Duo outer, landscape', { estimate: true }),
  d('ipduoIn', 669, 867, 3, 'ios', 'iPhone Duo inner', { estimate: true }),
  d('ipduoInL', 951, 585, 3, 'ios', 'iPhone Duo inner, landscape', { estimate: true }),
  d('ipduoSplit', 385, 571, 3, 'ios', 'iPhone Duo split, per window', { estimate: true }),
  // iPads
  d('ipmini', 768, 1024, 2, 'ipad', 'tablet portrait'),
  d('ipair', 820, 1180, 2, 'ipad', 'tablet portrait'),
  d('ipairL', 1180, 820, 2, 'ipad', 'tablet landscape'),
  d('ippro', 1024, 1366, 2, 'ipad', 'tablet portrait'),
  d('ipproL', 1366, 1024, 2, 'ipad', 'tablet landscape'),
  // Desktop
  d('d1280', 1280, 800, 1, null, 'desktop'),
  d('d1440', 1440, 900, 1, null, 'desktop'),
];

/** The gate's screens: 280x653, 320x568, 390x844, 844x390, 820x1180, 1114x720 with the hinge, 1440x900. */
export const CORE = ['fold280', 'p320', 'p390', 'p390L', 'ipair', 'duo1114', 'd1440'];
export const FULL = DEVICES.map((x) => x.id);

export const byId = (id) => {
  const found = DEVICES.find((x) => x.id === id);
  if (!found) throw new Error(`layout: no device "${id}" (devops/standards/lib/layout/devices.mjs: ${FULL.join(', ')})`);
  return found;
};

/** "core", "full", or a comma list of ids. */
export function pickDevices(spec = 'core') {
  if (spec === 'core') return CORE.map(byId);
  if (spec === 'full') return DEVICES;
  return spec.split(',').filter(Boolean).map(byId);
}
