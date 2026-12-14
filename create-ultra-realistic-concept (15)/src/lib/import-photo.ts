import { FLOSS, deltaE2000, labOf, nearestFloss, type Lab } from "./import-pdf/floss";
import { removeConfetti } from "./import-pdf/quantize";
import { gridFromFlossCells } from "./import-pdf/grid";
import type { ImportedGrid } from "./work";

/**
 * Import photo : une image devient une grille de croix en fils DMC.
 *
 * Une préparation optionnelle (`prepareSource`) précède la réduction : rotation par quarts de
 * tour, miroir horizontal, cadrage entier / carré / disque avec décalage, réglages de contraste,
 * luminosité et saturation, et retrait du fond uni depuis les bords avec tolérance.
 *
 * Trois étapes, toutes honnêtes :
 * 1. réduction — chaque case reçoit la couleur moyenne de ses pixels, calculée en lumière
 *    linéaire (pas sur les valeurs sRGB brutes, qui assombrissent les moyennes) ;
 * 2. tri des fils — chaque case prend le fil DMC le plus proche (ΔE2000 dans CIELAB), avec
 *    optionnellement un tramage des dégradés (diffusion d'erreur Floyd–Steinberg entre les
 *    cases) ; puis la palette est ramenée au nombre de fils demandé en reportant les fils rares
 *    sur le plus proche des fils gardés ;
 * 3. nettoyage des confettis — les croix isolées (aucune voisine du même fil) prennent le fil
 *    majoritaire autour d'elles, et leur nombre est rapporté.
 *
 * Le rapport de couleurs donne, pour chaque fil, la couleur moyenne de la photo (sRGB) et la
 * couleur d'écran de la référence DMC (sRGB, celle du nuancier) avec leur écart ΔE2000.
 * Ce sont des valeurs d'écran : le fil réel reste la référence.
 */
export type PhotoFormat = "full" | "square" | "round";

export interface PhotoOptions {
  /** Largeur de la grille en cases ; la hauteur suit les proportions de l'image, sauf en format carré ou rond. */
  width: number;
  /** Nombre maximal de fils DMC. */
  maxColors: number;
  /** Laisse la toile nue sous les pixels quasi blancs. */
  dropWhite: boolean;
  /** Nettoyage des confettis : `false` = aucun, `true` = deux passes, ou le nombre de passes (0 à 6). */
  confetti: boolean | number;
  /** Nom du fichier, pour la provenance. */
  file: string;
  /** Contraste en pourcentage (100 = inchangé). */
  contrast?: number;
  /** Luminosité en pourcentage (0 = inchangée). */
  brightness?: number;
  /** Saturation en pourcentage (100 = inchangée, 0 = niveaux de gris). */
  saturation?: number;
  /** Tramage des dégradés : diffusion d'erreur entre les cases (Floyd–Steinberg, en serpentin). */
  dither?: boolean;
  /** Retrait du fond uni depuis les bords de l'image (les zones du sujet non connectées aux bords sont gardées). */
  removeBg?: boolean;
  /** Tolérance du retrait de fond, de 1 à 70. */
  tolerance?: number;
  /** Quarts de tour horaires, de 0 à 3. */
  rotate?: number;
  /** Miroir horizontal, appliqué après la rotation. */
  mirror?: boolean;
  /** Cadrage : proportions libres (`full`), carré centré (`square`), ou disque inscrit (`round`). */
  format?: PhotoFormat;
  /** Décalage du cadrage carré en largeur, de -100 (gauche) à 100 (droite). */
  offsetX?: number;
  /** Décalage du cadrage carré en hauteur, de -100 (haut) à 100 (bas). */
  offsetY?: number;
}

export const PHOTO_LIMITS = {
  width: { min: 20, max: 240 },
  colors: { min: 2, max: 60 },
  confetti: { min: 0, max: 6 },
  contrast: { min: 40, max: 200 },
  brightness: { min: -60, max: 60 },
  saturation: { min: 0, max: 200 },
  tolerance: { min: 1, max: 70 },
} as const;

export function confettiPasses(value: boolean | number) {
  if (value === true) return 2;
  if (value === false) return 0;
  return Math.max(PHOTO_LIMITS.confetti.min, Math.min(PHOTO_LIMITS.confetti.max, Math.round(value)));
}

