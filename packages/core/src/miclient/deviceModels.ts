export interface RawMiSourceEntry {
  model?: unknown;
  status?: unknown;
  create_time?: unknown;
  update_time?: unknown;
}

const PUBLIC_WEARABLE_MODEL_RE = /^[a-z][a-z0-9_-]{1,20}\.[a-z][a-z0-9_-]{1,20}\.[a-z0-9_-]{1,32}$/;

/**
 * Validates and normalizes a public Xiaomi wearable model code (e.g. `miwear.watch.q66gln`).
 * Rejects virtual Mi Fitness phone/app/manual sources and any numeric DID, MAC, SN, or free-form alias.
 */
export function sanitizeDeviceModel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 48) return null;
  if (
    cleaned.startsWith('mihlth.xiaomi.fitness.') ||
    cleaned.startsWith('hlth.gen_') ||
    cleaned.endsWith('.phone') ||
    cleaned.endsWith('.app') ||
    cleaned.endsWith('.manually')
  ) {
    return null;
  }
  if (!PUBLIC_WEARABLE_MODEL_RE.test(cleaned)) return null;
  return cleaned;
}

/**
 * Picks the primary wearable model from `/app/v1/source/get_source_list` entries.
 * Only inspects public `model`, `status`, and timestamps — ignores `detail`, SN, MAC, DID, and aliases.
 */
export function parsePrimaryWearableModel(sources: RawMiSourceEntry[]): string | null {
  let best: { model: string; active: boolean; updatedAt: number } | null = null;
  for (const item of sources) {
    const model = sanitizeDeviceModel(item?.model);
    if (!model) continue;
    const active = Number(item?.status) === 1;
    const updatedAt = Math.max(Number(item?.update_time ?? 0) || 0, Number(item?.create_time ?? 0) || 0);
    if (
      !best ||
      (active && !best.active) ||
      (active === best.active && updatedAt > best.updatedAt)
    ) {
      best = { model, active, updatedAt };
    }
  }
  return best?.model ?? null;
}

/**
 * Verified mapping of official Xiaomi / Redmi MIoT wearable model codes
 * (from miot-spec.org & Mi Fitness `/app/v1/source/get_source_list`)
 * to clean, human-readable product names.
 *
 * Unknown future series automatically fall back to their sanitized raw model slug
 * (never serial numbers, MAC addresses, DIDs, or user aliases).
 */
