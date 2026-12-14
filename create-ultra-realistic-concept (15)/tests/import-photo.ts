import assert from "node:assert/strict";
import { averageCells, normalizePhotoOptions, photoGrid, prepareSource, threadScreenColor, type PhotoOptions, type PreparedSource } from "../src/lib/import-photo";
import { fromImport } from "../src/lib/work";
import { buildProject, emptyProgress, importProject } from "../src/lib/progress";
import { workTitle } from "../src/lib/exporters";

/** Import photo : réduction en lumière linéaire, tri des fils DMC, confettis nettoyés, rapport sRGB honnête. */
let checks = 0;
function test(name: string, fn: () => void) {
  try { fn(); checks += 1; console.log(`ok ${checks} — ${name}`); } catch (error) { console.error(`not ok — ${name}`); throw error; }
}

/** Une image synthétique : quatre aplats, un confetti planté, un coin blanc. */
function synthetic(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  const put = (x: number, y: number, [r, g, b]: [number, number, number], a = 255) => { const o = (y * w + x) * 4; data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a; };
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const left = x < w / 2, top = y < h / 2;
    const color: [number, number, number] = left && top ? [120, 20, 50] : !left && top ? [200, 90, 150] : left && !top ? [30, 60, 30] : [255, 255, 255];
    put(x, y, color);
  }
  // Un confetti : un pixel-bloc vert isolé au milieu de l'aplat grenat (une seule case après réduction).
  for (let y = 8; y < 12; y += 1) for (let x = 8; x < 12; x += 1) put(x, y, [40, 180, 60]);
  return data;
}

test("réduction : chaque case prend la moyenne de ses pixels, en lumière linéaire", () => {
  const w = 8, h = 4;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) { const o = i * 4; const dark = i % 2 === 0; data[o] = dark ? 0 : 255; data[o + 1] = dark ? 0 : 255; data[o + 2] = dark ? 0 : 255; data[o + 3] = 255; }
  const { rgb } = averageCells(data, w, h, 4, 2);
  // Moyenne de noir et blanc en lumière linéaire = 50 % de luminance = sRGB 188, pas 128.
  assert.equal(rgb[0], 188);
  assert.equal(rgb[1], 188);
});