/** Options normalisées : chaque valeur est bornée, les absentes prennent leur défaut neutre. */
export interface PhotoSettings {
  width: number;
  maxColors: number;
  dropWhite: boolean;
  confetti: number;
  file: string;
  contrast: number;
  brightness: number;
  saturation: number;
  dither: boolean;
  removeBg: boolean;
  tolerance: number;
  rotate: number;
  mirror: boolean;
  format: PhotoFormat;
  offsetX: number;
  offsetY: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const finite = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

export function normalizePhotoOptions(options: PhotoOptions): PhotoSettings {
  return {
    width: clamp(Math.round(finite(options.width, 80)), PHOTO_LIMITS.width.min, PHOTO_LIMITS.width.max),
    maxColors: clamp(Math.round(finite(options.maxColors, 12)), PHOTO_LIMITS.colors.min, PHOTO_LIMITS.colors.max),
    dropWhite: options.dropWhite !== false,
    confetti: confettiPasses(options.confetti),
    file: options.file,
    contrast: clamp(Math.round(finite(options.contrast, 100)), PHOTO_LIMITS.contrast.min, PHOTO_LIMITS.contrast.max),
    brightness: clamp(Math.round(finite(options.brightness, 0)), PHOTO_LIMITS.brightness.min, PHOTO_LIMITS.brightness.max),
    saturation: clamp(Math.round(finite(options.saturation, 100)), PHOTO_LIMITS.saturation.min, PHOTO_LIMITS.saturation.max),
    dither: options.dither === true,
    removeBg: options.removeBg === true,
    tolerance: clamp(Math.round(finite(options.tolerance, 15)), PHOTO_LIMITS.tolerance.min, PHOTO_LIMITS.tolerance.max),
    rotate: ((Math.round(finite(options.rotate, 0)) % 4) + 4) % 4,
    mirror: options.mirror === true,
    format: options.format === "square" || options.format === "round" ? options.format : "full",
    offsetX: clamp(Math.round(finite(options.offsetX, 0)), -100, 100),
    offsetY: clamp(Math.round(finite(options.offsetY, 0)), -100, 100),
  };
}

export interface PhotoColorLine {
  code: string;
  name: string;
  /** Couleur d'écran de la référence DMC (sRGB, nuancier). */
  threadHex: string;
  /** Couleur moyenne des pixels de la photo affectés à ce fil (sRGB). */
  photoHex: string;
  /** Écart ΔE2000 entre les deux, dans CIELAB. */
  deltaE: number;
  count: number;
}

export interface PhotoResult {
  grid: ImportedGrid;
  colors: PhotoColorLine[];
  /** Croix isolées remplacées par le fil voisin majoritaire. */
  confettiRemoved: number;
  /** Fils distincts avant la réduction de palette. */
  threadsBeforeReduction: number;
  /** Cases laissées nues (fond retiré, blanc, transparence ou hors du disque). */
  blank: number;
  /** Pixels rendus transparents par le retrait du fond (0 si le retrait est désactivé). */
  bgPixels: number;
}

const toLinear = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
const toSrgb = (v: number) => { const x = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(x * 255))); };
const hex = (rgb: [number, number, number]) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** Image préparée : géométrie (rotation, miroir, cadrage), réglages de couleur, fond retiré. */
export interface PreparedSource {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  /** Pixels rendus transparents par le retrait du fond. */
  bgPixels: number;
}

/**
 * Prépare l'image avant la réduction : rotation par quarts de tour horaires, puis miroir
 * horizontal, puis cadrage (entier, carré centré avec décalage, ou disque inscrit — le masque
 * du disque est appliqué plus tard, au niveau des cases), puis réglages de contraste,
 * luminosité et saturation, puis retrait éventuel du fond uni depuis les bords.
 */