export const XIAOMI_WEARABLE_MODELS: Readonly<Record<string, string>> = {
  // --- Xiaomi Smart Band 6 / 7 ---
  'hmpace.watch.v6': 'Mi Smart Band 6',
  'hmpace.watch.v6nfc': 'Mi Smart Band 6 NFC',
  'hmpace.watch.v7': 'Xiaomi Smart Band 7',
  'hmpace.watch.v7nfc': 'Xiaomi Smart Band 7 NFC',
  'miwear.watch.l66': 'Xiaomi Smart Band 7',
  'miwear.watch.l67': 'Xiaomi Smart Band 7 Pro',

  // --- Xiaomi Smart Band 8 Series ---
  'miwear.watch.m66': 'Xiaomi Smart Band 8',
  'miwear.watch.m66gl': 'Xiaomi Smart Band 8',
  'miwear.watch.m66dsn': 'Xiaomi Smart Band 8',
  'miwear.watch.m66nfc': 'Xiaomi Smart Band 8 NFC',
  'miwear.watch.m66gln': 'Xiaomi Smart Band 8 NFC',
  'miwear.watch.m66tc': 'Xiaomi Smart Band 8 Ceramic',
  'lchz.watch.m67': 'Xiaomi Smart Band 8 Pro',
  'lchz.watch.m67gl': 'Xiaomi Smart Band 8 Pro',
  'lchz.watch.m67ys': 'Xiaomi Smart Band 8 Pro',
  'mijia.watch.m69': 'Xiaomi Smart Band 8 Active',
  'mijia.watch.m69gl': 'Xiaomi Smart Band 8 Active',
  'mijia.watch.m69as': 'Xiaomi Smart Band 8 Active',
  'mijia.watch.m69bas': 'Xiaomi Smart Band 8 Active',
  'mijia.watch.m69bgl': 'Xiaomi Smart Band 8 Active',

  // --- Xiaomi Smart Band 9 Series ---
  'mijia.watch.n66': 'Xiaomi Smart Band 9',
  'miwear.watch.n66cn': 'Xiaomi Smart Band 9',
  'miwear.watch.n66gl': 'Xiaomi Smart Band 9',
  'miwear.watch.n66nfc': 'Xiaomi Smart Band 9 NFC',
  'miwear.watch.n66gln': 'Xiaomi Smart Band 9 NFC',
  'miwear.watch.n66tc': 'Xiaomi Smart Band 9 Ceramic',
  'miwear.watch.n67cn': 'Xiaomi Smart Band 9 Pro',
  'miwear.watch.n67gl': 'Xiaomi Smart Band 9 Pro',
  'miwear.watch.n69cn': 'Xiaomi Smart Band 9 Active',
  'miwear.watch.n69gl': 'Xiaomi Smart Band 9 Active',

  // --- Xiaomi Smart Band 10 Series ---
  'miwear.watch.o66cn': 'Xiaomi Smart Band 10',
  'miwear.watch.o66gl': 'Xiaomi Smart Band 10',
  'miwear.watch.o66glp': 'Xiaomi Smart Band 10',
  'miwear.watch.o6610': 'Xiaomi Smart Band 10',
  'miwear.watch.o66lj': 'Xiaomi Smart Band 10',
  'miwear.watch.o66nfc': 'Xiaomi Smart Band 10 NFC',
  'miwear.watch.o66gln': 'Xiaomi Smart Band 10 NFC',
  'miwear.watch.o66tc': 'Xiaomi Smart Band 10 Ceramic',
  'miwear.watch.o66glt': 'Xiaomi Smart Band 10 Ceramic',
  'miwear.watch.p67cn': 'Xiaomi Smart Band 10 Pro',
  'miwear.watch.p67gl': 'Xiaomi Smart Band 10 Pro',
  'miwear.watch.p67gln': 'Xiaomi Smart Band 10 Pro NFC',
  'miwear.watch.p67tc': 'Xiaomi Smart Band 10 Pro Ceramic',

  // --- Xiaomi Smart Band 11 Series ---
  'miwear.watch.q66cn': 'Xiaomi Smart Band 11',
  'miwear.watch.q66gl': 'Xiaomi Smart Band 11',
  'miwear.watch.q66ys': 'Xiaomi Smart Band 11',
  'miwear.watch.q66nfc': 'Xiaomi Smart Band 11 NFC',
  'miwear.watch.q66gln': 'Xiaomi Smart Band 11 NFC',
  'miwear.watch.q66tc': 'Xiaomi Smart Band 11 Ceramic',
  'miwear.watch.q66u': 'Xiaomi Smart Band 11 Full Metal',

  // --- Redmi Watch Series ---
  'lchz.watch.m65': 'Redmi Watch 3',
  'lchz.watch.m65s': 'Redmi Watch 3',
  'lchz.watch.m65sm': 'Redmi Watch 3',
  'lchz.watch.m65a': 'Redmi Watch 3 Active',
  'lchz.watch.m65ac': 'Redmi Watch 3 Active',
  'lchz.watch.m65ai': 'Redmi Watch 3 Active',
  'lchz.watch.m65sa': 'Redmi Watch 3 Active',
  'lchz.watch.n65': 'Redmi Watch 4',
  'lchz.watch.n65gl': 'Redmi Watch 4',
  'lchz.watch.n65acn': 'Redmi Watch 5 Active',
  'lchz.watch.n65agl': 'Redmi Watch 5 Active',
  'lchz.watch.n65ain': 'Redmi Watch 5 Active',
  'lchz.watch.n65bgl': 'Redmi Watch 5 Lite',
  'miwear.watch.o65': 'Redmi Watch 5',
  'miwear.watch.o65w': 'Redmi Watch 5',
  'miwear.watch.o65m': 'Redmi Watch 5 eSIM',
  'mijia.watch.o65': 'Redmi Watch 5',
  'mijia.watch.o65w': 'Redmi Watch 5',
  'mijia.watch.o65m': 'Redmi Watch 5 eSIM',
  'miwear.watch.p65': 'Redmi Watch 6',
  'miwear.watch.p65cn': 'Redmi Watch 6',
  'miwear.watch.p65gl': 'Redmi Watch 6',
  'miwear.watch.p65n': 'Redmi Watch 6 NFC',
  'miwear.watch.p65nfc': 'Redmi Watch 6 NFC',
  'miwear.watch.p65gln': 'Redmi Watch 6 NFC',

  // --- Xiaomi Watch Series ---
  'mijia.watch.l61': 'Xiaomi Watch S1 Pro',
  'mijia.watch.l61tw': 'Xiaomi Watch S1 Pro',
  'mijia.watch.l61w': 'Xiaomi Watch S1 Pro',
  'mijia.watch.m61': 'Xiaomi Watch 2 Pro',
  'mijia.watch.m61c': 'Xiaomi Watch 2 Pro',
  'mijia.watch.m61w': 'Xiaomi Watch 2 Pro',
  'mijia.watch.m61wl': 'Xiaomi Watch 2 Pro',
  'mijia.watch.m61twl': 'Xiaomi Watch 2 Pro',
  'lchz.watch.n62': 'Xiaomi Watch S3',
  'mijia.watch.n62': 'Xiaomi Watch S3',
  'mijia.watch.n62w': 'Xiaomi Watch S3',
  'mijia.watch.n62w2': 'Xiaomi Watch S3',
  'mijia.watch.n62lte': 'Xiaomi Watch S3 eSIM',
  'mijia.watch.n62car': 'Xiaomi Watch S3 eSIM',
  'mijia.watch.n62cg': 'Xiaomi Watch S3 eSIM',
  'mijia.watch.n62s': 'Xiaomi Watch S4 Sport',
  'mijia.watch.o62': 'Xiaomi Watch S4',
  'mijia.watch.o62gl': 'Xiaomi Watch S4',
  'mijia.watch.o62lte': 'Xiaomi Watch S4 eSIM',
  'mijia.watch.o62m': 'Xiaomi Watch S4 eSIM',
  'mijia.watch.lteo62': 'Xiaomi Watch S4 eSIM',
  'miwear.watch.o63': 'Xiaomi Watch S4 41mm',
  'miwear.watch.o63w': 'Xiaomi Watch S4 41mm',
  'miwear.watch.o61': 'Xiaomi Watch 5',
  'miwear.watch.o61w': 'Xiaomi Watch 5',
  'miwear.watch.o61lte': 'Xiaomi Watch 5 eSIM',
  'miwear.watch.p62': 'Xiaomi Watch S5',
  'miwear.watch.p62g': 'Xiaomi Watch S5',
  'miwear.watch.p62lte': 'Xiaomi Watch S5 eSIM',
  'miwear.watch.p62m': 'Xiaomi Watch S5 eSIM',
  'miwear.watch.q63': 'Xiaomi Watch S5',
};

