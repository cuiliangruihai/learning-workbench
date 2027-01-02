function choice(...values) {
  return {
    defaultValue: values[0],
    normalize: (value) => (values.includes(value) ? value : undefined),
  };
}

function rounded(value, min, max, scale = 1) {
  if (!Number.isFinite(value)) return undefined;
  return Math.round(Math.min(max, Math.max(min, value)) * scale) / scale;
}

// Loading an older file and patching live settings use the same rules.
// An invalid value leaves the base unchanged, including false and zero.
const rules = {
  autoEnqueueMistakes: choice(true, false),
  ratingMode: choice('two', 'four'),
  showSourceBadge: choice(true, false),
  handedness: choice('right', 'left'),
  penOnlyMode: choice('auto', 'pen-only', 'all'),
  barrelAction: choice('eraser', 'pan'),
  defaultPaper: choice('dot', 'grid', 'ruled', 'blank'),
  inkStabilizer: choice('smooth', 'off', 'light'),
  inkSheetMode: choice('fit', 'physical'),
  tabletPxPerMm: {
    defaultValue: 0,
    normalize(value) {
      if (value === 0 || value === null) return 0;
      if (typeof value !== 'number' || value <= 0) return undefined;
      return rounded(value, 3, 7, 100);
    },
  },
  tabletOrientation: choice('landscape', 'portrait'),
  tabletPortraitRotation: choice(90, 270),
  otdAutoLock: choice(true, false),
  otdOffsetY: {
    defaultValue: 0,
    normalize: (value) => rounded(value, -80, 80),
  },
  inkStemOnPaper: choice(true, false),
  splitRatio: {
    defaultValue: 0.32,
    normalize: (value) => rounded(value, 0.22, 0.6, 1000),
  },
  activeStudyDecks: {
    defaultValue: [],
    normalize(value) {
      if (!Array.isArray(value)) return undefined;
      const out = [];
      const seen = new Set();
      for (const item of value) {
        if (typeof item !== 'string') continue;
        const clean = item.trim();
        if (!clean || clean.length > 300 || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= 500) break;
      }
      return out;
    },
  },
};

export const DEFAULT_SETTINGS = Object.fromEntries(
  Object.entries(rules).map(([key, rule]) => [key, rule.defaultValue]),
);

export function sanitizeSettings(patch, base = DEFAULT_SETTINGS) {
  const next = { ...base };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return next;
  for (const [key, rule] of Object.entries(rules)) {
    const value = rule.normalize(patch[key]);
    if (value !== undefined) next[key] = value;
  }
  return next;
}