export function prepareSource(data: Uint8ClampedArray, srcW: number, srcH: number, options: PhotoOptions): PreparedSource | { error: string } {
  if (srcW < 2 || srcH < 2 || data.length < srcW * srcH * 4) return { error: "Image illisible." };
  const settings = normalizePhotoOptions(options);
  const quarter = settings.rotate;
  const swapped = quarter % 2 === 1;
  const fullW = swapped ? srcH : srcW;
  const fullH = swapped ? srcW : srcH;
  let x0 = 0, y0 = 0, width = fullW, height = fullH;
  if (settings.format !== "full") {
    const side = Math.min(fullW, fullH);
    const slackX = fullW - side, slackY = fullH - side;
    x0 = clamp(Math.round(slackX / 2 + (settings.offsetX / 100) * (slackX / 2)), 0, slackX);
    y0 = clamp(Math.round(slackY / 2 + (settings.offsetY / 100) * (slackY / 2)), 0, slackY);
    width = side;
    height = side;
  }
  const out = new Uint8ClampedArray(width * height * 4);
  const contrast = settings.contrast / 100, saturation = settings.saturation / 100, bias = settings.brightness * 2.1;
  const adjust = contrast !== 1 || saturation !== 1 || bias !== 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let xu = x + x0, yu = y + y0;
      if (settings.mirror) xu = fullW - 1 - xu;
      let xs = xu, ys = yu;
      if (quarter === 1) { xs = yu; ys = srcH - 1 - xu; }
      else if (quarter === 2) { xs = srcW - 1 - xu; ys = srcH - 1 - yu; }
      else if (quarter === 3) { xs = srcW - 1 - yu; ys = xu; }
      const source = (ys * srcW + xs) * 4, target = (y * width + x) * 4;
      let r = data[source], g = data[source + 1], b = data[source + 2];
      if (adjust) {
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        r = (lum + (r - lum) * saturation - 127.5) * contrast + 127.5 + bias;
        g = (lum + (g - lum) * saturation - 127.5) * contrast + 127.5 + bias;
        b = (lum + (b - lum) * saturation - 127.5) * contrast + 127.5 + bias;
      }
      out[target] = r; out[target + 1] = g; out[target + 2] = b; out[target + 3] = data[source + 3];
    }
  }
  const bgPixels = settings.removeBg ? removeBackground(out, width, height, settings.tolerance) : 0;
  return { data: out, width, height, bgPixels };
}

/**
 * Retrait du fond uni : la couleur dominante des bords sert de référence, et tout pixel
 * connecté à un bord et proche de cette couleur (dans la tolérance) devient transparent.
 * Les zones de fond fermées à l'intérieur du sujet ne sont pas retirées.
 */
function removeBackground(pixels: Uint8ClampedArray, width: number, height: number, tolerance: number): number {
  const total = width * height;
  const solid = (i: number) => pixels[i * 4 + 3] >= 96;
  const histogram = new Map<number, [number, number, number, number]>();
  const accumulate = (i: number) => {
    const o = i * 4;
    const key = (pixels[o] >> 4) * 256 + (pixels[o + 1] >> 4) * 16 + (pixels[o + 2] >> 4);
    let entry = histogram.get(key);
    if (!entry) { entry = [0, 0, 0, 0]; histogram.set(key, entry); }
    entry[0] += pixels[o]; entry[1] += pixels[o + 1]; entry[2] += pixels[o + 2]; entry[3] += 1;
  };
  for (let x = 0; x < width; x += 1) {
    if (solid(x)) accumulate(x);
    if (solid((height - 1) * width + x)) accumulate((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    if (solid(y * width)) accumulate(y * width);
    if (solid(y * width + width - 1)) accumulate(y * width + width - 1);
  }
  if (!histogram.size) return 0;
  let dominant: [number, number, number, number] = [0, 0, 0, 0];
  for (const entry of histogram.values()) if (entry[3] > dominant[3]) dominant = entry;
  const bg: [number, number, number] = [dominant[0] / dominant[3], dominant[1] / dominant[3], dominant[2] / dominant[3]];
  const threshold = (tolerance * 3.4) ** 2;
  const seen = new Uint8Array(total);
  const queue = new Int32Array(total);
  let front = 0, back = 0, removed = 0;
  const matches = (i: number) => {
    const o = i * 4;
    return pixels[o + 3] < 96
      || (pixels[o] - bg[0]) ** 2 + (pixels[o + 1] - bg[1]) ** 2 + (pixels[o + 2] - bg[2]) ** 2 <= threshold;
  };
  const consider = (i: number) => {
    if (i < 0 || i >= total || seen[i]) return;
    seen[i] = 1;
    if (!matches(i)) return;
    const o = i * 4;
    if (pixels[o + 3] > 0) removed += 1;
    pixels[o + 3] = 0;
    queue[back] = i; back += 1;
  };
  for (let x = 0; x < width; x += 1) { consider(x); consider((height - 1) * width + x); }
  for (let y = 0; y < height; y += 1) { consider(y * width); consider(y * width + width - 1); }
  while (front < back) {
    const i = queue[front]; front += 1;
    const x = i % width;
    if (x > 0) consider(i - 1);
    if (x < width - 1) consider(i + 1);
    if (i >= width) consider(i - width);
    if (i < total - width) consider(i + width);
  }
  return removed;
}

/** Case hors du disque inscrit, pour le format rond (la toile nue reste visible aux coins). */
function outsideDisc(x: number, y: number, side: number) {
  return (x + 0.5 - side / 2) ** 2 + (y + 0.5 - side / 2) ** 2 > (side / 2 - 0.1) ** 2;
}

/** Réduction par moyenne en lumière linéaire : chaque case = la moyenne de ses pixels. */
export function averageCells(data: Uint8ClampedArray, srcW: number, srcH: number, width: number, height: number): { rgb: Uint8ClampedArray; alpha: Float32Array } {
  const rgb = new Uint8ClampedArray(width * height * 3);
  const alpha = new Float32Array(width * height);
  for (let cy = 0; cy < height; cy += 1) {
    const y0 = Math.floor((cy * srcH) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * srcH) / height));
    for (let cx = 0; cx < width; cx += 1) {
      const x0 = Math.floor((cx * srcW) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * srcW) / width));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
        const o = (y * srcW + x) * 4;
        const w = data[o + 3] / 255;
        r += toLinear(data[o]) * w; g += toLinear(data[o + 1]) * w; b += toLinear(data[o + 2]) * w; a += w; n += 1;
      }
      const i = cy * width + cx;
      if (a > 0) { rgb[i * 3] = toSrgb(r / a); rgb[i * 3 + 1] = toSrgb(g / a); rgb[i * 3 + 2] = toSrgb(b / a); }
      alpha[i] = n ? a / n : 0;
    }
  }
  return { rgb, alpha };
}