type WearableFamily = 'band' | 'redmi_watch' | 'watch';

interface WearableSeriesRule {
  /** Model series root after `<vendor>.watch.` (longest/most-specific prefixes MUST appear first). */
  code: string;
  baseName: string;
  family: WearableFamily;
}

const KNOWN_WATCH_VENDORS = new Set(['miwear', 'mijia', 'lchz']);

/**
 * Generalized series prefix rules matched across `miwear.watch.*`, `mijia.watch.*`,
 * and `lchz.watch.*` so regional/edition suffixes (`cn`, `gl`, `gln`, `nfc`, `tc`,
 * `glt`, `lte`, `m`, `in`, `w`, etc.) resolve automatically without per-region entries.
 *
 * IMPORTANT: More-specific sub-series (`n65a`, `n65b`, `m65a`, `m65sa`, `n62s`) MUST
 * stay ahead of their 3-char parent codes (`n65`, `m65`, `n62`).
 */
const WEARABLE_SERIES_RULES: readonly WearableSeriesRule[] = [
  // Specific sub-series overrides (4-5 chars) before 3-char series roots
  { code: 'm65sa', baseName: 'Redmi Watch 3 Active', family: 'redmi_watch' },
  { code: 'm65a', baseName: 'Redmi Watch 3 Active', family: 'redmi_watch' },
  { code: 'n65a', baseName: 'Redmi Watch 5 Active', family: 'redmi_watch' },
  { code: 'n65b', baseName: 'Redmi Watch 5 Lite', family: 'redmi_watch' },
  { code: 'n62s', baseName: 'Xiaomi Watch S4 Sport', family: 'watch' },

  // Xiaomi Smart Band series
  { code: 'l66', baseName: 'Xiaomi Smart Band 7', family: 'band' },
  { code: 'l67', baseName: 'Xiaomi Smart Band 7 Pro', family: 'band' },
  { code: 'm66', baseName: 'Xiaomi Smart Band 8', family: 'band' },
  { code: 'm67', baseName: 'Xiaomi Smart Band 8 Pro', family: 'band' },
  { code: 'm69', baseName: 'Xiaomi Smart Band 8 Active', family: 'band' },
  { code: 'n66', baseName: 'Xiaomi Smart Band 9', family: 'band' },
  { code: 'n67', baseName: 'Xiaomi Smart Band 9 Pro', family: 'band' },
  { code: 'n69', baseName: 'Xiaomi Smart Band 9 Active', family: 'band' },
  { code: 'o66', baseName: 'Xiaomi Smart Band 10', family: 'band' },
  { code: 'p67', baseName: 'Xiaomi Smart Band 10 Pro', family: 'band' },
  { code: 'q66', baseName: 'Xiaomi Smart Band 11', family: 'band' },

  // Redmi Watch series
  { code: 'm65', baseName: 'Redmi Watch 3', family: 'redmi_watch' },
  { code: 'n65', baseName: 'Redmi Watch 4', family: 'redmi_watch' },
  { code: 'o65', baseName: 'Redmi Watch 5', family: 'redmi_watch' },
  { code: 'p65', baseName: 'Redmi Watch 6', family: 'redmi_watch' },

  // Xiaomi Watch series
  { code: 'l61', baseName: 'Xiaomi Watch S1 Pro', family: 'watch' },
  { code: 'm61', baseName: 'Xiaomi Watch 2 Pro', family: 'watch' },
  { code: 'n62', baseName: 'Xiaomi Watch S3', family: 'watch' },
  { code: 'o62', baseName: 'Xiaomi Watch S4', family: 'watch' },
  { code: 'o63', baseName: 'Xiaomi Watch S4 41mm', family: 'watch' },
  { code: 'o61', baseName: 'Xiaomi Watch 5', family: 'watch' },
  { code: 'p62', baseName: 'Xiaomi Watch S5', family: 'watch' },
  { code: 'q63', baseName: 'Xiaomi Watch S5', family: 'watch' },
];