test("tri des fils : quatre aplats → trois fils DMC et un coin de toile nue, confetti nettoyé et compté", () => {
  const w = 80, h = 80;
  const result = photoGrid(synthetic(w, h), w, h, { width: 20, maxColors: 10, dropWhite: true, confetti: true, file: "essai.png" });
  assert.ok(!("error" in result), "error" in result ? result.error : "");
  if ("error" in result) return;
  assert.equal(result.grid.width, 20);
  assert.equal(result.grid.height, 20);
  assert.equal(result.grid.kind, "photo");
  assert.equal(result.blank, 100, "le quart blanc est laissé nu");
  assert.equal(result.confettiRemoved, 1, "le confetti vert isolé est remplacé");
  assert.equal(result.grid.colors.length, 3);
  assert.equal(result.colors.length, 3);
  for (const line of result.colors) {
    assert.match(line.threadHex, /^#[0-9a-f]{6}$/i);
    assert.match(line.photoHex, /^#[0-9a-f]{6}$/i);
    assert.ok(line.deltaE >= 0 && line.deltaE < 15, `ΔE plausible pour ${line.code} : ${line.deltaE}`);
    assert.equal(threadScreenColor(line.code)?.hex, line.threadHex, "la couleur d'écran est bien celle du nuancier DMC");
  }
  assert.equal(result.colors[0].count, 100, "le fil le plus présent couvre un quart (confetti compris)");
});

test("palette ramenée au nombre de fils demandé, et confettis conservés si on le demande", () => {
  const w = 80, h = 80;
  const two = photoGrid(synthetic(w, h), w, h, { width: 20, maxColors: 2, dropWhite: true, confetti: false, file: "essai.png" });
  assert.ok(!("error" in two));
  if ("error" in two) return;
  assert.equal(two.grid.colors.length, 2);
  assert.ok(two.threadsBeforeReduction >= 3);
  assert.equal(two.confettiRemoved, 0);
});

test("l'ouvrage photo est un StitchWork valide, voyage en projet v3 et porte un titre honnête", () => {
  const w = 60, h = 40;
  const result = photoGrid(synthetic(w, h), w, h, { width: 30, maxColors: 8, dropWhite: false, confetti: true, file: "chat-roux.jpg" });
  assert.ok(!("error" in result));
  if ("error" in result) return;
  const outcome = fromImport(result.grid);
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.error);
  if (!outcome.ok) return;
  assert.equal(outcome.work.origin.kind, "photo");
  assert.equal(outcome.work.height, 20);
  assert.match(workTitle(outcome.work), /^Photo chat-roux/);
  const project = buildProject(outcome.work, emptyProgress(outcome.work));
  assert.equal(project.version === 3 && project.origin, "photo");
  const back = importProject(JSON.parse(JSON.stringify(project)));
  assert.equal(back.ok && back.work.fingerprint, outcome.work.fingerprint);
});

test("refus clairs : image vide, image entièrement blanche", () => {
  assert.ok("error" in photoGrid(new Uint8ClampedArray(0), 0, 0, { width: 20, maxColors: 5, dropWhite: true, confetti: true, file: "x" }));
  const white = new Uint8ClampedArray(16 * 16 * 4).fill(255);
  const result = photoGrid(white, 16, 16, { width: 20, maxColors: 5, dropWhite: true, confetti: true, file: "blanc.png" });
  assert.ok("error" in result && /vide|blanche/.test(result.error));
});

/* ---------- Préparation : rotation, miroir, cadrage, réglages, retrait de fond ---------- */

const PREP_BASE = { width: 20, maxColors: 8, dropWhite: false, confetti: false, file: "2x2" };

function prepared(data: Uint8ClampedArray, w: number, h: number, opts: Partial<PhotoOptions>): PreparedSource {
  const out = prepareSource(data, w, h, { ...PREP_BASE, ...opts });
  if ("error" in out) throw new Error(out.error);
  return out;
}

function pixelAt(source: PreparedSource, x: number, y: number) {
  const o = (y * source.width + x) * 4;
  return `${source.data[o]},${source.data[o + 1]},${source.data[o + 2]}`;
}

test("préparation : quarts de tour et miroir, pixel près", () => {
  // [Rouge Vert / Bleu Jaune]
  const data = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ]);
  // Un quart de tour horaire donne [Bleu Rouge / Jaune Vert].
  const one = prepared(data, 2, 2, { rotate: 1 });
  assert.equal(one.width, 2); assert.equal(one.height, 2);
  assert.equal(pixelAt(one, 0, 0), "0,0,255");
  assert.equal(pixelAt(one, 1, 0), "255,0,0");
  assert.equal(pixelAt(one, 0, 1), "255,255,0");
  assert.equal(pixelAt(one, 1, 1), "0,255,0");
  // Deux quarts : [Jaune Bleu / Vert Rouge].
  const two = prepared(data, 2, 2, { rotate: 2 });
  assert.equal(pixelAt(two, 0, 0), "255,255,0");
  assert.equal(pixelAt(two, 1, 1), "255,0,0");
  // Miroir seul : [Vert Rouge / Jaune Bleu].
  const mirrored = prepared(data, 2, 2, { mirror: true });
  assert.equal(pixelAt(mirrored, 0, 0), "0,255,0");
  assert.equal(pixelAt(mirrored, 1, 0), "255,0,0");
  assert.equal(pixelAt(mirrored, 1, 1), "0,0,255");
});