export function photoGrid(data: Uint8ClampedArray, srcW: number, srcH: number, options: PhotoOptions): PhotoResult | { error: string } {
  if (srcW < 2 || srcH < 2 || data.length < srcW * srcH * 4) return { error: "Image illisible." };
  const settings = normalizePhotoOptions(options);
  const prepared = prepareSource(data, srcW, srcH, settings);
  if ("error" in prepared) return prepared;
  const width = settings.width;
  const height = settings.format === "full"
    ? Math.max(2, Math.round((width * prepared.height) / prepared.width))
    : width;
  if (height > PHOTO_LIMITS.width.max * 2) return { error: "Image trop haute pour cette largeur : réduisez la largeur ou recadrez." };
  const maxColors = settings.maxColors;

  const { rgb, alpha } = averageCells(prepared.data, prepared.width, prepared.height, width, height);
  const cells = new Int16Array(width * height);
  const labs: Lab[] = new Array(width * height);
  const cache = new Map<number, number>();
  const counts = new Map<number, number>();
  let blank = 0;

  // Cases nues : hors du disque (format rond), fond transparent, ou blanc demandé.
  const round = settings.format === "round";
  for (let i = 0; i < width * height; i += 1) {
    const x = i % width, y = Math.floor(i / width);
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    if ((round && outsideDisc(x, y, width)) || alpha[i] < 0.5 || (settings.dropWhite && r > 236 && g > 236 && b > 236)) {
      cells[i] = -1;
      blank += 1;
    }
  }

  if (settings.dither) {
    // Tramage des dégradés : Floyd–Steinberg en serpentin, entre les cases brodées.
    const work = Float32Array.from(rgb);
    const diffuse = (i: number, weight: number, err: [number, number, number]) => {
      if (i < 0 || i >= cells.length || cells[i] === -1) return;
      work[i * 3] += err[0] * weight; work[i * 3 + 1] += err[1] * weight; work[i * 3 + 2] += err[2] * weight;
    };
    for (let y = 0; y < height; y += 1) {
      const reversed = y % 2 === 1;
      const dir = reversed ? -1 : 1;
      for (let s = 0; s < width; s += 1) {
        const x = reversed ? width - 1 - s : s;
        const i = y * width + x;
        if (cells[i] === -1) continue;
        labs[i] = labOf([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]]);
        const r = clamp(Math.round(work[i * 3]), 0, 255);
        const g = clamp(Math.round(work[i * 3 + 1]), 0, 255);
        const b = clamp(Math.round(work[i * 3 + 2]), 0, 255);
        const key = r * 65536 + g * 256 + b;
        let idx = cache.get(key);
        if (idx === undefined) { idx = nearestFloss(labOf([r, g, b])); cache.set(key, idx); }
        cells[i] = idx;
        counts.set(idx, (counts.get(idx) ?? 0) + 1);
        const target = FLOSS[idx].rgb;
        const err: [number, number, number] = [
          clamp(r - target[0], -80, 80),
          clamp(g - target[1], -80, 80),
          clamp(b - target[2], -80, 80),
        ];
        if (x + dir >= 0 && x + dir < width) diffuse(i + dir, 7 / 16, err);
        if (x - dir >= 0 && x - dir < width) diffuse(i + width - dir, 3 / 16, err);
        diffuse(i + width, 5 / 16, err);
        if (x + dir >= 0 && x + dir < width) diffuse(i + width + dir, 1 / 16, err);
      }
    }
  } else {
    for (let i = 0; i < width * height; i += 1) {
      if (cells[i] === -1) continue;
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      const lab = labOf([r, g, b]);
      labs[i] = lab;
      const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      let idx = cache.get(key);
      if (idx === undefined) { idx = nearestFloss(lab); cache.set(key, idx); }
      cells[i] = idx;
      counts.set(idx, (counts.get(idx) ?? 0) + 1);
    }
  }
  if (!counts.size) return { error: "Aucune case à broder : l'image est vide, transparente ou entièrement blanche." };
  const threadsBeforeReduction = counts.size;
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map((entry) => entry[0]);
  if (ranked.length > maxColors) {
    const keep = ranked.slice(0, maxColors);
    const kept = new Set(keep);
    const remap = new Map<number, number>();
    for (let i = 0; i < cells.length; i += 1) {
      const value = cells[i];
      if (value < 0 || kept.has(value)) continue;
      let match = remap.get(value);
      if (match === undefined) { match = nearestFloss(FLOSS[value].lab, keep); remap.set(value, match); }
      cells[i] = match;
    }
  }
  const passes = settings.confetti;
  const confettiRemoved = passes > 0 ? removeConfetti(cells, width, height, passes) : 0;

  // Rapport de couleurs : la moyenne de la photo par fil, contre la couleur d'écran du fil.
  const sums = new Map<number, { r: number; g: number; b: number; n: number; de: number }>();
  for (let i = 0; i < cells.length; i += 1) {
    const value = cells[i];
    if (value < 0) continue;
    const entry = sums.get(value) ?? { r: 0, g: 0, b: 0, n: 0, de: 0 };
    entry.r += toLinear(rgb[i * 3]); entry.g += toLinear(rgb[i * 3 + 1]); entry.b += toLinear(rgb[i * 3 + 2]); entry.n += 1;
    entry.de += labs[i] ? deltaE2000(labs[i], FLOSS[value].lab) : 0;
    sums.set(value, entry);
  }
  const colors: PhotoColorLine[] = [...sums.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .map(([idx, sum]) => ({
      code: FLOSS[idx].code,
      name: FLOSS[idx].name,
      threadHex: FLOSS[idx].hex,
      photoHex: hex([toSrgb(sum.r / sum.n), toSrgb(sum.g / sum.n), toSrgb(sum.b / sum.n)]),
      deltaE: Math.round((sum.de / sum.n) * 10) / 10,
      count: sum.n,
    }));

  const grid = gridFromFlossCells(
    { cells, width, height },
    { file: settings.file, title: settings.file.replace(/\.[a-z0-9]+$/i, ""), pages: 1, mode: "photo" },
    { tiles: [], overlaps: 0, holes: 0, scaled: false },
    { halfStitches: 0, quarterStitches: 0, backstitches: 0, knots: 0, blends: 0, unresolved: 0 },
  );
  return { grid: { ...grid, kind: "photo" }, colors, confettiRemoved, threadsBeforeReduction, blank, bgPixels: prepared.bgPixels };
}

/** Couleur d'écran d'une référence DMC (sRGB, nuancier) et sa position CIELAB, pour l'affichage. */
export function threadScreenColor(code: string) {
  const floss = FLOSS.find((entry) => entry.code === code);
  return floss ? { hex: floss.hex, rgb: floss.rgb, lab: floss.lab } : null;
}