const NFC_SUFFIXES = new Set(['n', 'nfc', 'gln', 'cnn', 'gcn', 'inn']);
const CERAMIC_SUFFIXES = new Set(['tc', 'glt', 'cnt', 'gltc']);
const FULL_METAL_SUFFIXES = new Set(['u', 'glu']);
const ESIM_SUFFIXES = new Set(['lte', 'esim', 'car', 'cg', 'm', 'glm', 'gllte', 'cnlte']);

function formatSeriesVariant(rule: WearableSeriesRule, suffix: string, ltePrefixed: boolean): string {
  if (ltePrefixed) return `${rule.baseName} eSIM`;
  if (NFC_SUFFIXES.has(suffix)) return `${rule.baseName} NFC`;
  if (CERAMIC_SUFFIXES.has(suffix)) return `${rule.baseName} Ceramic`;
  if (rule.family === 'band' && FULL_METAL_SUFFIXES.has(suffix)) {
    return `${rule.baseName} Full Metal`;
  }
  if (rule.family !== 'band' && ESIM_SUFFIXES.has(suffix)) {
    return `${rule.baseName} eSIM`;
  }
  return rule.baseName;
}

/**
 * Resolves a sanitized Xiaomi wearable model slug to its official marketing name
 * (e.g. `miwear.watch.q66gln` -> `Xiaomi Smart Band 11 NFC`,
 *  `miwear.watch.p65gln` -> `Redmi Watch 6 NFC`).
 * Falls back to the sanitized model slug for uncatalogued future wearables,
 * or `null` if the input is invalid / virtual / PII-like.
 */
export function resolveWearableModelName(rawModel: string | null | undefined): string | null {
  const cleaned = sanitizeDeviceModel(rawModel);
  if (!cleaned) return null;

  const exact = XIAOMI_WEARABLE_MODELS[cleaned];
  if (exact) return exact;

  const parts = cleaned.split('.');
  if (parts.length !== 3) return cleaned;
  const [vendor, category, rawSlug] = parts;

  if (vendor === 'hmpace' && category === 'watch') {
    if (rawSlug.startsWith('v7')) {
      return NFC_SUFFIXES.has(rawSlug.slice(2)) ? 'Xiaomi Smart Band 7 NFC' : 'Xiaomi Smart Band 7';
    }
    if (rawSlug.startsWith('v6')) {
      return NFC_SUFFIXES.has(rawSlug.slice(2)) ? 'Mi Smart Band 6 NFC' : 'Mi Smart Band 6';
    }
    return cleaned;
  }

  if (category !== 'watch' || !KNOWN_WATCH_VENDORS.has(vendor)) {
    return cleaned;
  }

  const ltePrefixed = rawSlug.startsWith('lte') && rawSlug.length >= 6;
  const slug = ltePrefixed ? rawSlug.slice(3) : rawSlug;

  for (const rule of WEARABLE_SERIES_RULES) {
    if (!slug.startsWith(rule.code)) continue;
    const suffix = slug.slice(rule.code.length);
    return formatSeriesVariant(rule, suffix, ltePrefixed);
  }

  return cleaned;
}