test("préparation : le cadrage carré suit les décalages, à gauche comme à droite", () => {
  // 4×2 : moitié gauche rouge, moitié droite bleue.
  const wide = new Uint8ClampedArray(4 * 2 * 4);
  for (let i = 0; i < 8; i += 1) {
    const blue = i % 4 >= 2;
    wide[i * 4] = blue ? 30 : 220;
    wide[i * 4 + 1] = blue ? 60 : 40;
    wide[i * 4 + 2] = blue ? 200 : 50;
    wide[i * 4 + 3] = 255;
  }
  const left = prepared(wide, 4, 2, { format: "square", offsetX: -100 });
  const right = prepared(wide, 4, 2, { format: "square", offsetX: 100 });
  assert.equal(left.width, 2); assert.equal(left.height, 2);
  assert.equal(pixelAt(left, 0, 0), "220,40,50");
  assert.equal(pixelAt(right, 0, 0), "30,60,200");
});

test("préparation : saturation à zéro donne les gris, la luminosité relève les noirs", () => {
  const red = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  const gray = prepared(red, 2, 2, { saturation: 0 });
  // 255 × 0,299 ≈ 76 : les trois composantes deviennent égales.
  assert.equal(gray.data[0], 76);
  assert.equal(gray.data[1], gray.data[0]);
  assert.equal(gray.data[2], gray.data[0]);
  const black = new Uint8ClampedArray(16);
  for (let i = 3; i < 16; i += 4) black[i] = 255;
  const lit = prepared(black, 2, 2, { brightness: 60 });
  assert.equal(lit.data[0], 126);
  assert.equal(lit.data[1], 126);
});

test("préparation : le retrait de fond vide les bords et garde le sujet", () => {
  const data = new Uint8ClampedArray(3 * 3 * 4);
  for (let i = 0; i < 9; i += 1) {
    const center = i === 4;
    data[i * 4] = center ? 200 : 250;
    data[i * 4 + 1] = center ? 30 : 250;
    data[i * 4 + 2] = center ? 40 : 250;
    data[i * 4 + 3] = 255;
  }
  const out = prepared(data, 3, 3, { removeBg: true, tolerance: 15 });
  assert.equal(out.bgPixels, 8);
  assert.equal(out.data[(1 * 3 + 1) * 4 + 3], 255, "le centre rouge est conservé");
  assert.equal(out.data[3], 0, "le coin blanc est retiré");
});

test("normalisation : les valeurs hors bornes sont ramenées, les défauts sont neutres", () => {
  const settings = normalizePhotoOptions({
    width: 999, maxColors: 0, dropWhite: true, confetti: true, file: "x",
    contrast: 1000, brightness: -999, saturation: 500, tolerance: 0,
    rotate: 5, format: "zig" as unknown as "full", offsetX: 300,
    dither: true, removeBg: true, mirror: true,
  });
  assert.equal(settings.width, 240);
  assert.equal(settings.maxColors, 2);
  assert.equal(settings.confetti, 2);
  assert.equal(settings.contrast, 200);
  assert.equal(settings.brightness, -60);
  assert.equal(settings.saturation, 200);
  assert.equal(settings.tolerance, 1);
  assert.equal(settings.rotate, 1);
  assert.equal(settings.format, "full");
  assert.equal(settings.offsetX, 100);
  const neutral = normalizePhotoOptions({ width: 80, maxColors: 12, dropWhite: true, confetti: 2, file: "x" });
  assert.equal(neutral.contrast, 100);
  assert.equal(neutral.brightness, 0);
  assert.equal(neutral.saturation, 100);
  assert.equal(neutral.dither, false);
  assert.equal(neutral.removeBg, false);
  assert.equal(neutral.format, "full");
  assert.equal(neutral.rotate, 0);
  assert.equal(neutral.mirror, false);
});

test("format rond : grille carrée, coins à la toile nue, centre brodé", () => {
  const w = 40, h = 40;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) { data[i * 4] = 210; data[i * 4 + 1] = 40; data[i * 4 + 2] = 60; data[i * 4 + 3] = 255; }
  const result = photoGrid(data, w, h, { width: 20, maxColors: 4, dropWhite: false, confetti: 0, file: "disque.png", format: "round" });
  assert.ok(!("error" in result), "error" in result ? result.error : "");
  if ("error" in result) return;
  assert.equal(result.grid.width, 20);
  assert.equal(result.grid.height, 20);
  assert.equal(result.grid.cells[0], -1, "coin haut gauche nu");
  assert.equal(result.grid.cells[19], -1, "coin haut droit nu");
  assert.equal(result.grid.cells[380], -1, "coin bas gauche nu");
  assert.equal(result.grid.cells[399], -1, "coin bas droit nu");
  assert.ok(result.grid.cells[10 * 20 + 10] >= 0, "le centre est brodé");
  let kept = 0;
  for (const value of result.grid.cells) if (value >= 0) kept += 1;
  assert.equal(result.blank, 400 - kept);
  assert.equal(result.colors.length, 1);
});

test("format carré avec décalage : le cadrage choisit la moitié voulue", () => {
  const w = 60, h = 30;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const o = (y * w + x) * 4;
    const left = x < w / 2;
    data[o] = left ? 220 : 30; data[o + 1] = left ? 40 : 60; data[o + 2] = left ? 50 : 200; data[o + 3] = 255;
  }
  const at = (offsetX: number) => photoGrid(data, w, h, { width: 20, maxColors: 4, dropWhite: false, confetti: 0, file: "c.png", format: "square", offsetX });
  const left = at(-100), right = at(100);
  assert.ok(!("error" in left) && !("error" in right));
  if ("error" in left || "error" in right) return;
  assert.equal(left.grid.width, 20);
  assert.equal(left.grid.height, 20);
  assert.equal(left.grid.colors.length, 1);
  assert.equal(right.grid.colors.length, 1);
  assert.notEqual(left.grid.colors[0].code, right.grid.colors[0].code);
});

test("retrait de fond : la bordure blanche disparaît, le motif reste brodé", () => {
  const w = 40, h = 40;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const o = (y * w + x) * 4;
    const center = x >= 10 && x < 30 && y >= 10 && y < 30;
    data[o] = center ? 210 : 252; data[o + 1] = center ? 40 : 252; data[o + 2] = center ? 60 : 252; data[o + 3] = 255;
  }
  const result = photoGrid(data, w, h, { width: 20, maxColors: 4, dropWhite: false, confetti: 0, file: "fond.png", removeBg: true, tolerance: 15 });
  assert.ok(!("error" in result), "error" in result ? result.error : "");
  if ("error" in result) return;
  assert.equal(result.bgPixels, 1200, "les 1 200 pixels blancs de la bordure sont retirés");
  assert.equal(result.blank, 300, "les 300 cases de la bordure restent à la toile nue");
  assert.equal(result.grid.colors.length, 1, "un seul fil pour le motif rouge");
});

test("tramage des dégradés : le passage entre les deux fils est semé, pas net", () => {
  const w = 32, h = 2;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const o = (y * w + x) * 4;
    const v = x * 8;
    data[o] = v; data[o + 1] = v; data[o + 2] = v; data[o + 3] = 255;
  }
  const flat = photoGrid(data, w, h, { width: 32, maxColors: 2, dropWhite: false, confetti: 0, file: "g.png" });
  const dithered = photoGrid(data, w, h, { width: 32, maxColors: 2, dropWhite: false, confetti: 0, file: "g.png", dither: true });
  assert.ok(!("error" in flat) && !("error" in dithered));
  if ("error" in flat || "error" in dithered) return;
  assert.equal(flat.grid.colors.length, 2);
  assert.equal(dithered.grid.colors.length, 2);
  assert.equal(flat.blank, 0);
  assert.equal(dithered.blank, 0);
  let differences = 0;
  for (let i = 0; i < flat.grid.cells.length; i += 1) if (flat.grid.cells[i] !== dithered.grid.cells[i]) differences += 1;
  assert.ok(differences > 0, "le tramage modifie le passage entre les deux fils");
  let mixed = 0;
  for (let x = 0; x < w; x += 1) if (dithered.grid.cells[x] !== dithered.grid.cells[w + x]) mixed += 1;
  assert.ok(mixed > 0, "les colonnes du passage mélangent les deux fils");
});

console.log(`\n${checks} tests d'import photo réussis.`);
