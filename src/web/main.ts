// Browser UI around the fitting pipeline: a desk character (the goose, the
// sea otter or the bear) with its magnet points, an accessory placed at one of them,
// Fit, export. Plus the magnet-hole tool and the slide-in-magnet print.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Manifold as ManifoldT } from 'manifold-3d';
import { parseStl, serializeStl, type IndexedMesh } from '../stl.ts';
import { DEFAULT_PROFILE, axesFrom, freeMatrix, pocketSize, fitAccessory, frameAt, fromManifold, fromManifoldTagged, handleCounts, handlesIn, manifold, placementMatrix, release, spinToward, standFrame, surfaceUp, toManifold, toManifoldTagged, type FitProfile, type FitResult, type Placement } from '../fit.ts';
import { loadModel } from '../load-model.ts';
import { DEFAULT_PREPARE, holdsMagnet, prepareAccessory, type Crop, type PrepareOptions, type Prepared, type Side } from '../prepare.ts';
import { buildFlat, cssColor, DEFAULT_FLAT, svgDesign, type FlatDesign, type FlatOptions } from '../flat.ts';
import { bounds, type Contour, type RGB } from '../vendor/contour.ts';
import { decodeImage, type Raster } from '../vendor/trace.ts';
import { parseSvg } from '../vendor/svg.ts';
import { DEFAULT_IMAGE_SETTINGS, hex, prepareImage, traceWith, tracedPreview, type ImageSettings } from './prepare-image.ts';
import { bytesJson, historyPath, isDesktop, jsonBytes, libraryStore, newId, pushVersion, safeName, saveExport, saveExports, type BuildMeta, type BuildVersion } from './library-store.ts';
import { canvasPng, LibraryView } from './library-view.ts';
import { openSettings } from './settings-view.ts';
import { decodePart, encodePart } from '../part-file.ts';
import { PaintModel } from '../paint-model.ts';
import { billOf, faceMatrix, fitFace, type Bill, type FaceKind, type FacePlacement } from '../face.ts';
import { DEFAULT_NECK, fitOnNeck, makeNeckBand, SLOT_SKIN, type NeckBand, type NeckOptions } from '../neck.ts';
import { contourGarment, wrapGarment, cavityProfile, wrapFrame, trimGarment, halvesOfMesh, meshOfHalves, splitCut, splitGarment, cutPoint, DEFAULT_GARMENT, type Cavity, type CutKit, type GarmentOptions, type SplitCut, type SplitPlane, type WrapOptions } from '../clothing.ts';
import { createCutView } from './cut-view.ts';
import { naturalFit, naturalFrame, naturalGrab, type NaturalHandle, type NaturalOptions } from '../natural-fit.ts';
import { expandRuns, type GooseColors } from '../goose-colors.ts';
import { addMagnetHole } from '../hole.ts';
import type { MagnetVoid } from '../voids.ts';
import { write3mf, write3mfBuild, write3mfParts, zipStore, type BuildObject, type Material } from '../threemf-write.ts';
import { parse3mf, type Part } from '../threemf-parse.ts';
import { buildSlots, layoutBuild, type SlotsBuild } from '../slots-build.ts';
import { DEFAULT_SLOTS, type SlotOptions } from '../slots.ts';
import { characterPaint, layoutCharacter, type CharacterSlotsBuild } from '../desk-character.ts';
import { buildSlideIn, slideInCharacter } from '../slide-in-characters.ts';
import { characterOf, CHARACTERS, type Character } from '../characters.ts';
import { splitByMaterial } from '../split-colours.ts';
import { besidePoint, placeAsIs, PREFITTED, PREFITTED_SPIN } from '../prefitted.ts';
import { PaintState } from './paint.ts';
import { faceIdMap } from './pick.ts';
import { insidePolygon } from '../paint-fill.ts';
import type { StampView } from '../paint-model.ts';
import { contactColour, contactLevels, spreadNear, surfaceDistances, touchingArea, triangleGrid, type ContactLevels } from '../contact.ts';
import type { ContactAnswer, ContactJob } from './contact-worker.ts';

type V3 = [number, number, number];
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- number boxes: the arrows nudge by 0.1, typing takes down to 0.01 ----------
// (the step in the markup is overridden here; counts such as ribs or buttons stay whole numbers). A box's min and max in
// the markup hold for typed and pasted values too: sizes, depths and clearances cannot go below zero (or their floor),
// and only slides, spins, tilts and angles take negatives
const NUDGE = 0.1, FINE = 0.01;
const COUNTS = new Set(['cloth-buttons', 'cloth-fabric-pitch', 'cloth-smooth', 'cloth-smooth-model', 'cloth-split-magnets', 'pocket-rib-count']);
/** A value to two places, without float dust (2.1300000001 → "2.13"). */
const fine = (v: number) => String(Number((Math.round(v / FINE) * FINE).toFixed(2)));
function setupNumberBoxes() {
  for (const box of document.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
    const count = COUNTS.has(box.id);
    if (!count) box.step = String(NUDGE);
    // no minus sign where the box cannot go below zero
    box.addEventListener('keydown', (e) => { if (e.key === '-' && box.min !== '' && Number(box.min) >= 0) e.preventDefault(); });
    // first in line, so every other handler reads the rounded, clamped value
    box.addEventListener('change', () => {
      if (box.value === '' || !Number.isFinite(Number(box.value))) {
        // typed text the box cannot read (a lone minus, say) reads as empty: back to the floor where a box needs a value
        if (box.value === '' && box.validity.badInput && box.min !== '' && !box.placeholder) box.value = box.min;
        return;
      }
      let v = Number(box.value);
      if (box.min !== '') v = Math.max(Number(box.min), v);
      if (box.max !== '') v = Math.min(Number(box.max), v);
      box.value = count ? String(Math.round(v)) : fine(v);
    });
  }
}
setupNumberBoxes();
/** A box's value held to its min and max, for previews that follow each keystroke before the box is clamped on change; NaN when empty. */
function boxNumber(id: string): number {
  const box = $<HTMLInputElement>(id);
  if (box.value === '') return NaN;
  let v = Number(box.value);
  if (box.min !== '') v = Math.max(Number(box.min), v);
  if (box.max !== '') v = Math.min(Number(box.max), v);
  return v;
}

// ---------- sliders with a number box ----------
/**
 * Every range input with an `<id>-num` number box: the two follow each other, and a typed value fires the range's
 * input handlers. The range holds the typed value to 0.01; dragging it or its arrow keys move in its own step.
 */
function pairSliders() {
  for (const range of document.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
    const snap = Number(range.step) || 1;
    range.step = String(FINE);
    range.addEventListener('input', (e) => {
      // a drag lands on the slider's own steps; values set from code or the number box stay as given
      if (e.isTrusted) range.value = fine(Math.round(Number(range.value) / snap) * snap);
    });
    range.addEventListener('keydown', (e) => {
      const dir = { ArrowUp: 1, ArrowRight: 1, PageUp: 10, ArrowDown: -1, ArrowLeft: -1, PageDown: -10 }[e.key];
      if (!dir) return;
      e.preventDefault();
      const v = Math.max(Number(range.min), Math.min(Number(range.max), Number(range.value) + dir * snap));
      range.value = fine(v);
      range.dispatchEvent(new Event('input', { bubbles: true }));
      range.dispatchEvent(new Event('change', { bubbles: true }));
    });
    fillRange(range);
    range.addEventListener('input', () => fillRange(range));
    const num = document.getElementById(`${range.id}-num`) as HTMLInputElement | null;
    if (!num) continue;
    num.value = range.value;
    range.addEventListener('input', () => { num.value = range.value; });
    num.addEventListener('change', () => {
      const v = Math.max(Number(range.min), Math.min(Number(range.max), Number(num.value) || 0));
      range.value = String(v);
      num.value = String(v);
      fillRange(range);
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
}
/** The coloured part of a range's track, up to its value. */
function fillRange(r: HTMLInputElement) {
  const min = Number(r.min) || 0, max = Number(r.max) || 100;
  r.style.setProperty('--fill', `${((Number(r.value) - min) / (max - min || 1)) * 100}%`);
}
/** Copies a range's value into its number box (and its track) after the range was set from code. */
function syncSlider(id: string) {
  const range = $<HTMLInputElement>(id);
  fillRange(range);
  const num = document.getElementById(`${id}-num`) as HTMLInputElement | null;
  if (num) num.value = range.value;
}
pairSliders();

// ---------- scene ----------
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 1, 2000);
camera.up.set(0, 0, 1);
camera.position.set(-180, -260, 220);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(115, 140, 90);
scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.2));
const key = new THREE.DirectionalLight(0xffffff, 1.4);
key.position.set(-1, -2, 3);
scene.add(key);
const fill = new THREE.DirectionalLight(0xffffff, 0.5);
fill.position.set(2, 1, -1);
scene.add(fill);
let grid = new THREE.GridHelper(300, 30);

// ---------- theme: light or dark, as the system says until chosen, and remembered ----------
const THEME_KEY = 'gusgus.theme';
function storedTheme(): string | null { try { return localStorage.getItem(THEME_KEY); } catch { return null; } }
function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme;
  const css = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  scene.background = new THREE.Color(token('--bg', theme === 'dark' ? '#0f1114' : '#f6f7f9'));
  const visible = grid.visible;
  scene.remove(grid);
  grid.geometry.dispose();
  grid = new THREE.GridHelper(300, 30, new THREE.Color(token('--line-strong', '#cdd2d9')), new THREE.Color(token('--line', '#e2e5ea')));
  grid.rotation.x = Math.PI / 2;
  grid.position.set(115, 128, 0);
  grid.visible = visible;
  scene.add(grid);
  $('theme').title = theme === 'dark' ? 'Dark; click for light' : 'Light; click for dark';
}
applyTheme((storedTheme() as 'light' | 'dark' | null) ?? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, next); } catch { /* the choice lasts this visit only */ }
  applyTheme(next);
};

// the canvas fills the view (CSS sizes it); the drawing buffer follows the view's size, so nothing overflows or scrolls
function resize() {
  const w = Math.max(1, view.clientWidth), h = Math.max(1, view.clientHeight);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(() => { resize(); idMap = null; drawOverlay(); }).observe(view);
resize();
/** work done before each frame is drawn (the knobs of a cut follow the view) */
let eachFrame: (() => void) | null = null;
renderer.setAnimationLoop(() => { controls.update(); eachFrame?.(); renderer.render(scene, camera); });

function toGeometry(mesh: IndexedMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.triangles, 1));
  g.computeVertexNormals();
  return g;
}

const gooseMaterial = new THREE.MeshStandardMaterial({ color: 0xe9dcc3, roughness: 0.85, flatShading: false });
const accessoryMaterial = new THREE.MeshStandardMaterial({ color: 0x6fb1ff, roughness: 0.6, transparent: true, opacity: 0.75 });
const fittedMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
/** for the faces painted in part, whole, just behind their leaves (see PaintState.backing) */
const backingMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
const accessoryColouredMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, transparent: true, opacity: 0.85 });

// ---------- state ----------
let gooseMesh: IndexedMesh;
let gooseManifold: ManifoldT;
let gooseObject: THREE.Mesh;
let profile: FitProfile;
let accessoryMesh: IndexedMesh | null = null;
let accessoryManifold: ManifoldT | null = null;
let accessoryObject: THREE.Mesh | null = null;
// the accessory hangs in a pivot at the magnet point: the pivot carries the frame and the tilt/spin, the mesh only the slide.
// For a free placement (the model moved and turned on its own, apart from its plug) the pivot hangs in two groups more:
// freeFrame at the model's middle, in the character's axes, carrying the move, and freeTurn in it carrying the turn
const accessoryRoot = new THREE.Group();
const freeFrame = new THREE.Group();
const freeTurn = new THREE.Group();
const accessoryPivot = new THREE.Group();
accessoryRoot.add(freeFrame); freeFrame.add(freeTurn); freeTurn.add(accessoryPivot);
/** the model on its own and the plug or puck that holds its magnet, apart (the mount stays on the magnet when the model moves) */
let accessoryBody: ManifoldT | null = null;
let accessoryMount: ManifoldT | null = null;
/** the middle of the model's box in its own frame: what it turns about */
let bodyCentre: V3 = [0, 0, 0];
const plugMaterial = new THREE.MeshStandardMaterial({ color: 0xa855f7, roughness: 0.5, transparent: true, opacity: 0.85 });
let plugObject: THREE.Mesh | null = null;
let fittedObject: THREE.Mesh | null = null;
let fitted: FitResult | null = null;
// ---------- the crop: a cut across a loaded model, made in prepare before the plug, puck or fill ----------
// the view shows the cut as a blue sheet on the model with an arrow to drag it, and the part cut away in red
/** the crop the model was last prepared with, its plane in the prepared frame, and the loaded model → prepared frame */
let lastCrop: { crop: Crop; plane: NonNullable<Prepared['crop']>; transform: number[] } | null = null;
renderer.localClippingEnabled = true;
const cropClip = new THREE.Plane();
const cropAwayMaterial = new THREE.MeshStandardMaterial({ color: 0xff5a4f, roughness: 0.7, transparent: true, opacity: 0.4, depthWrite: false, clippingPlanes: [cropClip], side: THREE.DoubleSide });
const cropSheet = new THREE.Group();
{
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x1d7bff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(x, y, 0))), new THREE.LineBasicMaterial({ color: 0x1d7bff }));
  sheet.name = 'sheet'; edge.name = 'edge';
  cropSheet.add(sheet, edge);
}
let cropAway: THREE.Mesh | null = null;
let cropAwayOf: ManifoldT | null = null;
const cropGizmo = new TransformControls(camera, renderer.domElement);
cropGizmo.setMode('translate');
cropGizmo.setSpace('local');
cropGizmo.showX = cropGizmo.showY = false; // only along the sheet's normal
cropGizmo.setSize(0.8);
scene.add(cropGizmo.getHelper());

let activePoint = '';
// the goose's colours: one material per filament, tracked through booleans as Manifold runs
let gooseMaterials: Material[] = [{ name: 'Goose', color: '#e9dcc3' }];
let gooseFaceMaterial: Uint8Array | null = null;
let gooseFirstID = 0;
let gooseFallback = 0;
/** the desk character in the view; the goose* names above hold whichever it is */
let character: Character = CHARACTERS.goose;
// the loaded model before preparation, and how it is prepared
let rawModel: ManifoldT | null = null;
/** the generated base and the decoration loaded for it (the Base panel) */
let baseManifold: ManifoldT | null = null;
let decorationManifold: ManifoldT | null = null;
let rawName = '';
// the loaded model's own colours (a 3MF's filament slots and paint), tracked through booleans as Manifold runs
let modelTags: { firstID: number; count: number; fallback: number } | null = null;
const prep: PrepareOptions = { ...DEFAULT_PREPARE };
/** where the prepare puck goes once it has been moved by hand, in the model's frame */
let puckAt: [number, number] | undefined;
/** where the last prepare put the puck, in the model's frame */
let preparedPuckAt: [number, number] | null = null;
// a flat accessory made from a picture: the traced design, and where its mount was moved to
let flatDesign: FlatDesign | null = null;
let flatName = '';
let flatMountAt: [number, number] | undefined;
let flatResult: Awaited<ReturnType<typeof buildFlat>> | null = null;
// the neck band, when the neck is the chosen position
let neckBand: NeckBand | null = null;
let neckKey = '';
let bandObject: THREE.Mesh | null = null;
const bandMaterial = new THREE.MeshStandardMaterial({ color: 0xf2b84b, roughness: 0.6, transparent: true, opacity: 0.9 });
/** the band the fitted accessory was fitted to, exported with it as its own part */
let fittedBand: ManifoldT | null = null;
let moveMode = false;
const markers = new THREE.Group();
scene.add(markers);
let pick: { point: V3; normal: V3 } | null = null;
let pickMarker: THREE.Object3D | null = null;

const status = (s: string) => { $('status').textContent = s; $('library-status').textContent = s; };

const CHARACTER_KEY = 'gus-gus-goose.character';
function storedCharacter(): string | null { try { return localStorage.getItem(CHARACTER_KEY); } catch { return null; } }

async function init() {
  await loadCharacter(storedCharacter() ?? 'goose');
}

let characterSerial = 0;
/** the character whose solid, colours and points are all in place ('' while one loads) */
let characterReady = '';
/**
 * Loads a desk character: its solid, colours and magnet points. Whatever was
 * fitted to the last one, its positions and its slide-in build go; a loaded
 * accessory or picture stays and is made again for the new first position.
 */
async function loadCharacter(id: string) {
  const c = characterOf(id);
  const serial = ++characterSerial;
  status(`Loading the ${c.word}…`);
  const base = import.meta.env.BASE_URL;
  const [stl, prof, colors] = await Promise.all([
    fetch(base + c.files.stl).then((r) => { if (!r.ok) throw new Error(`${c.files.stl} is not served`); return r.arrayBuffer(); }),
    fetch(base + c.files.profile).then((r) => (r.ok ? r.json() : { ...DEFAULT_PROFILE, points: {} })),
    fetch(base + c.files.colors).then((r) => (r.ok ? (r.json() as Promise<GooseColors>) : null)).catch(() => null),
  ]);
  if (serial !== characterSerial) return;
  characterReady = '';
  const switching = !!gooseObject;
  if (switching) clearFitted();
  character = c;
  try { localStorage.setItem(CHARACTER_KEY, c.id); } catch { /* the choice is only a convenience */ }
  gooseMesh = parseStl(stl);
  profile = prof;
  gooseMaterials = [{ name: c.name, color: '#e9dcc3' }];
  gooseFaceMaterial = null;
  gooseFallback = 0;
  if (colors && colors.materials.length) {
    gooseMaterials = colors.materials.map((m) => ({ ...m }));
    gooseFaceMaterial = expandRuns(colors, gooseMesh.triangles.length / 3);
    // the fallback for faces a cut creates: the material with the most faces
    const counts = new Array<number>(gooseMaterials.length).fill(0);
    for (const m of gooseFaceMaterial) counts[m]++;
    gooseFallback = counts.indexOf(Math.max(...counts));
  }
  setGoose(gooseMesh, gooseFaceMaterial);
  if (!gooseFaceMaterial) $('goose-colours-section').classList.add('hidden');
  renderGooseColours();
  status('Starting geometry engine…');
  const { Manifold } = await manifold();
  const former = gooseManifold;
  if (gooseFaceMaterial) {
    gooseFirstID = Manifold.reserveIDs(gooseMaterials.length);
    gooseManifold = await toManifoldTagged(gooseMesh, gooseFaceMaterial, gooseFirstID);
  } else {
    gooseManifold = await toManifold(gooseMesh);
  }
  retire(former); // the character shown before
  applyCharacterUi();
  // the positions belong to the character: start again from its first one
  neckBand = null; neckKey = '';
  if (bandObject) bandObject.visible = false;
  resetSlots();
  billCache = null;
  if (!profile.points[activePoint] && !(activePoint === 'neck' && c.clothing) && activePoint !== PREFITTED && !(isFace(activePoint) && bill())) activePoint = '';
  positions.clear();
  if (activePoint) restorePosition();
  renderPoints();
  if (switching) {
    // a point picked for a hole was on the last character
    pick = null;
    if (pickMarker) { scene.remove(pickMarker); pickMarker = null; }
    $<HTMLButtonElement>('cut-hole').disabled = true;
    if (tab === 'paint') setTab('accessory');
    if (flatDesign) buildFlatNow(); else if (rawModel) applyPrepare(); else updatePreview();
    if (tab === 'goose') void buildSlotsNow();
    frameView();
  }
  characterReady = c.id;
  status(`${c.name} loaded: ${(gooseMesh.triangles.length / 3).toLocaleString()} triangles, ${Object.keys(profile.points).length} magnet points.`);
}

/** Says the character's name wherever the panel names it, and shows what only applies to it. */
function applyCharacterUi() {
  const c = character;
  const cap = c.word[0].toUpperCase() + c.word.slice(1);
  for (const el of document.querySelectorAll<HTMLElement>('.cw')) el.textContent = el.classList.contains('cap') ? cap : c.word;
  for (const el of document.querySelectorAll<HTMLElement>('[data-character]')) el.classList.toggle('hidden', el.dataset.character !== c.id);
  $('subtitle').textContent = c.clothing ? `fit, dress and paint the desk ${c.word}` : `fit and paint accessories for the desk ${c.word}`;
  const printTab = $('print-tab-button');
  printTab.textContent = cap;
  printTab.title = `The ${c.word} printed without pauses: magnets slide in after printing`;
  const cloth = $<HTMLButtonElement>('clothing-tab-button');
  cloth.disabled = !c.clothing;
  cloth.title = c.clothing ? '' : `Clothing and the neck band are shaped for the goose's long neck; the ${c.word} takes accessories on its magnets`;
  $('focus').textContent = focus ? `Show ${c.word}` : `Hide ${c.word}`;
  $<HTMLSelectElement>('character').value = c.id;
  $('slots-version-note').textContent = slotVersionNote();
  $('slots-build-step').textContent = c.id === 'goose' ? '4' : '3';
  if (tab === 'clothing' && !c.clothing) setTab('accessory');
}
$<HTMLSelectElement>('character').onchange = () => {
  const id = $<HTMLSelectElement>('character').value;
  if (id !== character.id) loadCharacter(id).catch((e) => status(`Failed to load the ${characterOf(id).word}: ${(e as Error).message}`));
};

function setGoose(mesh: IndexedMesh, faceMaterial: Uint8Array | null = null) {
  gooseMesh = mesh;
  gooseFaceMaterial = faceMaterial;
  if (gooseObject) { scene.remove(gooseObject); gooseObject.geometry.dispose(); }
  gooseObject = faceMaterial
    ? new THREE.Mesh(colouredGeometry(mesh, faceMaterial, gooseMaterials), gooseColouredMaterial)
    : new THREE.Mesh(toGeometry(mesh), gooseMaterial);
  scene.add(gooseObject);
  applyContact();
}

const gooseColouredMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });

/** Non-indexed geometry with smooth normals and one colour per face. */
function colouredGeometry(mesh: IndexedMesh, faceMaterial: Uint8Array, materials: Material[]): THREE.BufferGeometry {
  const indexed = toGeometry(mesh); // smooth vertex normals
  const normals = indexed.getAttribute('normal') as THREE.BufferAttribute;
  const n = mesh.triangles.length / 3;
  const pos = new Float32Array(n * 9), nor = new Float32Array(n * 9), col = new Float32Array(n * 9);
  const rgb = materials.map((m) => new THREE.Color(m.color));
  for (let i = 0; i < mesh.triangles.length; i++) {
    const v = mesh.triangles[i] * 3;
    pos[i * 3] = mesh.positions[v]; pos[i * 3 + 1] = mesh.positions[v + 1]; pos[i * 3 + 2] = mesh.positions[v + 2];
    nor[i * 3] = normals.getX(mesh.triangles[i]); nor[i * 3 + 1] = normals.getY(mesh.triangles[i]); nor[i * 3 + 2] = normals.getZ(mesh.triangles[i]);
    const c = rgb[faceMaterial[(i / 3) | 0]] ?? rgb[0];
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  indexed.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Colour pickers for the goose's filaments; purely for the view. */
function renderGooseColours() {
  const el = $('goose-colours');
  el.innerHTML = '';
  if (!gooseFaceMaterial) return;
  $('goose-colours-section').classList.remove('hidden');
  gooseMaterials.forEach((m) => {
    const sw = document.createElement('label');
    sw.className = 'swatch';
    const color = document.createElement('input');
    color.type = 'color'; color.value = m.color;
    color.oninput = () => { m.color = color.value; if (gooseFaceMaterial) setGoose(gooseMesh, gooseFaceMaterial); };
    sw.append(color, document.createTextNode(m.name));
    el.appendChild(sw);
  });
}

// ---------- magnet points ----------
/** The point the accessory is placed on: a magnet void, or the front of the neck band. */
const currentPoint = (): MagnetVoid | undefined => (activePoint === 'neck' ? neckBand?.point : activePoint === PREFITTED ? prefittedPoint() : isFace(activePoint) ? profile.points.beak : profile.points[activePoint]);
/** A finished part's place: on the plate beside the character, clear of it however the part is spun. */
let characterBox: { mesh: IndexedMesh; box: { min: number[]; max: number[] } } | null = null;
let besideCache: { key: string; point: MagnetVoid } | null = null;
function prefittedPoint(): MagnetVoid | undefined {
  if (!gooseMesh) return undefined;
  if (characterBox?.mesh !== gooseMesh) {
    const p = gooseMesh.positions, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) { min[i % 3] = Math.min(min[i % 3], p[i]); max[i % 3] = Math.max(max[i % 3], p[i]); }
    characterBox = { mesh: gooseMesh, box: { min, max } };
  }
  const bb = accessoryManifold?.boundingBox() ?? null;
  // the same object for the same place, so what is cached per point (the surface tilt) stays put
  const key = JSON.stringify([characterBox.box, bb]);
  if (besideCache?.key !== key) besideCache = { key, point: besidePoint(characterBox.box, bb) };
  return besideCache.point;
}
/** The frame a placement stands in; a prefitted part keeps the turn it came with at a spin of 0. */
const pointFrame = (pt: MagnetVoid, sink: number, spin: number, up?: V3) => standFrame(pt, sink, activePoint === PREFITTED ? spin + PREFITTED_SPIN : spin, up);

// ---------- face pieces: a mask, a mustache or a beard on the bill's magnet ----------
const FACE_KINDS: FaceKind[] = ['mask', 'mustache', 'beard'];
const FACE_WORDS: Record<FaceKind, string> = {
  mask: 'over the bill, magnet underneath',
  mustache: 'on top of the bill, a band round it to the magnet',
  beard: 'hangs under the bill from its magnet',
};
const isFace = (name: string): name is FaceKind => (FACE_KINDS as string[]).includes(name);
let billCache: { mesh: IndexedMesh; bill: Bill | null } | null = null;
/** The character's bill, read from its colours round the beak magnet; null for a character without one. */
function bill(): Bill | null {
  const beak = profile?.points.beak;
  if (!beak || !gooseMesh || !gooseFaceMaterial) return null;
  if (billCache?.mesh !== gooseMesh) billCache = { mesh: gooseMesh, bill: billOf(gooseMesh, gooseFaceMaterial, beak) };
  return billCache.bill;
}
/** How a face piece is placed, from the panel. */
function facePlacement(): FacePlacement {
  const pl = placement();
  return {
    kind: activePoint as FaceKind,
    bill: $<HTMLSelectElement>('face-bill').value as FacePlacement['bill'],
    gap: Number($<HTMLInputElement>('face-gap').value) || 0,
    sink: pl.sink, spin: pl.spin, tilt: pl.tilt, offset: pl.offset,
    holder: $<HTMLSelectElement>('face-holder').value as FacePlacement['holder'],
    pocket: pl.pocket,
  };
}
/** The radius of the magnet holder's pocket at the bill, from the pocket settings. */
function faceHolderRadius(): number {
  const pt = profile.points.beak;
  return pt ? pocketSize(pt, profile, placement().pocket ?? {}).radius : 4;
}
/** Shows the face panel's controls for the piece at hand, and what they mean. */
function updateFacePanel() {
  const kind = isFace(activePoint) ? activePoint : null;
  $('face-panel').classList.toggle('hidden', !kind);
  $('sink-row').classList.toggle('hidden', kind === 'mask' || activePoint === PREFITTED); // a mask sits by its gap; a finished part is not sunk
  $('rings-hint').classList.toggle('hidden', !!kind);
  if (!kind) return;
  const covered = $<HTMLSelectElement>('face-bill').value === 'covered';
  $('face-bill-row').classList.toggle('hidden', kind !== 'mask');
  $('face-gap-row').classList.toggle('hidden', kind !== 'mask');
  $('face-gap-label').textContent = covered ? 'Gap in front of the tip' : 'Back in front of the face';
  $('face-holder-label').textContent = kind === 'mustache' ? 'Band round the bill' : 'Magnet holder';
  const holder = $<HTMLSelectElement>('face-holder');
  holder.options[0].textContent = kind === 'mustache' ? 'yes, with the magnet under the bill' : 'when the piece cannot hold it';
  holder.options[1].hidden = kind === 'mustache';
  if (kind === 'mustache' && holder.value === 'always') holder.value = 'auto';
  const facing = kind === 'mustache' ? '' : ` On the Prepare step, the side that meets the ${character.word} is its back: a model drawn facing you (front +Z, top +Y) goes on as it is, and one modelled standing (front −Y, top +Z) takes Back (+Y).`;
  $('face-about').textContent = (kind === 'mask'
    ? (covered
      ? 'The mask goes over the whole bill, its inside the gap in front of the tip, and slides on along the bill. Its back is cut round the bill and the face so nothing hooks; a holder under the bill takes the magnet when the mask has no room there.'
      : 'The front is cut out in the bill\'s shape so the mask slides over the bill and sits against the face; the gap moves it out from where the bill meets the face (negative presses it in). A holder under the bill takes the magnet.')
    : kind === 'mustache'
      ? 'The mustache rests on top of the bill and is carved to its shape; a band round the bill carries it down to the magnet underneath, and it slides on from the tip. Slide Y moves it along the bill (towards the head); sink presses it into the bill. On the Prepare step, the side that meets the goose is its underside; the model\'s top (+Y) points to the head.'
      : 'The beard hangs under the bill and goes up onto its magnet from below, carved so nothing hooks round the bill. A thin beard hangs just in front of a holder for the magnet; a thick one takes it in its top. Sink pushes it up into the bill.') + facing;
}
for (const id of ['face-bill', 'face-gap', 'face-holder']) $<HTMLInputElement>(id).onchange = () => { updateFacePanel(); clearFitted(); updatePreview(); };
function renderPoints() {
  markers.clear();
  const list = $('points');
  list.innerHTML = '';
  const select = $<HTMLSelectElement>('point');
  select.innerHTML = '';
  const neckLi = document.createElement('li');
  neckLi.innerHTML = '<b>neck</b>a press-fit band round the neck, no magnet';
  neckLi.classList.toggle('active', activePoint === 'neck');
  neckLi.onclick = () => choosePoint('neck');
  const neckOpt = document.createElement('option');
  neckOpt.value = 'neck'; neckOpt.textContent = 'neck (band)';
  const preLi = document.createElement('li');
  preLi.innerHTML = `<b>prefitted</b>already fitted: stands beside the ${character.word} as it is, to paint, recolour and save`;
  preLi.classList.toggle('active', activePoint === PREFITTED);
  preLi.onclick = () => choosePoint(PREFITTED);
  const preOpt = document.createElement('option');
  preOpt.value = PREFITTED; preOpt.textContent = `prefitted (beside the ${character.word})`;
  for (const [name, p] of Object.entries(profile.points)) {
    const li = document.createElement('li');
    const shape = p.shape === 'box' && p.size ? `${p.size[0].toFixed(1)} × ${p.size[1].toFixed(1)} block` : `${p.diameter.toFixed(1)} dia`;
    li.innerHTML = `<b>${name}</b>${shape} × ${p.depth.toFixed(1)} mm, ${p.mode ?? 'open'}${p.skin ? ` under ${p.skin.toFixed(1)} mm` : ''}`;
    li.classList.toggle('active', name === activePoint);
    li.onclick = () => choosePoint(name);
    list.appendChild(li);
    const opt = document.createElement('option');
    opt.value = name; opt.textContent = name;
    select.appendChild(opt);
    markers.add(marker(p, name === activePoint));
  }
  if (character.clothing) { list.appendChild(neckLi); select.appendChild(neckOpt); }
  if (bill()) for (const kind of FACE_KINDS) {
    const li = document.createElement('li');
    li.innerHTML = `<b>${kind}</b>${FACE_WORDS[kind]}`;
    li.classList.toggle('active', activePoint === kind);
    li.onclick = () => choosePoint(kind);
    list.appendChild(li);
    const opt = document.createElement('option');
    opt.value = kind; opt.textContent = `${kind} (bill)`;
    select.appendChild(opt);
  }
  list.appendChild(preLi); select.appendChild(preOpt);
  if (!activePoint && Object.keys(profile.points).length) { activePoint = Object.keys(profile.points)[0]; restorePosition(); renderPoints(); return; }
  select.value = activePoint;
  $('neck-panel').classList.toggle('hidden', activePoint !== 'neck');
  $('pocket-details').classList.toggle('hidden', activePoint === 'neck' || activePoint === PREFITTED);
  $('prefitted-panel').classList.toggle('hidden', activePoint !== PREFITTED);
  updateFacePanel();
  pointHint();
  ensureBand();
}
/** After the point changes: the fit is stale, the model is rebuilt with the new place's mount, the preview moves. */
function onPointChange() {
  clearFitted();
  renderPoints();
  if (flatDesign) buildFlatNow();
  else if (rawModel) applyPrepare();
  else updatePreview();
}

function marker(p: MagnetVoid, active: boolean): THREE.Object3D {
  const g = new THREE.Group();
  const r = p.diameter / 2;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.4, 8, 48), new THREE.MeshBasicMaterial({ color: active ? 0xf2b84b : 0x6fb1ff }));
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 8, active ? 0xf2b84b : 0x6fb1ff, 3, 2);
  g.add(ring, arrow);
  g.applyMatrix4(new THREE.Matrix4().fromArray(frameAt(p.center, p.axis)));
  return g;
}

// ---------- accessory ----------
// sensible widths for a model at each point, mm, shown as the placeholder
const POINT_WIDTH: Record<string, number> = { head: 25, left_wing: 40, right_wing: 40, beak: 16, neck: 24, chest: 22, left_paw: 18, right_paw: 18, mask: 40, mustache: 34, beard: 30 };
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

let loadSerial = 0;
/** What the loaded model is for: a garment (loaded on the Clothing tab) gets no puck and none of the accessory's prompts. */
let modelUse: 'accessory' | 'garment' = 'accessory';
/** Loads a model as the accessory; from the Clothing tab (`stay`) it is shown there as the wrap ghost instead of switching tabs. */
async function loadFile(file: File, stay = false, before?: () => void) {
  if (IMAGE_FILE.test(file.name)) return loadFlat(file);
  if (!before) currentBuild = null; // a model loaded by hand is a new build
  if (!before) dropHandles(); // they held parts of the model that was loaded before
  if (!before && legacyWrap) { legacyWrap = false; $<HTMLSelectElement>('cloth-fit').value = 'natural'; updateFitControls(); }
  status(`Reading ${file.name}…`);
  let loaded: Awaited<ReturnType<typeof loadModel>>;
  try {
    const voxel = $<HTMLInputElement>('repair-voxel').value;
    const bytes = new Uint8Array(await file.arrayBuffer());
    loaded = await loadModel(file.name, bytes.slice().buffer, { repair: $<HTMLInputElement>('repair-import').checked, voxel: voxel === '' ? undefined : Number(voxel) });
    const before = rawModel;
    rawModel = loaded.solid;
    retire(before);
    rawName = file.name;
    sourceFile = { name: file.name, bytes };
    preparedKey = '';
    resetFlatPanel();
    // a 3MF's colours become the palette, so they come through to the paint tab and the export
    if (loaded.materials && loaded.firstID !== undefined) {
      modelTags = { firstID: loaded.firstID, count: loaded.materials.length, fallback: loaded.fallback ?? 0 };
      // the model's colours first (the tagged ones), then the usual extras so there is something to paint with
      setPalette([...loaded.materials, ...DEFAULT_PALETTE.slice(1).filter((d) => !loaded.materials!.some((m) => m.color === d.color))]);
    } else if (modelTags) {
      modelTags = null;
      setPalette(DEFAULT_PALETTE);
    }
    const bb = rawModel.boundingBox();
    const size = bb.max.map((v, i) => (v - bb.min[i]).toFixed(1)).join(' × ');
    const repaired = loaded.repaired ? ` ${loaded.repaired.parts} part(s) were not valid solids and were rebuilt on a ${loaded.repaired.voxel.toFixed(2)} mm voxel grid.` : '';
    const colours = loaded.materials ? ` ${loaded.materials.length} colour${loaded.materials.length > 1 ? 's' : ''} kept for the Paint tab.` : '';
    $('model-info').textContent = `${file.name}: ${loaded.triangles.toLocaleString()} triangles${loaded.parts > 1 ? `, ${loaded.parts} parts joined` : ''}, ${size} mm as downloaded.${repaired}${colours}`;
  } catch (err) {
    status(`${file.name}: ${(err as Error).message}`);
    return;
  }
  baseManifold = null;
  loadSerial++;
  $('prepare-controls').classList.remove('hidden');
  $<HTMLButtonElement>('wrap-garment').disabled = false;
  setClothMode('model');
  modelUse = stay && tab === 'clothing' ? 'garment' : 'accessory';
  if (modelUse === 'accessory') setTab('accessory');
  resetPositions(); // a new model starts every position afresh
  before?.(); // reopening a saved build puts its settings back here, before the first prepare
  await applyPrepare();
  $('cloth-model').textContent = `${file.name} is loaded and ready to fit.${loaded.repaired ? ' It was rebuilt on a voxel grid on import.' : ''}`;
  updateClearButtons();
  if (tab === 'clothing') wrapPreview();
}
$<HTMLInputElement>('cloth-file').onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) loadFile(f, true);
};

/** Forgets the loaded model and any fitted part or garment, back to the bare goose, so another model can be started from scratch. */
function clearModel() {
  clearFitted();
  garmentKind = null;
  currentBuild = null;
  updateLibraryButtons();
  carry = null;
  const gone = [rawModel, accessoryManifold, accessoryBody, accessoryMount, baseManifold];
  rawModel = null;
  rawName = '';
  sourceFile = null;
  preparedKey = '';
  resetFlatPanel();
  puckAt = undefined; preparedPuckAt = null;
  $('puck-info').textContent = '';
  if (modelTags) { modelTags = null; setPalette(DEFAULT_PALETTE); }
  baseManifold = null;
  accessoryManifold = null;
  accessoryBody = null; accessoryMount = null;
  lastCrop = null;
  accessoryPrep = null;
  retire(gone);
  updatePaintButton();
  accessoryMesh = null;
  writeSites(null);
  loadSerial++;
  if (accessoryObject) { accessoryPivot.remove(accessoryObject); accessoryObject.geometry.dispose(); accessoryObject = null; gizmo.detach(); }
  if (plugObject) { accessoryRoot.remove(plugObject); plugObject.geometry.dispose(); plugObject = null; }
  showCrop();
  if (ghost) { scene.remove(ghost); ghost.geometry.dispose(); ghost = null; cropKey = ''; }
  dropHandles();
  for (const id of ['accessory-file', 'cloth-file', 'flat-file']) $<HTMLInputElement>(id).value = ''; // so the same file can be loaded again
  $('prepare-controls').classList.add('hidden');
  $('accessory-controls').classList.add('hidden');
  $('model-info').textContent = '';
  $('cloth-model').textContent = 'No model loaded yet.';
  setClothMode('shirt');
  $('cloth-result').textContent = '';
  $<HTMLButtonElement>('wrap-garment').disabled = true;
  resetPositions();
  updateClearButtons();
  updatePreview();
  status('Cleared. Load another model or a picture, or make a shirt.');
}
/** The Clear buttons are live when there is something to clear: a loaded model or a fitted part. */
function updateClearButtons() {
  updateLibraryButtons();
  const something = !!rawModel || !!flatDesign || !!fittedObject;
  for (const id of ['clear-model', 'clear-cloth']) {
    const b = $<HTMLButtonElement>(id);
    b.disabled = !something;
    b.title = something ? '' : 'Nothing to clear';
  }
}
$('clear-model').onclick = clearModel;
$('clear-cloth').onclick = clearModel;

/** Re-runs the prepare step on the loaded model and shows it as the accessory. */
async function applyPrepare() {
  if (!rawModel) return;
  prep.down = $<HTMLSelectElement>('prep-down').value as Side;
  prep.scale = Number($<HTMLInputElement>('prep-scale').value) || 1;
  const w = $<HTMLInputElement>('prep-width').value;
  prep.width = w === '' ? undefined : Number(w);
  prep.centre = $<HTMLSelectElement>('prep-centre').value as PrepareOptions['centre'];
  const pd = Number($<HTMLInputElement>('prep-plug-d').value), ph = Number($<HTMLInputElement>('prep-plug-h').value);
  prep.plug = pd > 0 && ph > 0 ? { diameter: pd, height: ph } : undefined;
  const fillDepth = Number($<HTMLInputElement>('prep-fill').value);
  prep.fill = fillDepth > 0 ? fillDepth : undefined;
  prep.crop = cropOptions();
  // the puck: always, never, or when the model on its own has no room for the pocket at the magnet; under the model or behind it
  const garment = modelUse === 'garment';
  const puckMode = garment || activePoint === 'neck' || isFace(activePoint) ? 'never' : $<HTMLSelectElement>('prep-puck').value;
  const magnet = magnetSize();
  const attach = $<HTMLSelectElement>('prep-puck-attach').value as 'under' | 'behind';
  const puck = { diameter: Number($<HTMLInputElement>('prep-puck-d').value) || magnet.diameter + 4, height: Number($<HTMLInputElement>('prep-puck-h').value) || magnet.puckHeight, at: puckAt, attach };
  // the same model prepared the same way (another position with the same mount) needs no second pass
  const key = JSON.stringify([loadSerial, prep.down, prep.scale, prep.width, prep.centre, prep.plug, prep.fill, prep.crop, puckMode, puck]);
  if (key === preparedKey && accessoryObject) { updatePreview(); return; }
  if (prep.fill) { status('Filling the hollow underside…'); await new Promise((r) => setTimeout(r, 20)); }
  try {
    prep.puck = puckMode === 'always' ? puck : undefined;
    let prepared = await prepareAccessory(rawModel, prep);
    let puckNote = '';
    if (puckMode === 'auto') {
      if (await holdsMagnet(prepared.solid, magnet.diameter, magnet.thickness)) puckNote = 'The model has room for the magnet; no puck added.';
      else { const plain = prepared.solid; prep.puck = puck; prepared = await prepareAccessory(rawModel, prep); retire(plain); }
    }
    preparedPuckAt = prepared.puck?.at ?? null;
    if (prepared.puck) puckNote = attach === 'behind'
      ? `Puck ${prep.puck!.diameter.toFixed(1)} × ${prep.puck!.height.toFixed(1)} mm behind the model at x ${prepared.puck.at[0].toFixed(1)}: it rests on the goose and the model stands just in front of it.`
      : `Puck ${prep.puck!.diameter.toFixed(1)} × ${prep.puck!.height.toFixed(1)} mm under (${prepared.puck.at.map((v) => v.toFixed(1)).join(', ')}) of the model; it is the base now.`;
    else if (puckMode === 'never') puckNote = '';
    $('puck-info').textContent = puckNote;
    const before = [accessoryManifold, accessoryBody, accessoryMount];
    accessoryManifold = prepared.solid;
    setParts(prepared.body, prepared.mount);
    retire(before);
    accessoryPrep = { raw: rawModel, transform: prepared.transform };
    lastCrop = prep.crop && prepared.crop ? { crop: prep.crop, plane: prepared.crop, transform: prepared.transform } : null;
    if (prepared.crop) updateCropRange(prepared.crop.length);
    accessoryMesh = fromManifold(prepared.solid);
    const size = prepared.size.map((v) => v.toFixed(1)).join(' × ');
    const fill = prepared.fill ? ` Filled ${prepared.fill.volume.toFixed(0)} mm³, ${prepared.fill.depth.toFixed(1)} mm deep from a floor ${prepared.fill.floor.toFixed(1)} mm above the lowest point.` : '';
    if (garment) status(`${rawName}: ${size} mm, loaded as a garment${prep.width ? ` (scaled ×${prepared.scale.toFixed(3)})` : ''}.${fill}${prepared.warnings.length ? ` ${prepared.warnings.join('; ')}.` : ''} It is shown where it will sit; set how it sits under Fit and Adjust, then press Fit loaded model.`);
    else status(`${rawName}: ${size} mm after preparing${prep.width ? ` (scaled ×${prepared.scale.toFixed(3)})` : ''}.${prepared.crop ? ` Cropped ${prepared.crop.removed.toFixed(0)} mm³ away.` : ''}${fill}${prepared.puck ? ` Puck added ${attach === 'behind' ? 'behind' : 'underneath'}.` : ''}${prepared.warnings.length ? ` ${prepared.warnings.join('; ')}.` : ''} Place it, then Fit.`);
  } catch (err) {
    status(`Prepare failed: ${(err as Error).message}`);
    return;
  }
  preparedKey = key;
  showAccessory();
}
/** What the last prepare was made from, so a position change with the same mount skips it. */
let preparedKey = '';

function showAccessory() {
  if (!accessoryMesh) return;
  clearFitted();
  if (accessoryObject) { accessoryPivot.remove(accessoryObject); accessoryObject.geometry.dispose(); }
  if (plugObject) { accessoryRoot.remove(plugObject); plugObject.geometry.dispose(); plugObject = null; }
  // placed freely, the model shows on its own and its plug apart, on the magnet; otherwise the two as one
  shownFree = isFree();
  const shown = shownFree && accessoryBody ? accessoryBody : accessoryManifold;
  // a model with its own colours is previewed in them
  const tagged = modelTags && shown ? fromManifoldTagged(shown, modelTags.firstID, modelTags.count, modelTags.fallback) : null;
  accessoryObject = tagged
    ? new THREE.Mesh(colouredGeometry(tagged.mesh, tagged.faceMaterial, palette), accessoryColouredMaterial)
    : new THREE.Mesh(toGeometry(shown && shown !== accessoryManifold ? fromManifold(shown) : accessoryMesh), accessoryMaterial);
  accessoryPivot.add(accessoryObject);
  if (shownFree && accessoryMount) {
    plugObject = new THREE.Mesh(toGeometry(fromManifold(accessoryMount)), plugMaterial);
    plugObject.matrixAutoUpdate = false;
    plugObject.renderOrder = 1;
    accessoryRoot.add(plugObject);
  }
  if (!accessoryRoot.parent) scene.add(accessoryRoot);
  showCrop();
  $('accessory-controls').classList.remove('hidden');
  updateMountControls();
  updatePreview();
}

$<HTMLInputElement>('accessory-file').onchange = (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) loadFile(file);
};
for (const id of ['prep-down', 'prep-width', 'prep-scale', 'prep-centre']) {
  $<HTMLInputElement>(id).onchange = () => { puckAt = undefined; applyPrepare(); }; // the model's frame changes, so a moved puck starts over
}
for (const id of ['prep-plug-d', 'prep-plug-h', 'prep-fill', 'prep-puck', 'prep-puck-d', 'prep-puck-h']) {
  $<HTMLInputElement>(id).onchange = () => { updateMountControls(); applyPrepare(); };
}
// a puck behind starts over where it joins, and turns a model on the head to face the beak
$<HTMLSelectElement>('prep-puck-attach').onchange = () => {
  puckAt = undefined;
  $<HTMLInputElement>('spin').value = String(defaultSpin());
  applyPrepare();
};
/**
 * The magnet the pocket is cut for: the pocket boxes when typed, else the point's own void (a box by its diagonal);
 * and the puck height that leaves a floor under its pocket, which starts a sink above the base.
 */
function magnetSize(): { diameter: number; thickness: number; puckHeight: number } {
  const pt = currentPoint();
  const d = Number($<HTMLInputElement>('pocket-dia').value), t = Number($<HTMLInputElement>('pocket-thick').value);
  const voidD = pt ? (pt.shape === 'box' && pt.size ? Math.hypot(...pt.size) : pt.diameter) : 10;
  const thickness = t || profile.magnetThickness || pt?.depth || 3;
  const sink = Number($<HTMLInputElement>('sink').value) || 0;
  return { diameter: d || voidD, thickness, puckHeight: Math.round((thickness + sink + 1.5) * 2) / 2 };
}

// ---------- flat accessories from a picture ----------
// a picture goes through the Prepare image dialog (background, colours, cleanup, exposure) and is traced with what it
// shows; the decoded picture is kept so Adjust can open the dialog again. An SVG keeps its own fills and needs none.
let flatRaster: Raster | null = null;
let flatImageSettings: Partial<ImageSettings> = {};
const flatEmpty = $('flat-preview').innerHTML;
const flatInfoDefault = $('flat-info').textContent ?? '';

/** The traced picture as a design for the plate. */
const designOf = (p: { width: number; height: number; silhouette: FlatDesign['silhouette']; regions: FlatDesign['regions'] }): FlatDesign => ({ width: p.width, height: p.height, silhouette: p.silhouette, regions: p.regions.map((r) => ({ color: r.color, contours: r.contours })) });

/** Reads a picture or SVG as a design and builds it. Cancelling the dialog keeps whatever was there before. */
async function loadFlat(file: File, restore?: { settings: Partial<ImageSettings>; before: () => void }) {
  if (!restore) currentBuild = null;
  try {
    let design: FlatDesign, info: string;
    let raster: Raster | null = null;
    let settings: Partial<ImageSettings> = {};
    if (/\.svg$/i.test(file.name)) {
      status(`Reading ${file.name}…`);
      const doc = parseSvg(await file.text());
      const shapes = doc.shapes.filter((sh) => sh.fill !== 'none');
      if (!shapes.length) throw new Error('no filled shapes in the SVG');
      design = svgDesign(shapes); // parseSvg has already turned the page's y-down into y up
      info = `${file.name}: a vector file, ${shapes.length} shape${shapes.length === 1 ? '' : 's'}, ${design.regions.length} colour${design.regions.length === 1 ? '' : 's'} from its fills.`;
    } else {
      status(`Opening ${file.name}…`);
      raster = await decodeImage(file);
      status(`Prepare ${file.name}: drop the background and pick the colours to keep.`);
      // a saved build traces again with the settings it was saved with, without the dialog
      const prepared = restore
        ? traceWith(raster, { ...DEFAULT_IMAGE_SETTINGS, ...restore.settings, adjust: { ...DEFAULT_IMAGE_SETTINGS.adjust, ...restore.settings.adjust } }, file.name)
        : await prepareImage(raster, file.name, {});
      if (!prepared) { status(`${file.name} was not used.`); $<HTMLInputElement>('flat-file').value = ''; return; }
      design = designOf(prepared);
      settings = prepared.settings;
      info = `${file.name}: ${raster.width} × ${raster.height} px, ${design.regions.length} colour${design.regions.length === 1 ? '' : 's'} kept.`;
    }
    flatRaster = raster;
    flatImageSettings = settings;
    flatDesign = design;
    flatName = file.name;
    sourceFile = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    rawModel = null; rawName = ''; preparedKey = '';
    $('prepare-controls').classList.add('hidden');
    $('model-info').textContent = '';
    $('flat-info').textContent = info;
    showFlatPreview();
    $<HTMLButtonElement>('wrap-garment').disabled = true;
    setTab('accessory');
    resetPositions(); // a new model starts every position afresh
    restore?.before();
    await buildFlatNow();
  } catch (err) {
    status(`${file.name}: ${(err as Error).message}`);
  }
}
/** The traced picture in the panel, and the Adjust and Remove buttons. */
function showFlatPreview() {
  const el = $('flat-preview');
  if (flatDesign) el.replaceChildren(tracedPreview(flatDesign));
  else el.innerHTML = flatEmpty;
  const adjust = $<HTMLButtonElement>('flat-adjust');
  adjust.disabled = !flatRaster;
  adjust.title = flatRaster ? 'Background, colours, cleanup and exposure' : flatDesign ? 'A vector file keeps its own colours' : 'Choose a picture first';
  $<HTMLButtonElement>('flat-remove').disabled = !flatDesign;
}
/** Forgets the picture: the panel goes back to empty. */
function resetFlatPanel() {
  flatDesign = null; flatResult = null; flatMountAt = undefined; flatRaster = null; flatImageSettings = {};
  $('flat-info').textContent = flatInfoDefault;
  $<HTMLInputElement>('flat-file').value = '';
  showFlatPreview();
}
$('flat-adjust').onclick = async () => {
  if (!flatRaster || !flatDesign) return;
  const prepared = await prepareImage(flatRaster, flatName, flatImageSettings);
  if (!prepared) return;
  flatImageSettings = prepared.settings;
  flatDesign = designOf(prepared);
  flatMountAt = undefined; // the outline may have changed under it
  $('flat-info').textContent = `${flatName}: ${flatRaster.width} × ${flatRaster.height} px, ${flatDesign.regions.length} colour${flatDesign.regions.length === 1 ? '' : 's'} kept.`;
  showFlatPreview();
  await buildFlatNow();
};
$('flat-remove').onclick = () => clearModel();
/** Options from the picture panel and the position's mount. */
function flatOptions(): FlatOptions {
  const num = (id: string, d: number) => { const v = Number($<HTMLInputElement>(id).value); return v > 0 ? v : d; };
  const orientation = $<HTMLSelectElement>('flat-orientation').value as FlatOptions['mount']['orientation'];
  let kind = $<HTMLSelectElement>('flat-mount').value as FlatOptions['mount']['kind'];
  if (activePoint === 'neck' || activePoint === PREFITTED || isFace(activePoint)) kind = 'none'; // the band holds it; a finished part has its own; a face piece has its holder
  const attach = orientation === 'flat' ? 'back' : ($<HTMLSelectElement>('flat-attach').value as 'back' | 'bottom');
  const magnet = magnetSize();
  return {
    width: num('flat-width', DEFAULT_FLAT.width),
    depth: num('flat-depth', DEFAULT_FLAT.depth),
    inlayDepth: Math.max(0, Number($<HTMLInputElement>('flat-inlay').value) || 0),
    sides: $<HTMLSelectElement>('flat-sides').value as FlatOptions['sides'],
    margin: Math.max(0, Number($<HTMLInputElement>('flat-margin').value) || 0),
    fillHoles: $<HTMLInputElement>('flat-fill-holes').checked,
    mount: { kind, orientation, attach, at: flatMountAt, diameter: num('flat-puck-d', magnet.diameter + 4), height: num('flat-puck-h', magnet.puckHeight) },
  };
}
/** Where the puck goes on the picture, in words. */
function mountWords(m: FlatOptions['mount']): string {
  if (m.kind === 'none') return 'no magnet mount';
  if (m.kind === 'plate') return 'magnet in the plate';
  const where = m.orientation === 'flat' ? 'under its back' : m.attach === 'bottom' ? 'under its bottom edge' : 'behind it, standing on the goose';
  return `${m.diameter.toFixed(1)} × ${m.height.toFixed(1)} mm puck ${where}`;
}
let flatSerial = 0;
/** Builds the picture into the accessory with the current options and shows it. */
async function buildFlatNow() {
  if (!flatDesign) return;
  const serial = ++flatSerial;
  const opts = flatOptions();
  status('Building the picture…');
  await new Promise((r) => setTimeout(r, 20));
  try {
    const r = await buildFlat(flatDesign, opts);
    if (serial !== flatSerial) { retire(r); return; }
    const before = [flatResult, accessoryManifold, accessoryBody, accessoryMount];
    flatResult = r;
    accessoryManifold = r.solid;
    setParts(r.body, r.mount);
    retire(before);
    accessoryPrep = null; // a picture is built again, not moved: its paint follows only a change of placement
    accessoryMesh = fromManifold(r.solid);
    modelTags = { firstID: r.firstID, count: r.materials.length, fallback: 0 };
    setPalette([...r.materials, ...DEFAULT_PALETTE.slice(1).filter((d) => !r.materials.some((m) => m.color === d.color))]);
    baseManifold = null;
    loadSerial++;
    const size = `${r.size[0].toFixed(1)} × ${r.size[1].toFixed(1)} × ${opts.depth} mm`;
    const facing = opts.mount.orientation === 'standing' ? 'standing up' : 'lying flat';
    $('model-info').textContent = `${flatName}: ${size}, ${r.materials.length} colour${r.materials.length === 1 ? '' : 's'}, ${facing}, ${mountWords(opts.mount)}.`;
    status(`Picture built: ${size}, ${facing}.${r.warnings.length ? ` ${r.warnings.join('; ')}.` : ''} Place it, then Fit.`);
    showAccessory();
  } catch (err) {
    status(`Picture failed: ${(err as Error).message}`);
  }
}
/** The character's forward direction in the plane: the profile's own (the otter's and the bear's), else from the head point to the beak point. */
function forwardOnGoose(): V3 {
  if (profile.forward) return profile.forward;
  const h = profile.points.head, b = profile.points.beak;
  if (!h || !b) return [0, -1, 0];
  const dx = b.center[0] - h.center[0], dy = b.center[1] - h.center[1], l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l, 0];
}
$<HTMLInputElement>('flat-file').onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) loadFlat(f);
};
for (const id of ['flat-width', 'flat-depth', 'flat-inlay', 'flat-sides', 'flat-margin', 'flat-fill-holes', 'flat-mount', 'flat-puck-d', 'flat-puck-h']) {
  $<HTMLInputElement>(id).onchange = () => { if (id === 'flat-width') flatMountAt = undefined; updateMountControls(); if (flatDesign) buildFlatNow(); };
}
// turning the picture up or down, or joining the puck elsewhere, starts the mount and the spin over for that layout
for (const id of ['flat-orientation', 'flat-attach']) {
  $<HTMLSelectElement>(id).onchange = () => {
    flatMountAt = undefined;
    updateMountControls();
    $<HTMLInputElement>('spin').value = String(defaultSpin());
    if (flatDesign) buildFlatNow();
  };
}

// ---------- the magnet mount and the placement, per position ----------
// each position keeps its own placement and mount, so a picture standing on the head and one lying on a wing do not
// share a spin or a puck; a new model starts every position afresh from its defaults
const FREE_FIELDS = ['mv-x', 'mv-y', 'mv-z', 'turn-z', 'turn-x', 'turn-y'];
const POSITION_FIELDS = ['face-bill', 'face-gap', 'face-holder', 'stand', 'sink', 'spin', 'tilt-x', 'tilt-y', 'dx', 'dy', ...FREE_FIELDS, 'flat-mount', 'flat-orientation', 'flat-attach', 'flat-puck-d', 'flat-puck-h', 'prep-puck', 'prep-puck-attach', 'prep-puck-d', 'prep-puck-h'];
interface PositionState { values: Record<string, string>; flatMountAt?: [number, number]; puckAt?: [number, number] }
const positions = new Map<string, PositionState>();
const freeZeros = () => Object.fromEntries(FREE_FIELDS.map((id) => [id, '0']));
/** A position's starting settings: pictures stand up on the head (puck behind, resting on it) and lie flat elsewhere; the neck band needs no magnet. */
function positionDefaults(name: string): Record<string, string> {
  // a finished part stands as it came: nothing sunk, tilted or added for a magnet
  if (name === PREFITTED) return {
    'face-bill': 'covered', 'face-gap': '2', 'face-holder': 'auto',
    stand: 'magnet', sink: '0', spin: '0', 'tilt-x': '0', 'tilt-y': '0', dx: '0', dy: '0', ...freeZeros(),
    'flat-mount': 'none', 'flat-orientation': 'flat', 'flat-attach': 'back', 'flat-puck-d': '', 'flat-puck-h': '',
    'prep-puck': 'never', 'prep-puck-attach': 'under', 'prep-puck-d': '', 'prep-puck-h': '',
  };
  const face = isFace(name);
  return {
    'face-bill': 'covered', 'face-gap': '2', 'face-holder': 'auto',
    stand: 'magnet', sink: name === 'neck' || name === 'mask' ? '0' : name === 'mustache' ? '0.5' : face ? '1' : '2', spin: '0', 'tilt-x': '0', 'tilt-y': '0', dx: '0', dy: '0', ...freeZeros(),
    'flat-mount': name === 'neck' ? 'none' : 'puck', 'flat-orientation': name === 'head' ? 'standing' : 'flat', 'flat-attach': 'back', 'flat-puck-d': '', 'flat-puck-h': '',
    'prep-puck': name === 'neck' || face ? 'never' : 'auto', 'prep-puck-attach': 'under', 'prep-puck-d': '', 'prep-puck-h': '',
  };
}
/** The spin a layout starts with: something standing on top of the goose (the head) turns to face the beak. */
function defaultSpin(): number {
  if (isFace(activePoint)) return 0;
  const pt = currentPoint();
  if (!pt || pt.axis[2] <= 0.5) return 0;
  const standing = flatDesign ? $<HTMLSelectElement>('flat-orientation').value === 'standing' : !!rawModel && $<HTMLSelectElement>('prep-puck-attach').value === 'behind';
  return standing ? Math.round(spinToward(pt.axis, [0, -1], forwardOnGoose())) : 0;
}
function savePosition() {
  if (!activePoint) return;
  positions.set(activePoint, { values: Object.fromEntries(POSITION_FIELDS.map((id) => [id, $<HTMLInputElement>(id).value])), flatMountAt, puckAt });
}
function restorePosition() {
  const saved = positions.get(activePoint);
  const values = saved?.values ?? positionDefaults(activePoint);
  for (const id of POSITION_FIELDS) $<HTMLInputElement>(id).value = values[id] ?? '';
  flatMountAt = saved?.flatMountAt;
  puckAt = saved?.puckAt;
  updateMountControls();
  if (!saved) $<HTMLInputElement>('spin').value = String(defaultSpin());
  for (const id of ['sink', 'spin', 'tilt-x', 'tilt-y', 'dx', 'dy', ...FREE_FIELDS]) syncSlider(id);
}
/** Forgets every position's settings (a new model), and sets the current one to its defaults. */
function resetPositions() {
  positions.clear();
  restorePosition();
}
/** Moves to another position: this one's settings are kept for coming back, the other's are put in place. */
function choosePoint(name: string) {
  if (name === activePoint) return;
  savePosition();
  activePoint = name;
  restorePosition();
  onPointChange();
}
/** Shows the mount choices that apply to what is loaded and where, and explains the one chosen. */
function updateMountControls() {
  const neck = activePoint === 'neck', pre = activePoint === PREFITTED, face = isFace(activePoint);
  $('mount-details').classList.toggle('hidden', neck || pre || face);
  $('stand-row').classList.toggle('hidden', neck || pre || face);
  updateFacePanel();
  // a finished part only turns and slides on the plate: no sinking, tilting or fitting
  for (const id of ['tilt-x', 'tilt-y']) $(id).closest('.slider')!.classList.toggle('hidden', pre);
  // a model on a magnet moves and turns on its own, apart from its plug; on the neck band, the bill or the plate it
  // turns and slides with its mount as before
  const free = isFree();
  $('free-move').classList.toggle('hidden', !free);
  $('fixed-move').classList.toggle('hidden', free);
  if (!moveMode) $('move-mount').textContent = moveWords();
  $('fit').classList.toggle('hidden', pre);
  $('flat-mount-controls').classList.toggle('hidden', !flatDesign);
  $('puck-controls').classList.toggle('hidden', !rawModel);
  const kind = $<HTMLSelectElement>('flat-mount').value;
  const orientation = $<HTMLSelectElement>('flat-orientation').value;
  const attach = $<HTMLSelectElement>('flat-attach');
  // a picture lying flat has only its back to join a puck to
  attach.querySelector<HTMLOptionElement>('option[value="bottom"]')!.disabled = orientation === 'flat';
  if (orientation === 'flat') attach.value = 'back';
  attach.disabled = kind !== 'puck' || orientation === 'flat';
  $<HTMLSelectElement>('flat-orientation').disabled = kind === 'none';
  for (const id of ['flat-puck-d', 'flat-puck-h']) $<HTMLInputElement>(id).disabled = kind !== 'puck';
  const hint = kind === 'none' ? 'No magnet: glue it on, or wear it on the neck band.'
    : kind === 'plate' ? (orientation === 'standing' ? 'A standing picture needs a puck: its edge is too thin for the magnet.' : 'The magnet goes into the picture\'s back, which lies on the goose; 4 mm or more of thickness holds it.')
    : orientation === 'flat' ? 'Parallel: the puck is under the picture\'s back, and the picture lies on the goose over the magnet.'
    : attach.value === 'back' ? 'Perpendicular: the puck rests on the goose behind the picture, joined to its back at the bottom, and the picture stands just in front of it facing the beak.'
    : 'Perpendicular: the puck is under the picture\'s bottom edge, and the picture stands on top of it.';
  $('flat-mount-hint').textContent = hint;
  const never = $<HTMLSelectElement>('prep-puck').value === 'never';
  for (const id of ['prep-puck-attach', 'prep-puck-d', 'prep-puck-h']) $<HTMLInputElement>(id).disabled = never;
  $<HTMLButtonElement>('move-mount').disabled = !accessoryObject;
}

// drag a file anywhere onto the page
for (const ev of ['dragenter', 'dragover']) document.addEventListener(ev, (e) => { e.preventDefault(); view.classList.add('drop'); });
document.addEventListener('dragleave', (e) => { if (!(e as DragEvent).relatedTarget) view.classList.remove('drop'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  view.classList.remove('drop');
  const file = (e as DragEvent).dataTransfer?.files?.[0];
  if (file) loadFile(file, true); // dropped on the Clothing tab, it stays there as the wrap ghost
});

// ---------- base generators ----------
$<HTMLSelectElement>('gen-shape').onchange = (e) => {
  const shape = (e.target as HTMLSelectElement).value;
  $('gen-d-row').classList.toggle('hidden', shape !== 'plate');
  $('gen-i-row').classList.toggle('hidden', shape !== 'ring');
  if (shape === 'dome') $<HTMLInputElement>('gen-h').value = (Number($<HTMLInputElement>('gen-w').value) / 2).toString();
};

/**
 * Gives back the engine's memory for solids the app has just let go of (a
 * model that was replaced or cleared, the fit before this one). The browser
 * would only do it some time later, and a large garment's copies fill the
 * engine's memory before then. A solid still in use somewhere is left alone.
 */
// for finding leaks from the console: how many engine solids were made, given back, and made outside any scope
(window as unknown as { engineHandles: typeof handleCounts }).engineHandles = handleCounts;
function retire(...old: unknown[]) {
  const inUse = handlesIn([rawModel, accessoryManifold, accessoryBody, accessoryMount, baseManifold, decorationManifold, gooseManifold, fitted, fittedBand, neckBand, flatResult, garmentCut?.whole]);
  for (const h of handlesIn(old)) if (!inUse.has(h)) release(h);
}

async function generateBase(): Promise<ManifoldT> {
  const { Manifold } = await manifold();
  const shape = $<HTMLSelectElement>('gen-shape').value;
  const w = Number($<HTMLInputElement>('gen-w').value);
  const h = Number($<HTMLInputElement>('gen-h').value);
  const pt = activePoint === 'neck' ? undefined : profile.points[activePoint];
  const minW = pt ? (pt.shape === 'box' && pt.size ? Math.hypot(...pt.size) : pt.diameter) + 3 : 0;
  if (w < minW) status(`Note: ${w} mm is narrower than the ${minW.toFixed(1)} mm this magnet needs with 1.5 mm walls.`);
  switch (shape) {
    case 'dome': {
      const r = w / 2;
      return Manifold.sphere(r, 96).intersect(Manifold.cube([w, w, r], false).translate(-r, -r, 0));
    }
    case 'plate': {
      const d = Number($<HTMLInputElement>('gen-d').value);
      const rr = Math.min(3, w / 4, d / 4);
      // rounded box: hull of four corner cylinders
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
        Manifold.cylinder(h, rr, rr, 32, false).translate(sx * (w / 2 - rr), sy * (d / 2 - rr), 0));
      return Manifold.hull(corners);
    }
    case 'ring': {
      const inner = Number($<HTMLInputElement>('gen-i').value) / 2;
      return Manifold.cylinder(h, w / 2, w / 2, 96, false).subtract(Manifold.cylinder(h + 2, inner, inner, 96, false).translate(0, 0, -1));
    }
    default:
      return Manifold.cylinder(h, w / 2, w / 2, 96, false);
  }
}

async function useBase() {
  const before = [baseManifold, accessoryManifold, accessoryBody, accessoryMount];
  baseManifold = await generateBase();
  let m = baseManifold;
  if (decorationManifold) m = m.add(decorationManifold);
  accessoryManifold = m;
  setParts(m, undefined);
  retire(before);
  accessoryMesh = fromManifold(m);
  showAccessory();
  status(`Base generated${decorationManifold ? ' with decoration' : ''}. Place it, then Fit.`);
}
$('generate').onclick = () => { useBase().catch((e) => status(`Generate failed: ${e.message}`)); };
for (const id of ['gen-w', 'gen-d', 'gen-h', 'gen-i']) $<HTMLInputElement>(id).onchange = () => { if (baseManifold) useBase(); };

$<HTMLInputElement>('decoration-file').onchange = async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const { Manifold } = await manifold();
    const mesh = parseStl(await file.arrayBuffer());
    const deco = await toManifold(mesh);
    // the decoration sits on top of the base: its lowest point lands at the base's top
    const h = Number($<HTMLInputElement>('gen-h').value);
    const bb = deco.boundingBox();
    decorationManifold = deco.translate(-(bb.min[0] + bb.max[0]) / 2, -(bb.min[1] + bb.max[1]) / 2, h - bb.min[2] - 0.5);
    void Manifold;
    await useBase();
  } catch (err) {
    status(`${file.name}: ${(err as Error).message}`);
  }
};

// ---------- standing square to the magnet, or with the surface's tilt ----------
// the goose's head leans about 15° from its magnet; a hat can stand straight up (square to the magnet) or lean with it
let tiltCache: { mesh: IndexedMesh; at: WeakMap<object, { up: V3; tiltDeg: number } | null> } | null = null;
/** How the surface round the current magnet leans (not for the neck band); read once per point and goose. */
function surfaceTilt(): { up: V3; tiltDeg: number } | null {
  const pt = activePoint === 'neck' || activePoint === PREFITTED || isFace(activePoint) ? undefined : currentPoint();
  if (!pt || !gooseMesh) return null;
  if (tiltCache?.mesh !== gooseMesh) tiltCache = { mesh: gooseMesh, at: new WeakMap() };
  let r = tiltCache.at.get(pt);
  if (r === undefined) { r = surfaceUp(gooseMesh, pt); tiltCache.at.set(pt, r); }
  return r;
}
function updateStandInfo() {
  const info = $('stand-info');
  if (activePoint === 'neck' || activePoint === PREFITTED || isFace(activePoint)) { info.textContent = ''; return; }
  const s = surfaceTilt();
  const where = activePoint.replace('_', ' ');
  info.textContent = !s ? 'The surface round this magnet could not be read, so it stands square to the magnet.'
    : $<HTMLSelectElement>('stand').value === 'surface' ? `The ${where} leans ${s.tiltDeg.toFixed(1)}° from its magnet, and the accessory leans with it. The magnet pocket stays square to the magnet.`
    : `Straight up from the magnet. The ${where} itself leans ${s.tiltDeg.toFixed(1)}° from it.`;
}

// ---------- free placement: the model moves and turns on its own, its plug stays on the magnet ----------
/** Whether the model at this position is placed freely: on a magnet (not the neck band, the bill or the plate beside). */
const isFree = () => !!activePoint && activePoint !== 'neck' && activePoint !== PREFITTED && !isFace(activePoint);
/** whether the view shows the model apart from its plug (a free position) or the two as one */
let shownFree = false;
/** Keeps the model and its mount apart (prepare and the picture make both), and the middle the model turns about. */
function setParts(body: ManifoldT, mount: ManifoldT | undefined) {
  accessoryBody = body;
  accessoryMount = mount ?? null;
  const bb = body.boundingBox();
  bodyCentre = [0, 1, 2].map((i) => (bb.min[i] + bb.max[i]) / 2) as V3;
}
/** The character's right, forward and up, which the free move and turn follow. */
const characterAxes = () => axesFrom(forwardOnGoose());
/** The free move (right, forward, up, mm) and turn (turn, tip forward, lean right, degrees) as typed. */
function freeValues(): { move: V3; turn: V3 } {
  const n = (id: string) => Number($<HTMLInputElement>(id).value) || 0;
  return { move: [n('mv-x'), n('mv-y'), n('mv-z')], turn: [n('turn-z'), n('turn-x'), n('turn-y')] };
}
const moveWords = () => (isFree() ? 'Put a spot on the plug: click the model' : 'Move the magnet: click the model');

function placement(): Placement {
  const num = (id: string) => { const v = $<HTMLInputElement>(id).value; return v === '' ? undefined : Number(v); };
  const start: Placement = {
    point: activePoint,
    sink: Number($<HTMLInputElement>('sink').value),
    spin: Number($<HTMLInputElement>('spin').value),
    tilt: [Number($<HTMLInputElement>('tilt-x').value), Number($<HTMLInputElement>('tilt-y').value)],
    offset: [Number($<HTMLInputElement>('dx').value), Number($<HTMLInputElement>('dy').value)],
    up: $<HTMLSelectElement>('stand').value === 'surface' ? surfaceTilt()?.up : undefined,
    pocket: {
      diameter: num('pocket-dia'),
      thickness: num('pocket-thick'),
      radialClearance: num('pocket-radial'),
      axialClearance: num('pocket-axial'),
      none: $<HTMLInputElement>('pocket-none').checked,
      ribs: $<HTMLInputElement>('pocket-ribs').checked ? Number($<HTMLInputElement>('pocket-rib-count').value) || 3 : 0,
      ribCrush: num('pocket-rib-crush'),
      dome: domeChoice('pocket-dome'),
      domeRise: num('pocket-dome-rise'),
    },
  };
  const pt = isFree() ? currentPoint() : undefined;
  if (!pt) return start;
  // the model starts where the magnet frame puts it (with any spin, tilt or slide of an older build) and moves on from there
  return { ...start, model: freeMatrix(placementMatrix(pt, start), bodyCentre, characterAxes(), freeValues()) };
}

// ---------- magnet presets: common discs fill the size boxes, a fit preset the clearances; typing makes them custom ----------
const MAGNET_SIZES = [[3, 1], [3, 2], [4, 1], [4, 2], [5, 1], [5, 2], [5, 3], [6, 1], [6, 2], [6, 3], [8, 2], [8, 3], [10, 2], [10, 3], [10, 4], [12, 2], [12, 3], [15, 3], [20, 3]];
const FIT_PRESETS: Record<string, { radial: number; axial: number; ribs: boolean }> = {
  press: { radial: 0, axial: 0.1, ribs: false },
  snug: { radial: 0.1, axial: 0.1, ribs: false },
  loose: { radial: 0.2, axial: 0.15, ribs: false },
  ribs: { radial: 0.25, axial: 0.1, ribs: true },
};
{
  const preset = $<HTMLSelectElement>('pocket-preset');
  const custom = preset.querySelector('option[value="custom"]')!;
  for (const [d, t] of MAGNET_SIZES) {
    const o = document.createElement('option');
    o.value = `${d}x${t}`; o.textContent = `${d} × ${t} mm disc`;
    preset.insertBefore(o, custom);
  }
  preset.onchange = () => {
    const v = preset.value;
    const dia = $<HTMLInputElement>('pocket-dia'), thick = $<HTMLInputElement>('pocket-thick');
    if (v === 'auto') { dia.value = ''; thick.value = ''; }
    else if (v !== 'custom') { const [d, t] = v.split('x'); dia.value = d; thick.value = t; }
    clearFitted();
  };
  for (const id of ['pocket-dia', 'pocket-thick']) $<HTMLInputElement>(id).addEventListener('input', () => {
    const d = $<HTMLInputElement>('pocket-dia').value, t = $<HTMLInputElement>('pocket-thick').value;
    const match = MAGNET_SIZES.find(([dd, tt]) => String(dd) === d && String(tt) === t);
    preset.value = d === '' && t === '' ? 'auto' : match ? `${match[0]}x${match[1]}` : 'custom';
  });
  const fit = $<HTMLSelectElement>('pocket-fit');
  fit.onchange = () => {
    const p = FIT_PRESETS[fit.value];
    if (!p) return;
    $<HTMLInputElement>('pocket-radial').value = String(p.radial);
    $<HTMLInputElement>('pocket-axial').value = String(p.axial);
    $<HTMLInputElement>('pocket-ribs').checked = p.ribs;
    clearFitted();
  };
  for (const id of ['pocket-radial', 'pocket-axial', 'pocket-ribs']) $<HTMLInputElement>(id).addEventListener('input', () => {
    const r = Number($<HTMLInputElement>('pocket-radial').value), a = Number($<HTMLInputElement>('pocket-axial').value), ribs = $<HTMLInputElement>('pocket-ribs').checked;
    const match = Object.entries(FIT_PRESETS).find(([, p]) => p.radial === r && p.axial === a && p.ribs === ribs);
    fit.value = match ? match[0] : 'custom';
  });
  // the default press fit fills the boxes
  $<HTMLInputElement>('pocket-radial').value = '0';
  $<HTMLInputElement>('pocket-axial').value = '0.1';
}

function updatePreview() {
  for (const id of ['sink', 'spin', 'tilt-x', 'tilt-y', 'dx', 'dy', 'clearance', ...FREE_FIELDS]) syncSlider(id);
  if (!accessoryObject) return;
  const pt = currentPoint();
  if (!pt) return;
  if (isFree() !== shownFree) { showAccessory(); return; } // to or from a position where the model moves apart from its plug
  const pl = placement();
  updateStandInfo();
  freeFrame.position.set(0, 0, 0); freeFrame.quaternion.identity();
  freeTurn.quaternion.identity();
  if (plugObject) plugObject.visible = false;
  if (pl.model) {
    // the model: the magnet frame puts it at its start; freeFrame sits at its middle in the character's axes, moved, and
    // freeTurn turns it, so the arrows and rings in the view move it the way the numbers do
    const start = new THREE.Matrix4().fromArray(placementMatrix(pt, pl));
    const c = new THREE.Vector3(...bodyCentre).applyMatrix4(start);
    const ax = characterAxes();
    const G = new THREE.Matrix4().makeBasis(new THREE.Vector3(...ax.right), new THREE.Vector3(...ax.forward), new THREE.Vector3(...ax.up));
    const { move, turn } = freeValues();
    freeFrame.position.copy(c).add(new THREE.Vector3(...move).applyMatrix4(G));
    freeFrame.quaternion.setFromRotationMatrix(G);
    const rad = THREE.MathUtils.degToRad;
    freeTurn.quaternion.setFromEuler(new THREE.Euler(-rad(turn[1]), rad(turn[2]), rad(turn[0]), 'ZXY'));
    G.clone().transpose().multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z)).multiply(start)
      .decompose(accessoryPivot.position, accessoryPivot.quaternion, accessoryPivot.scale);
    accessoryObject.position.set(0, 0, 0);
    accessoryObject.visible = !fittedObject;
    if (plugObject) {
      // the plug stays square on the magnet: sunk and spun with it, never tilted, slid or moved with the model
      plugObject.matrix.fromArray(pointFrame(pt, pl.sink, pl.spin, pl.up));
      plugObject.visible = !fittedObject;
    }
    if (fittedObject) gizmo.detach();
    showCrop();
    return;
  }
  if (isFace(activePoint)) {
    // a face piece's whole placement is one matrix, worked out on the bill; the mesh carries no slide of its own
    const b = bill();
    if (!b || !accessoryMesh) return;
    const { matrix, note } = faceMatrix(b, pt, accessoryMesh, facePlacement(), faceHolderRadius());
    new THREE.Matrix4().fromArray(matrix).decompose(accessoryPivot.position, accessoryPivot.quaternion, accessoryPivot.scale);
    accessoryObject.position.set(0, 0, 0);
    accessoryObject.visible = !fittedObject;
    $('face-info').textContent = note;
    gizmo.detach();
    return;
  }
  // pivot = stand frame (with the spin) · tilt about y · tilt about x, as fitAccessory applies them; the mesh carries the slide
  const frame = new THREE.Matrix4().fromArray(pointFrame(pt, pl.sink, pl.spin, pl.up));
  const tilt = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(pl.tilt![0]), THREE.MathUtils.degToRad(pl.tilt![1]), 0, 'ZYX'));
  frame.multiply(tilt).decompose(accessoryPivot.position, accessoryPivot.quaternion, accessoryPivot.scale);
  accessoryObject.position.set(pl.offset[0], pl.offset[1], 0);
  accessoryObject.visible = !fittedObject;
  if (fittedObject) gizmo.detach();
  showCrop();
  placeFinished();
}
/**
 * A prefitted part needs no fitting to be solid: once it is placed (or turned
 * or slid) it is put down as it is, with its colours, ready for the Paint tab.
 * Its paint comes along when it moves, as after any refit.
 */
let placeTimer = 0;
function placeFinished() {
  if (activePoint !== PREFITTED || fittedObject || !accessoryManifold || opening) return;
  clearTimeout(placeTimer);
  placeTimer = window.setTimeout(() => {
    if (activePoint !== PREFITTED || fittedObject || opening) return;
    if (fitting) { placeFinished(); return; }
    void runFit();
  }, 150);
}

for (const id of ['sink', 'spin', 'tilt-x', 'tilt-y', 'dx', 'dy', 'clearance', ...FREE_FIELDS]) {
  $<HTMLInputElement>(id).oninput = () => { clearFitted(); updatePreview(); };
}
$('free-reset').onclick = () => {
  for (const id of FREE_FIELDS) $<HTMLInputElement>(id).value = '0';
  clearFitted();
  updatePreview();
  status('The model is back where it started, on its plug.');
};
let freeMode: 'translate' | 'rotate' = 'translate';
for (const b of document.querySelectorAll<HTMLButtonElement>('#free-mode button')) b.onclick = () => {
  freeMode = b.dataset.mode as 'translate' | 'rotate';
  for (const x of document.querySelectorAll<HTMLButtonElement>('#free-mode button')) x.classList.toggle('active', x === b);
  showGizmo(!!accessoryObject?.visible);
};
$<HTMLSelectElement>('stand').onchange = () => { clearFitted(); updatePreview(); };

// ---------- rotation rings on the accessory ----------
// a click on the accessory shows three rings (red and green tilt it, blue spins it about the magnet axis); dragging a ring
// turns the pivot, which is read back into the sliders so the fit uses exactly what is shown
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setMode('rotate');
gizmo.setSpace('local');
gizmo.setSize(0.9);
scene.add(gizmo.getHelper());
gizmo.addEventListener('dragging-changed', (e) => { controls.enabled = !(e as unknown as { value: boolean }).value; });
gizmo.addEventListener('objectChange', () => {
  const pt = currentPoint();
  if (!pt) return;
  if (gizmo.object === freeFrame || gizmo.object === freeTurn) {
    // read the arrows or rings back into the numbers, in the character's axes
    const set = (id: string, v: number, step: number, limit: number) => { $<HTMLInputElement>(id).value = String(Math.max(-limit, Math.min(limit, Number((Math.round(v / step) * step).toFixed(2))))); };
    if (gizmo.object === freeFrame) {
      const start = new THREE.Matrix4().fromArray(placementMatrix(pt, placement()));
      const c = new THREE.Vector3(...bodyCentre).applyMatrix4(start);
      const ax = characterAxes();
      const d = freeFrame.position.clone().sub(c);
      set('mv-x', d.dot(new THREE.Vector3(...ax.right)), 0.1, 60);
      set('mv-y', d.dot(new THREE.Vector3(...ax.forward)), 0.1, 60);
      set('mv-z', d.dot(new THREE.Vector3(...ax.up)), 0.1, 60);
    } else {
      const e = new THREE.Euler().setFromQuaternion(freeTurn.quaternion, 'ZXY');
      set('turn-z', THREE.MathUtils.radToDeg(e.z), 0.5, 180);
      set('turn-x', -THREE.MathUtils.radToDeg(e.x), 0.5, 180);
      set('turn-y', THREE.MathUtils.radToDeg(e.y), 0.5, 90);
    }
    clearFitted();
    updatePreview();
    return;
  }
  const pl = placement();
  // what is left once the bare frame is taken off the pivot: Rz(spin) · Ry(tilt y) · Rx(tilt x)
  const bare = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(pointFrame(pt, pl.sink, 0, pl.up)));
  const local = bare.invert().multiply(accessoryPivot.quaternion);
  const e = new THREE.Euler().setFromQuaternion(local, 'ZYX');
  const set = (id: string, deg: number, step: number, limit: number) => { $<HTMLInputElement>(id).value = String(Math.max(-limit, Math.min(limit, Math.round(deg / step) * step))); };
  set('tilt-x', THREE.MathUtils.radToDeg(e.x), 0.5, 90);
  set('tilt-y', THREE.MathUtils.radToDeg(e.y), 0.5, 90);
  set('spin', THREE.MathUtils.radToDeg(e.z), 1, 180);
  clearFitted();
  updatePreview();
});
/** Shows the rings on the accessory, or hides them. */
function showGizmo(on: boolean) {
  if (isFace(activePoint)) on = false; // a face piece turns with the spin and tilt sliders
  const free = isFree() && shownFree;
  // a free model: arrows that move it or rings that turn it about its middle; otherwise rings about the magnet
  gizmo.setMode(free ? freeMode : 'rotate');
  gizmo.showX = gizmo.showY = activePoint !== PREFITTED; // a finished part only spins on the plate
  if (on && accessoryObject && accessoryObject.visible) gizmo.attach(free ? (freeMode === 'translate' ? freeFrame : freeTurn) : accessoryPivot);
  else gizmo.detach();
}
for (const id of ['pocket-dia', 'pocket-thick', 'pocket-radial', 'pocket-axial', 'pocket-none', 'pocket-ribs', 'pocket-rib-count', 'pocket-rib-crush', 'pocket-dome', 'pocket-dome-rise']) {
  $<HTMLInputElement>(id).onchange = clearFitted;
}
$<HTMLSelectElement>('point').onchange = (e) => choosePoint((e.target as HTMLSelectElement).value);
function pointHint() {
  const w = POINT_WIDTH[activePoint];
  const input = $<HTMLInputElement>('prep-width');
  input.placeholder = w ? `≈ ${w}` : 'as is';
  input.title = w ? `Empty keeps the model's size; about ${w} mm suits the ${activePoint.replace('_', ' ')}` : 'Empty keeps the model\'s size';
}

/**
 * The paint of the last fit, kept when the accessory is moved, so the next
 * fit of the same accessory takes it over where the accessory now sits.
 */
let carry: { paint: PaintState; frame: number[]; on: ManifoldT; prep: PrepFrame | null } | null = null;
/** the loaded model a prepared accessory came from, and where prepare put it (the loaded model → the accessory's own frame) */
interface PrepFrame { raw: ManifoldT; transform: number[] }
let accessoryPrep: PrepFrame | null = null;
/** the accessory that was fitted, and where its own frame sits in the world (placementMatrix of the fit) */
let fittedFrame: { frame: number[]; on: ManifoldT; prep: PrepFrame | null } | null = null;

function clearFitted() {
  if (paint && fitted && fittedFrame && paint.painted) carry = { paint, ...fittedFrame };
  fittedFrame = null;
  if (fittedObject) { scene.remove(fittedObject); fittedObject.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); fittedObject = null; }
  const gone = [fitted, fittedBand, garmentCut];
  fitted = null;
  garmentCut = null; garmentSplit = null;
  renderSeam();
  showApart();
  cutView.hide();
  // the band goes back to the one the options make, with its tabs at full length
  if (fittedBand && neckBand) showBand(neckBand.band);
  fittedBand = null;
  retire(gone);
  paint = null;
  updatePaintButton();
  $('fit-result').textContent = '';
  if (accessoryObject) accessoryObject.visible = tab !== 'clothing';
  if (ghost) ghost.visible = tab === 'clothing';
  updateExports();
  applyFocus();
  applyContact();
}

/** Paint is open once there is something to paint: a fitted part or a garment, or an accessory, which entering Paint fits where it is. */
function updatePaintButton() {
  const b = $<HTMLButtonElement>('paint-tab-button');
  b.disabled = !paint && !accessoryManifold;
  b.title = paint ? '' : accessoryManifold ? 'Fits the accessory where it is now, then paints it' : 'Load an accessory or make a garment first';
}

/** The export buttons are live when there is a fitted part or a garment, and the panel says what they give. */
function updateExports() {
  updateLibraryButtons();
  for (const id of ['export-3mf', 'export-fitted', 'export-split']) $<HTMLButtonElement>(id).disabled = !paint;
  let info = 'Fit an accessory or make a garment to export it.';
  if (paint) {
    const used = paint.materialsUsed().size;
    const what = fitted ? (activePoint === PREFITTED ? 'The prefitted part' : `The ${activePoint === 'neck' ? 'neck' : activePoint.replace('_', ' ')} accessory`) : 'The garment';
    info = `${what}: ${paint.count.toLocaleString()} faces, ${used} colour${used === 1 ? '' : 's'}.`;
    if (paint.trees.size) info += ` ${paint.trees.size.toLocaleString()} face${paint.trees.size === 1 ? ' is' : 's are'} painted in part, which Bambu Studio, OrcaSlicer and PrusaSlicer read from the 3MF.`;
    if (fittedBand) info += ' The neck band is its own part: a second STL, or a second part in the 3MF.';
    if (!fitted && garmentSplit) info += ' It is in two halves: the 3MF holds them as two objects, set a little apart, and STL gives one file per half (a and b), both saved where you choose for the first.';
    else if (!fitted && garmentKind && $<HTMLSelectElement>('cloth-split').value !== 'none') info += ' It is NOT split: one piece.';
  }
  $('export-info').textContent = info;
}

/** Shows `mesh` as the fitted part, with per-face paint colours: `faceMaterial` when known, else carried over from the part shown before. */
function showFitted(mesh: IndexedMesh, faceMaterial?: Uint8Array, keepPaint = false) {
  const previous = paint;
  paint = new PaintState(mesh, palette);
  // the same part cut another way (`keepPaint`) keeps what was painted on it
  if (faceMaterial && !(keepPaint && previous?.painted)) paint.setFaces(faceMaterial);
  else if (previous?.painted) paint.carryFrom(previous); // by nearest point of the old part's paint
  if (fittedObject) { scene.remove(fittedObject); fittedObject.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); }
  fittedObject = new THREE.Mesh(paint.geometry, fittedMaterial);
  fittedObject.add(paint.backingMesh(backingMaterial));
  scene.add(fittedObject);
  idMap = null;
  if (accessoryObject) accessoryObject.visible = false;
  hideGhost();
  updatePaintButton();
  $('paint-info').textContent = `${(mesh.triangles.length / 3).toLocaleString()} faces.`;
  updateClearButtons();
  updateExports();
  if (focusOn()) frameFitted();
  applyContact();
}

let fitting = false;
/** Fits the accessory where it is placed; true when it worked. The paint of the last fit comes along when only the placement changed. */
async function runFit(): Promise<boolean> {
  if (!accessoryManifold || fitting) return false;
  fitting = true;
  clearFitted();
  status('Fitting…');
  if (tab === 'paint') $('paint-info').textContent = 'Fitting the accessory where it is now…';
  $<HTMLButtonElement>('fit').disabled = true;
  const startedAt = activePoint, startedOn = accessoryManifold;
  await new Promise((r) => setTimeout(r, 20)); // let the status paint
  try {
    // the position or the model changed while the status painted (a finished part's own placing, started just
    // before another position was chosen): that fit was not asked for there
    if (activePoint !== startedAt || accessoryManifold !== startedOn) return false;
    profile.clearance = Number($<HTMLInputElement>('clearance').value);
    const t0 = performance.now();
    let frame: number[];
    if (activePoint === 'neck') {
      const band = await ensureBand();
      if (!band) throw new Error('the neck band could not be made');
      const { point: _p, pocket: _k, up: _u, ...rest } = placement();
      const r = await fitOnNeck(gooseManifold, accessoryManifold, profile, band, rest, neckOptions());
      fitted = r;
      fittedBand = r.band;
      frame = placementMatrix(band.point, rest);
      showBand(r.band); // with its tabs as long as the accessory has room for, or none
      $('neck-info').textContent = band.tabs.length ? (r.tabLength ? `Fitted with ${r.tabLength.toFixed(1)} mm tabs; the slots stop ${SLOT_SKIN} mm short of the accessory's front.` : 'Fitted without tabs: the accessory is too thin for slots, so glue it to the band.') : 'Fitted for gluing to the band.';
    } else if (activePoint === PREFITTED) {
      // already fitted: put down whole beside the character, nothing carved
      const pl = placement();
      frame = placementMatrix(prefittedPoint()!, { ...pl, spin: pl.spin + PREFITTED_SPIN, tilt: [0, 0], sink: 0, up: undefined });
      fitted = placeAsIs(accessoryManifold, frame);
    } else if (isFace(activePoint)) {
      const b = bill();
      if (!b || !accessoryMesh) throw new Error(`the ${character.word} has no bill to fit a ${activePoint} to`);
      const r = await fitFace(gooseManifold, accessoryManifold, accessoryMesh, profile, b, facePlacement());
      fitted = r;
      frame = r.matrix;
      $('face-info').textContent = r.holder;
    } else {
      const pl = placement();
      // placed freely: the model where it was moved to, its plug on the magnet
      fitted = pl.model && accessoryBody
        ? await fitAccessory(gooseManifold, accessoryBody, profile, pl, accessoryMount)
        : await fitAccessory(gooseManifold, accessoryManifold, profile, { ...pl, model: undefined });
      frame = pl.model && accessoryBody ? pl.model : placementMatrix(profile.points[pl.point], pl);
    }
    const tagged = modelTags ? fromManifoldTagged(fitted.solid, modelTags.firstID, modelTags.count, modelTags.fallback) : null;
    showFitted(fitted.mesh, tagged?.faceMaterial);
    let carried = '';
    if (carry && paint) {
      if (carry.on === accessoryManifold && activePoint === PREFITTED && sameArray(carry.paint.mesh.triangles, paint.mesh.triangles)) {
        // a finished part only turned or slid: the same faces, so the paint goes back face for face, exactly
        paint.restore(carry.paint.faceMaterial, carry.paint.trees);
        paint.recolor();
        updatePaintInfo();
        carried = ' The paint moved with it.';
      } else if (carry.on === accessoryManifold) {
        status('Moving the paint with it…');
        await new Promise((r) => setTimeout(r, 20));
        // a point of the new fit → the accessory's own frame → where that was on the old fit
        const m = new THREE.Matrix4().fromArray(carry.frame).multiply(new THREE.Matrix4().fromArray(frame).invert()).elements;
        paint.transferFrom(carry.paint, (p) => [
          m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
          m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
          m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
        ]);
        updatePaintInfo();
        carried = ' The paint moved with it.';
      } else if (carry.prep && accessoryPrep && carry.prep.raw === accessoryPrep.raw) {
        // the same model prepared another way (turned, scaled, filled, plugged, a puck added or moved): the paint
        // follows the model itself; what prepare added takes the colour nearest to it
        status('Moving the paint onto the model as it is prepared now…');
        await new Promise((r) => setTimeout(r, 20));
        // a point of the new fit → the accessory's frame now → the loaded model → the accessory's frame then → the old fit
        const m = new THREE.Matrix4().fromArray(carry.frame).multiply(new THREE.Matrix4().fromArray(carry.prep.transform))
          .multiply(new THREE.Matrix4().fromArray(accessoryPrep.transform).invert()).multiply(new THREE.Matrix4().fromArray(frame).invert()).elements;
        paint.transferFrom(carry.paint, (p) => [
          m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
          m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
          m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
        ]);
        updatePaintInfo();
        carried = ' The paint followed the model through the new prepare settings.';
      } else carried = ' The accessory itself changed since it was painted, so paint added to it was not carried over.';
    }
    carry = null;
    fittedFrame = { frame, on: accessoryManifold, prep: accessoryPrep };
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    if (activePoint === PREFITTED) $('fit-result').textContent = `Placed as it is beside the ${character.word}: ${fitted.volumeAfter.toFixed(0)} mm³, ${fitted.bodies} bod${fitted.bodies === 1 ? 'y' : 'ies'}. Paint it on the Paint tab, or save it to the library.`;
    else $('fit-result').textContent = `Fitted in ${secs} s: ${fitted.volumeBefore.toFixed(0)} → ${fitted.volumeAfter.toFixed(0)} mm³, ${fitted.bodies} body.` + roofNote(fitted.roof) + (fittedBand ? ' The band is a separate part: Export gives both.' : '') + (fitted.warnings.length ? ` Warnings: ${fitted.warnings.join('; ')}` : '');
    updateExports();
    status(activePoint === PREFITTED ? `Placed beside the ${character.word}, ready to paint.${carried}` : `Fit done.${carried} Export on the right, or adjust and fit again.`);
    return true;
  } catch (err) {
    status(`Fit failed: ${(err as Error).message}`);
    if (tab === 'paint') $('paint-info').textContent = 'The fit failed: see the status line, then adjust on the Accessory tab.';
    return false;
  } finally {
    fitting = false;
    $<HTMLButtonElement>('fit').disabled = false;
  }
}
$('fit').onclick = () => { void runFit(); };

/** A pocket-end select's choice: a dome's style, or false for a flat end. */
function domeChoice(id: string): 'pointed' | 'rounded' | false {
  const v = $<HTMLSelectElement>(id).value;
  return v === 'pointed' || v === 'rounded' ? v : false;
}

/** What became of a pocket's domed roof, for the fit's and the hole's result lines. */
function roofNote(roof: { height: number; full: boolean; flat: number } | undefined): string {
  if (!roof) return '';
  if (roof.full) return ` The pocket has a domed end peaking ${roof.height.toFixed(1)} mm past it, so it prints facing down without supports.`;
  if (roof.height > 0) return ` The part is thin behind the magnet, so the pocket's dome is cut flat ${roof.height.toFixed(1)} mm up, leaving a ${roof.flat.toFixed(1)} mm flat top to bridge${roof.flat > 5 ? ' (a thicker part or a taller puck lets it reach its peak)' : ''}.`;
  return ' The pocket kept a flat end: there is no room behind the magnet for a dome, or the pocket does not face down as it prints.';
}

/** STL: the fitted part (plus the neck band as a second file), or a garment, one file per half when it is split. */
$('export-fitted').onclick = () => {
  if (!paint) return;
  if (!fitted && garmentSplit) { downloadAll(halvesOfMesh(paint.mesh, garmentSplit).map((h, i) => [`${garmentName}.${'ab'[i]}.stl`, serializeStl(h.mesh)])); return; }
  const files: [string, Uint8Array][] = [[`${exportName()}.stl`, serializeStl(paint.mesh)]];
  if (fittedBand) files.push(['accessory.neck.band.stl', serializeStl(fromManifold(fittedBand))]);
  downloadAll(files);
};

// ---------- paint ----------
let paint: PaintState | null = null;
const DEFAULT_PALETTE: Material[] = [
  { name: 'Base', color: '#e9dcc3' },
  { name: 'Black', color: '#222222' },
  { name: 'Orange', color: '#f28c28' },
  { name: 'Red', color: '#d03b2f' },
];
const palette: Material[] = DEFAULT_PALETTE.map((m) => ({ ...m }));
let activeMaterial = 1;
/** Replaces the palette (the paint state shares the array, so it recolours too). */
function setPalette(materials: Material[]) {
  palette.splice(0, palette.length, ...materials.map((m) => ({ ...m })));
  activeMaterial = Math.min(1, palette.length - 1);
  renderPalette();
  paint?.recolor();
}

function renderPalette() {
  const el = $('palette');
  el.innerHTML = '';
  palette.forEach((m, i) => {
    const sw = document.createElement('div');
    sw.className = 'swatch' + (i === activeMaterial ? ' active' : '');
    const color = document.createElement('input');
    color.type = 'color'; color.value = m.color;
    color.oninput = () => { m.color = color.value; paint?.recolor(); };
    const name = document.createElement('input');
    name.type = 'text'; name.value = m.name; name.title = 'Filament name, as it will appear in the 3MF';
    name.onchange = () => { m.name = name.value; };
    sw.append(color, name);
    sw.onclick = (e) => { if (e.target === sw || e.target === color) { activeMaterial = i; renderPalette(); } };
    el.appendChild(sw);
  });
}
$('palette-add').onclick = () => { palette.push({ name: `Colour ${palette.length + 1}`, color: '#4f8bd6' }); activeMaterial = palette.length - 1; renderPalette(); };
$('fill-all').onclick = () => { if (paint) { paint.snapshot(); paint.fillAll(activeMaterial); } };
$('undo').onclick = () => { if (paint && !paint.undo()) status('Nothing to undo.'); };
$('refine').onclick = async () => {
  if (!paint) return;
  const len = Number($<HTMLInputElement>('refine-len').value);
  status('Refining…');
  await new Promise((r) => setTimeout(r, 20));
  try {
    // the paint rides along as material runs, so every new face keeps its parent's colour
    const { Manifold } = await manifold();
    const firstID = Manifold.reserveIDs(palette.length);
    const baked = paint.baked(); // paint inside faces becomes faces of its own first
    const m = await toManifoldTagged(baked.mesh, baked.faceMaterial, firstID);
    const fine = m.refineToLength(len);
    const refined = fromManifoldTagged(fine, firstID, palette.length);
    release(m, fine);
    showFitted(refined.mesh, refined.faceMaterial);
    status(`Refined to ${(refined.mesh.triangles.length / 3).toLocaleString()} faces.`);
  } catch (err) {
    status(`Refine failed: ${(err as Error).message}`);
  }
};
/** Palette index → the slicer's paint state: 0 leaves the base to the object's own filament (1), colour n is filament n + 1. */
const paintState = (m: number) => (m === 0 ? 0 : m + 1);
/** The painted part for a 3MF: the mesh with slicer paint codes (paint inside faces kept as is), or, unticked, the paint made into faces. */
function paintedForExport(): { mesh: IndexedMesh; faceMaterial: Uint8Array; paintCodes?: string[] } {
  if (!paint) throw new Error('nothing to export');
  if ($<HTMLInputElement>('export-subtri').checked) return { mesh: paint.mesh, faceMaterial: paint.faceMaterial, paintCodes: paint.paintCodes(paintState) };
  const b = paint.baked();
  return { mesh: b.mesh, faceMaterial: b.faceMaterial };
}
/** The painted part as a 3MF with its colours (and the neck band as a second part), and what to say about it. */
function painted3mf(): { bytes: Uint8Array; note: string } {
  if (!paint) throw new Error('nothing to export');
  const used = paint.materialsUsed();
  const names = palette.filter((_, i) => used.has(i)).map((m) => m.name).join(', ');
  const part = paintedForExport();
  if (!fitted && garmentSplit) {
    // a split garment: each half an object of its own, with the paint that is on it
    const halves = halvesOfMesh(part.mesh, garmentSplit, part.faceMaterial, part.paintCodes);
    // set apart across the cut, so a slicer shows two pieces and not one garment
    const [nx, ny] = garmentSplit.normal, level = Math.hypot(nx, ny) || 1, APART = 6;
    const parts = halves.map((h, i) => {
      const positions = Float32Array.from(h.mesh.positions), dx = ((i ? -1 : 1) * APART * nx) / level, dy = ((i ? -1 : 1) * APART * ny) / level;
      for (let v = 0; v < positions.length; v += 3) { positions[v] += dx; positions[v + 1] += dy; }
      return { name: `${garmentName} half ${'AB'[i]}`, material: 0, mesh: { positions, triangles: h.mesh.triangles }, faceMaterial: h.faceMaterial, paintCodes: h.perFace };
    });
    return { bytes: write3mfParts(parts, palette, garmentName, true), note: `3MF exported with the two halves as separate objects, ${2 * APART} mm apart, with colours: ${names}.` };
  }
  if (fittedBand) {
    // the painted accessory and the band as two parts of one object
    const parts = [{ name: 'Accessory', material: 0, ...part }, { name: 'Neck band', mesh: fromManifold(fittedBand), material: 0 }];
    return { bytes: write3mfParts(parts, palette, `goose ${activePoint} accessory`), note: `3MF exported with colours: ${names}, and the neck band as a second part.` };
  }
  return {
    bytes: write3mf(part.mesh, palette, part.faceMaterial, `goose ${activePoint} accessory`, part.paintCodes),
    note: `3MF exported with colours: ${names}. Map them to filaments in your slicer${part.paintCodes ? ` (filament ${palette.length > 1 ? `1 to ${palette.length}` : '1'} in palette order)` : ''}.`,
  };
}
$('export-3mf').onclick = () => {
  if (!paint) return;
  const r = painted3mf();
  download(`${exportName()}.3mf`, r.bytes);
  status(r.note);
};
/** The fitted part's file name: the garment's when one was made, else the accessory's point. */
const exportName = () => (garmentName && !fitted ? garmentName : activePoint === PREFITTED ? `${stripExt((flatDesign ? flatName : rawName) || 'accessory')}.painted` : `accessory.${activePoint}.fitted`);
$('export-split').onclick = async () => {
  if (!paint) return;
  const depth = Number($<HTMLInputElement>('split-depth').value) || 1.2;
  status('Splitting by colour…');
  $<HTMLButtonElement>('export-split').disabled = true;
  await new Promise((r) => setTimeout(r, 20));
  try {
    const t0 = performance.now();
    const baked = paint.baked();
    const r = await splitByMaterial(baked.mesh, baked.faceMaterial, palette.length, { depth });
    const parts = r.parts.map((p) => ({ name: palette[p.material].name, mesh: p.mesh, material: p.material }));
    if (fittedBand) parts.push({ name: 'Neck band', mesh: fromManifold(fittedBand), material: 0 });
    download(`${exportName()}.parts.3mf`, write3mfParts(parts, palette, `goose ${activePoint} accessory`));
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $('split-info').textContent = `${parts.length} parts in ${secs} s: ${r.parts.map((p) => `${palette[p.material].name} ${p.volume.toFixed(0)} mm³`).join(', ')}.` + (r.warnings.length ? ` ${r.warnings.join('; ')}.` : '');
    status(`Exported one part per colour (${parts.length}); the slicer loads them as one object.`);
  } catch (err) {
    status(`Split failed: ${(err as Error).message}`);
  } finally {
    $<HTMLButtonElement>('export-split').disabled = false;
  }
};
renderPalette();

// ---------- focus view: the goose and its markers out of the way, the camera on the accessory ----------
// the Hide goose button over the view; it applies on every tab but Hole, where the goose is what you click
let focus = false;
const focusOn = () => focus && tab !== 'hole';
let savedView: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;
/** The part on its own: fitted, placed, or the wrap preview. */
function focusSubject(): THREE.Object3D | null {
  return fittedObject ?? (accessoryObject && accessoryObject.visible ? accessoryRoot : null) ?? (ghost && ghost.visible ? ghost : null);
}
/** Hides or shows everything that is not the part; the camera frames the part when the goose goes, and comes back after. */
function applyFocus() {
  const on = focusOn() && !!focusSubject();
  if (gooseObject) gooseObject.visible = !on && tab !== 'goose';
  markers.visible = !on && tab !== 'goose' && tab !== 'clothing';
  if (pickMarker) pickMarker.visible = !on;
  grid.visible = !on;
  if (bandObject) bandObject.visible = !on && activePoint === 'neck';
  if (on && !savedView) {
    savedView = { position: camera.position.clone(), target: controls.target.clone() };
    frameFitted();
  } else if (!on && savedView) {
    camera.position.copy(savedView.position);
    controls.target.copy(savedView.target);
    savedView = null;
  }
}
/** Everything shown that the view should take in: the part alone when the goose is hidden. */
function subjectBox(): THREE.Box3 {
  const box = new THREE.Box3();
  if (tab === 'goose' && (slotsBuilt || figureBuilt)) return box.setFromObject(slotsGroup);
  const part = focusSubject();
  if (focusOn() && part) return box.setFromObject(part);
  for (const o of [gooseObject, part, bandObject && bandObject.visible ? bandObject : null]) if (o) box.expandByObject(o);
  return box;
}
/** Points the camera along `dir` (from the subject towards the camera; the current direction when not given) at a distance that fits the subject in the view. */
function frameView(dir?: THREE.Vector3) {
  const box = subjectBox();
  if (box.isEmpty()) return;
  const centre = box.getCenter(new THREE.Vector3());
  const radius = Math.max(5, box.getSize(new THREE.Vector3()).length() / 2);
  const d = (dir ?? camera.position.clone().sub(controls.target)).clone().normalize();
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  const dist = (radius / Math.sin(Math.min(vfov, hfov) / 2)) * 1.05;
  controls.target.copy(centre);
  camera.position.copy(centre).addScaledVector(d, dist);
  controls.update();
  idMap = null;
}
/** Frames the part, keeping the camera's direction. */
function frameFitted() { frameView(); }
$('focus').onclick = () => {
  focus = !focus;
  const b = $('focus');
  b.classList.toggle('on', focus);
  b.setAttribute('aria-pressed', String(focus));
  b.textContent = focus ? `Show ${character.word}` : `Hide ${character.word}`;
  applyFocus();
};
// views from the goose's own front, side and top (the goose is turned on its base, so these follow it, not the axes)
{
  const f = () => { const v = forwardOnGoose(); return new THREE.Vector3(v[0], v[1], 0); };
  const left = () => { const v = forwardOnGoose(); return new THREE.Vector3(-v[1], v[0], 0); };
  const up = new THREE.Vector3(0, 0, 1);
  $('view-iso').onclick = () => frameView(f().multiplyScalar(0.75).addScaledVector(left(), -0.5).addScaledVector(up, 0.5));
  $('view-front').onclick = () => frameView(f().addScaledVector(up, 0.08));
  $('view-side').onclick = () => frameView(left().addScaledVector(up, 0.08));
  $('view-top').onclick = () => frameView(up.clone().addScaledVector(f(), -0.02));
  $('view-fit').onclick = () => frameView();
}

// ---------- moving the magnet: a click on the model says where it should be ----------
function setMoveMode(on: boolean) {
  moveMode = on;
  $('move-mount').classList.toggle('active', on);
  $('move-mount').textContent = on ? (isFree() ? 'Click the spot that goes on the plug (Esc stops)' : 'Click the model where the magnet goes (Esc stops)') : moveWords();
  if (on) showGizmo(false);
}
$('move-mount').onclick = () => setMoveMode(!moveMode);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && moveMode) setMoveMode(false); });
/** Puts the magnet under a world point on the accessory: the puck or the picture's mount moves there, or a plain model slides. */
async function moveMountTo(world: THREE.Vector3) {
  const pt = currentPoint();
  if (isFree() && pt && accessoryObject) {
    // a free model moves so the spot clicked sits on the middle of the plug's top (the magnet's mouth without a plug)
    const pl = placement();
    const top = accessoryMount ? accessoryMount.boundingBox().max[2] : 0;
    const target = new THREE.Vector3(0, 0, top).applyMatrix4(new THREE.Matrix4().fromArray(pointFrame(pt, pl.sink, pl.spin, pl.up)));
    const d = target.sub(world);
    const ax = characterAxes();
    const clamp = (v: number) => Math.max(-60, Math.min(60, Math.round(v * 10) / 10));
    const { move } = freeValues();
    $<HTMLInputElement>('mv-x').value = String(clamp(move[0] + d.dot(new THREE.Vector3(...ax.right))));
    $<HTMLInputElement>('mv-y').value = String(clamp(move[1] + d.dot(new THREE.Vector3(...ax.forward))));
    $<HTMLInputElement>('mv-z').value = String(clamp(move[2] + d.dot(new THREE.Vector3(...ax.up))));
    clearFitted();
    updatePreview();
    setMoveMode(false);
    status(accessoryMount ? 'The model moved so that spot sits on top of the plug. Fit again.' : 'The model moved so that spot sits on the magnet. Fit again.');
    return;
  }
  accessoryPivot.updateMatrixWorld(true);
  const p = accessoryPivot.worldToLocal(world.clone());
  const pl = placement();
  const dx = p.x - pl.offset[0], dy = p.y - pl.offset[1]; // in the model's own frame, from the magnet at its origin
  if (flatDesign && flatResult) {
    const o = flatOptions();
    if (o.mount.kind === 'none') { status('This picture has no magnet mount; choose a puck or the plate first.'); return; }
    flatMountAt = o.mount.orientation === 'standing' ? [flatResult.mountAt[0] + dx, flatResult.mountAt[1]] : [flatResult.mountAt[0] + dx, flatResult.mountAt[1] + dy];
    await buildFlatNow();
    status(`Mount moved to (${flatMountAt.map((v) => v.toFixed(1)).join(', ')}) on the picture. Fit again.`);
  } else if (rawModel && preparedPuckAt) {
    puckAt = [preparedPuckAt[0] + dx, preparedPuckAt[1] + dy];
    await applyPrepare();
    status($<HTMLSelectElement>('prep-puck-attach').value === 'behind' ? `Puck moved along the model's back to x ${puckAt[0].toFixed(1)}. Fit again.` : `Puck moved under (${puckAt.map((v) => v.toFixed(1)).join(', ')}) of the model. Fit again.`);
  } else if (accessoryObject) {
    const clamp = (v: number) => Math.max(-30, Math.min(30, Math.round(v * 2) / 2));
    $<HTMLInputElement>('dx').value = String(clamp(pl.offset[0] - dx));
    $<HTMLInputElement>('dy').value = String(clamp(pl.offset[1] - dy));
    clearFitted();
    updatePreview();
    status('The model slid so that spot sits over the magnet. Fit again.');
  }
}


// ---------- the brush: dabs along a stroke, on the surface the camera sees ----------
type BrushShape = 'circle' | 'square' | 'sphere';
let brushShape: BrushShape = 'circle';
const brushRadius = () => Number($<HTMLInputElement>('brush').value);
/** a stroke under way: where the pointer was at the last dab, on screen */
let stroke: { last: [number, number]; changed: boolean } | null = null;
/** where the last stroke ended, for Shift-click lines */
let lastStrokeEnd: [number, number] | null = null;
/** Space held: the left button pans */
let spacePan = false;
const v3 = new THREE.Vector3();
/** The point of the part under a screen point, and its face: from the face map, the ray met with that face's plane. */
function surfaceAt(x: number, y: number): { point: THREE.Vector3; face: number } | null {
  if (!paint) return null;
  const f = faceAt(x, y);
  if (f < 0 || f >= paint.count) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1), camera);
  const n = paint.faceNormals, c = paint.centroids;
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(n[f * 3], n[f * 3 + 1], n[f * 3 + 2]), new THREE.Vector3(c[f * 3], c[f * 3 + 1], c[f * 3 + 2]));
  const point = raycaster.ray.intersectPlane(plane, new THREE.Vector3()) ?? new THREE.Vector3(c[f * 3], c[f * 3 + 1], c[f * 3 + 2]);
  return { point, face: f };
}
/** Millimetres per screen pixel at a world point. */
function mmPerPixel(p: THREE.Vector3): number {
  const dist = Math.max(0.01, camera.position.distanceTo(p));
  return (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / Math.max(1, view.clientHeight);
}
/**
 * Whether the camera sees a point of face f: nothing drawn in front of it at
 * its pixel. The face drawn there is f itself or a neighbour, or lies behind
 * the point (within a pixel or so), as the face map says.
 */
function pointVisible(ids: Int32Array, w: number, h: number) {
  const p = paint!, n = p.faceNormals, c = p.centroids, cam = camera.position;
  const perMm = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / Math.max(1, h); // mm per pixel, per mm away
  return (f: number, x: number, y: number, z: number): boolean => {
    v3.set(x, y, z).project(camera);
    const px = Math.floor(((v3.x + 1) / 2) * w), py = Math.floor(((1 - v3.y) / 2) * h);
    if (px < 0 || py < 0 || px >= w || py >= h || v3.z > 1) return false;
    const g = ids[py * w + px];
    if (g < 0 || g === f || g >= p.count || p.touches(f, g)) return true;
    // where the sight line to the point meets the plane of the face drawn there: beyond the point, or about at it, is fine
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z, len = Math.hypot(dx, dy, dz);
    const denom = n[g * 3] * dx + n[g * 3 + 1] * dy + n[g * 3 + 2] * dz;
    if (Math.abs(denom) < 1e-9 * len) return true;
    const t = (n[g * 3] * (c[g * 3] - cam.x) + n[g * 3 + 1] * (c[g * 3 + 1] - cam.y) + n[g * 3 + 2] * (c[g * 3 + 2] - cam.z)) / denom;
    const tol = Math.max(0.03, 1.5 * perMm * len);
    return t * len >= len - tol;
  };
}
/** Paints the brush at screen points (a stroke's dabs), in `material`. */
function brushAt(points: [number, number][], material: number) {
  const map = faceMap();
  if (!paint || !map) return;
  const centres: THREE.Vector3[] = [], seeds: number[] = [];
  for (const [x, y] of points) { const s = surfaceAt(x, y); if (s) { centres.push(s.point); seeds.push(s.face); } }
  if (!centres.length) return;
  const r = brushRadius();
  const q = camera.quaternion;
  const axes = {
    right: new THREE.Vector3(1, 0, 0).applyQuaternion(q).toArray(),
    up: new THREE.Vector3(0, 1, 0).applyQuaternion(q).toArray(),
    forward: new THREE.Vector3(0, 0, -1).applyQuaternion(q).toArray(),
  };
  const px = mmPerPixel(centres[0]);
  const seen = brushShape !== 'sphere';
  const n = paint.brush(centres, r, material, {
    shape: brushShape,
    axes,
    // a circle or square reaches as deep as a surface 70° to the view still lies in it
    depth: Math.max(3 * r, 4 * px),
    seeds,
    facing: seen ? frontFacing : undefined,
    visible: seen ? pointVisible(map.ids, map.w, map.h) : undefined,
    visibleEdge: Math.max(0.01, 0.75 * px),
  });
  // the counts under the view are a pass over every face: once at the end of the stroke, not at every dab
  if (n) { if (stroke) stroke.changed = true; else updatePaintInfo(); }
}
/** Dabs from screen point a to b, spaced a fraction of the brush apart (just b when `from` is false). */
function strokeTo(a: [number, number], b: [number, number], from = true) {
  const s = surfaceAt(b[0], b[1]) ?? surfaceAt(a[0], a[1]);
  const rPx = s ? brushRadius() / mmPerPixel(s.point) : 10;
  const step = Math.max(1, rPx * 0.35);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const k = from ? Math.ceil(len / step) : 0;
  const pts: [number, number][] = k ? [] : [b];
  for (let i = 1; i <= k; i++) pts.push([a[0] + ((b[0] - a[0]) * i) / k, a[1] + ((b[1] - a[1]) * i) / k]);
  const material = paintTool === 'eraser' ? 0 : activeMaterial;
  for (let i = 0; i < pts.length; i += 12) brushAt(pts.slice(i, i + 12), material);
}
/** The colour under a screen point becomes the one painted with. */
function pickColourAt(x: number, y: number): boolean {
  if (!paint || !fittedObject) return false;
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1), camera);
  const t = raycaster.intersectObject(fittedObject)[0]?.faceIndex ?? -1;
  if (t < 0 || paint.triFace[t] < 0) { status('Click on the part to pick its colour.'); return false; }
  activeMaterial = paint.materialAt(paint.triFace[t], paint.triLeaf[t]);
  renderPalette();
  status(`Painting with ${palette[activeMaterial]?.name ?? 'that colour'}.`);
  return true;
}
function setBrushShape(shape: BrushShape) {
  brushShape = shape;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#brush-shape button')) b.classList.toggle('active', b.dataset.shape === shape);
  drawOverlay();
}
for (const b of document.querySelectorAll<HTMLButtonElement>('#brush-shape button')) b.onclick = () => setBrushShape(b.dataset.shape as BrushShape);
/** Draws the brush's outline at the hover point: its size on the surface under it, as the camera sees it. */
function drawBrushCursor(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const s = surfaceAt(x, y);
  if (!s) return;
  const rPx = brushRadius() / mmPerPixel(s.point);
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = paintTool === 'eraser' ? '#ffffff' : palette[activeMaterial]?.color ?? '#f2b84b';
  ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 2;
  if (brushShape === 'sphere') ctx.setLineDash([4, 3]);
  ctx.beginPath();
  if (brushShape === 'square') ctx.rect(x - rPx, y - rPx, 2 * rPx, 2 * rPx);
  else ctx.arc(x, y, Math.max(0.75, rPx), 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
function updatePaintInfo() {
  if (!paint) return;
  const split = paint.trees.size;
  $('paint-info').textContent = `${paint.count.toLocaleString()} faces, ${paint.paintedFaces.toLocaleString()} painted` + (split ? `, ${split.toLocaleString()} of them in part.` : '.');
  updateExports();
}

// ---------- paint tools: bucket, corners, text ----------
type PaintTool = 'brush' | 'eraser' | 'bucket' | 'pick' | 'corners' | 'text' | 'image';
let paintTool: PaintTool = 'brush';
const overlay = $<HTMLCanvasElement>('overlay');
let corners: [number, number][] = [];
let hover: [number, number] | null = null;
interface StampLayer { color: RGB; contours: Contour[]; rule: CanvasFillRule; path: Path2D }
/** The picture, as layers in painting order (later ones on top), in its own units with y up. */
let stamp: { name: string; width: number; cx: number; cy: number; layers: StampLayer[] } | null = null;
let stampRaster: Raster | null = null;
let stampSettings: Partial<ImageSettings> = {};
function setPaintTool(t: PaintTool) {
  paintTool = t;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#paint-tools button')) b.classList.toggle('active', b.dataset.tool === t);
  // the eraser is the brush in the base colour, with the brush's settings
  for (const x of ['brush', 'bucket', 'pick', 'corners', 'text', 'image']) $(`tool-${x}`).classList.toggle('hidden', x !== (t === 'eraser' ? 'brush' : t));
  if (t !== 'corners') clearCorners();
  drawOverlay();
}
for (const b of document.querySelectorAll<HTMLButtonElement>('#paint-tools button')) b.onclick = () => setPaintTool(b.dataset.tool as PaintTool);

// which face is under each pixel: rendered once per camera position, on demand
let idMap: { ids: Int32Array; w: number; h: number } | null = null;
controls.addEventListener('change', () => { idMap = null; });
function faceMap() {
  if (!fittedObject) return null;
  const w = view.clientWidth, h = view.clientHeight;
  if (!idMap || idMap.w !== w || idMap.h !== h) idMap = { ids: faceIdMap(renderer, camera, fittedObject, w, h), w, h };
  return idMap;
}
const faceAt = (x: number, y: number) => { const m = faceMap(); if (!m) return -1; const xi = Math.round(x), yi = Math.round(y); return xi < 0 || yi < 0 || xi >= m.w || yi >= m.h ? -1 : m.ids[yi * m.w + xi]; };
const local = (e: { clientX: number; clientY: number }): [number, number] => { const r = renderer.domElement.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
/** Where a face's centre lands on screen. */
function centroidOnScreen(f: number): [number, number] {
  const c = paint!.centroids;
  const v = new THREE.Vector3(c[f * 3], c[f * 3 + 1], c[f * 3 + 2]).project(camera);
  return [((v.x + 1) / 2) * view.clientWidth, ((1 - v.y) / 2) * view.clientHeight];
}
function frontFacing(f: number): boolean {
  const c = paint!.centroids, n = paint!.faceNormals;
  const dx = c[f * 3] - camera.position.x, dy = c[f * 3 + 1] - camera.position.y, dz = c[f * 3 + 2] - camera.position.z;
  return n[f * 3] * dx + n[f * 3 + 1] * dy + n[f * 3 + 2] * dz < 0;
}
/** Screen pixels per millimetre at the depth of a face (the centre of the part when none is given). */
function pixelsPerMm(f: number): number {
  let p: THREE.Vector3;
  if (f >= 0 && paint) { const c = paint.centroids; p = new THREE.Vector3(c[f * 3], c[f * 3 + 1], c[f * 3 + 2]); }
  else if (fittedObject) p = new THREE.Box3().setFromObject(fittedObject).getCenter(new THREE.Vector3());
  else p = controls.target.clone();
  const dist = Math.max(1, camera.position.distanceTo(p));
  return (view.clientHeight / 2) / (dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
}
/** A screen mask as labels: `activeMaterial` where `inMask`, else nothing. */
function maskLabels(inMask: (x: number, y: number) => boolean): Int16Array {
  const w = view.clientWidth, h = view.clientHeight, labels = new Int16Array(w * h).fill(-1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inMask(x, y)) labels[y * w + x] = activeMaterial;
  return labels;
}
/** Labels from a canvas drawn over the view: `material` where its alpha passes half, others left as they are. */
function canvasLabels(ctx: CanvasRenderingContext2D, labels: Int16Array, material: number) {
  const w = view.clientWidth, h = view.clientHeight;
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] > 127) labels[i] = material;
}
/**
 * Paints a screen stamp (a palette index per pixel, −1 for none) onto the
 * faces that show under it, splitting faces where its colours change, so it
 * needs no Refine. Faces too small to own a pixel come along from the ring
 * around the ones that do.
 */
function paintStamp(labels: Int16Array, what: string) {
  const map = faceMap();
  if (!map || !paint) return;
  const { ids, w, h } = map;
  const p = paint;
  const seen = new Set<number>();
  for (let i = 0; i < w * h; i++) {
    if (labels[i] < 0) continue;
    // the pixel and its neighbours, so faces along the stamp's edge are in too
    for (const j of [i, i - 1, i + 1, i - w, i + w]) { const f = ids[j]; if (j >= 0 && j < w * h && f >= 0 && f < p.count) seen.add(f); }
  }
  const adj = p.faceAdjacency;
  const candidates = new Set<number>();
  for (const f of seen) {
    if (frontFacing(f)) candidates.add(f);
    for (let k = 0; k < 3; k++) { const g = adj[f * 3 + k]; if (g >= 0 && !seen.has(g) && frontFacing(g)) candidates.add(g); }
  }
  const v = new THREE.Vector3();
  const stampView: StampView = {
    project: (x, y, z) => { v.set(x, y, z).project(camera); return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h]; },
    visible: (f, x, y) => { const g = ids[Math.floor(y) * w + Math.floor(x)]; return g === f || (g >= 0 && p.touches(f, g)); },
  };
  paint.snapshot();
  const t0 = performance.now();
  const n = paint.paintLabels({ labels, width: w, height: h }, stampView, candidates);
  updatePaintInfo();
  const ms = performance.now() - t0;
  status(n ? `${what}: ${n.toLocaleString()} faces painted${paint.trees.size ? ', split where the edge crosses them' : ''} (${ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`}).` : `${what}: nothing under it. Point at the part, or zoom in.`);
}
const textOptions = () => ({
  text: $<HTMLInputElement>('text-value').value,
  size: Number($<HTMLInputElement>('text-size').value),
  angle: Number($<HTMLInputElement>('text-angle').value),
  font: $<HTMLSelectElement>('text-font').value,
});
/** Draws the text into a 2D context at a screen point, as the stamp and the preview do. */
function placeText(ctx: CanvasRenderingContext2D, x: number, y: number, fontPx: number, mode: 'fill' | 'stroke') {
  const o = textOptions();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(THREE.MathUtils.degToRad(-o.angle));
  ctx.font = o.font.replace('1px', `${fontPx.toFixed(1)}px`);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (mode === 'fill') { ctx.fillStyle = '#fff'; ctx.fillText(o.text, 0, 0); }
  else { ctx.lineWidth = 1.5; ctx.strokeStyle = '#f2b84b'; ctx.strokeText(o.text, 0, 0); ctx.fillStyle = 'rgba(242,184,75,0.25)'; ctx.fillText(o.text, 0, 0); }
  ctx.restore();
}
function stampText(x: number, y: number) {
  const o = textOptions();
  if (!o.text.trim()) { status('Type some text first.'); return; }
  const f = faceAt(x, y);
  if (f < 0) { status('Point at the part to stamp the text on it.'); return; }
  const w = view.clientWidth, h = view.clientHeight;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  placeText(ctx, x, y, o.size * pixelsPerMm(f), 'fill');
  const labels = new Int16Array(w * h).fill(-1);
  canvasLabels(ctx, labels, activeMaterial);
  paintStamp(labels, `"${o.text}"`);
}
function applyCorners() {
  if (corners.length < 3) { status('Click at least three corners first.'); return; }
  const poly = corners;
  paintStamp(maskLabels((x, y) => insidePolygon(poly, x + 0.5, y + 0.5)), `${poly.length} corners`);
  clearCorners();
}
function clearCorners() {
  corners = [];
  $<HTMLButtonElement>('corners-apply').disabled = true;
  $('corners-info').textContent = 'No corners yet.';
  drawOverlay();
}
$('corners-apply').onclick = applyCorners;
$('corners-clear').onclick = clearCorners;
window.addEventListener('keydown', (e) => {
  if (tab !== 'paint' || paintTool !== 'corners' || (e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'Escape') clearCorners();
  if (e.key === 'Enter') applyCorners();
});
/** The 2D layer over the view: the corners so far and the text about to be stamped. */
function drawOverlay() {
  const w = view.clientWidth, h = view.clientHeight;
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; }
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  if (tab !== 'paint' || !paint) return;
  if (paintTool === 'corners' && corners.length) {
    ctx.beginPath();
    corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (hover) ctx.lineTo(hover[0], hover[1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(242,184,75,0.18)'; ctx.fill();
    ctx.strokeStyle = '#f2b84b'; ctx.lineWidth = 1.5; ctx.stroke();
    for (const [x, y] of corners) { ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = '#f2b84b'; ctx.fill(); }
  }
  if ((paintTool === 'brush' || paintTool === 'eraser') && hover && !spacePan) drawBrushCursor(ctx, hover[0], hover[1]);
  if (paintTool === 'text' && hover) {
    const f = faceAt(hover[0], hover[1]);
    placeText(ctx, hover[0], hover[1], textOptions().size * pixelsPerMm(f), 'stroke');
  }
  if (paintTool === 'image' && hover && stamp) {
    const f = faceAt(hover[0], hover[1]);
    ctx.save();
    ctx.globalAlpha = 0.7;
    placeStamp(ctx, hover[0], hover[1], pixelsPerMm(f), (layer) => { ctx.fillStyle = hex(layer.color); ctx.fill(layer.path, layer.rule); });
    ctx.restore();
    // the outline, so it shows on a part of the same colour
    placeStamp(ctx, hover[0], hover[1], pixelsPerMm(f), (layer, scale) => { ctx.lineWidth = 1.2 / scale; ctx.strokeStyle = '#f2b84b'; ctx.stroke(layer.path); });
  }
}

// ---------- image stamp: a picture painted onto the part as the camera sees it ----------
function setStamp(name: string, layers: Omit<StampLayer, 'path'>[]) {
  const all = layers.flatMap((l) => l.contours);
  if (!all.length) throw new Error('nothing left to stamp');
  const b = bounds(all);
  stamp = {
    name, width: Math.max(1e-6, b.maxX - b.minX), cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2,
    layers: layers.map((l) => {
      const path = new Path2D();
      for (const c of l.contours) { for (let i = 0; i < c.length; i += 2) (i ? path.lineTo(c[i], c[i + 1]) : path.moveTo(c[i], c[i + 1])); path.closePath(); }
      return { ...l, path };
    }),
  };
  $('stamp-preview').replaceChildren(tracedPreview({ width: stamp.width, height: b.maxY - b.minY, regions: stamp.layers }));
  $<HTMLButtonElement>('stamp-adjust').disabled = !stampRaster;
  const colours = new Set(stamp.layers.map((l) => hex(l.color))).size;
  $('stamp-info').textContent = `${name}: ${colours} colour${colours === 1 ? '' : 's'}. Move over the part to place it, click to paint. Right-drag to turn the view.`;
  setPaintTool('image');
}
/** Draws the stamp's layers centred on a screen point, `pxPerMm` at the part's depth there. */
function placeStamp(ctx: CanvasRenderingContext2D, x: number, y: number, pxPerMm: number, draw: (layer: StampLayer, scale: number) => void) {
  if (!stamp) return;
  const scale = (Number($<HTMLInputElement>('stamp-width').value) * pxPerMm) / stamp.width; // screen px per picture unit
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(THREE.MathUtils.degToRad(-Number($<HTMLInputElement>('stamp-angle').value)));
  ctx.scale(scale, -scale); // the picture's y is up
  ctx.translate(-stamp.cx, -stamp.cy);
  for (const layer of stamp.layers) draw(layer, scale);
  ctx.restore();
}
/** The palette entry for a colour: the one already that colour, or a new one. */
function paletteIndexOf(color: string): number {
  const i = palette.findIndex((m) => m.color.toLowerCase() === color.toLowerCase());
  if (i >= 0) return i;
  palette.push({ name: `Image ${palette.filter((m) => /^Image \d+$/.test(m.name)).length + 1}`, color });
  return palette.length - 1;
}
function stampImage(x: number, y: number) {
  if (!stamp) { status('Choose a picture first.'); return; }
  const f = faceAt(x, y);
  if (f < 0) { status('Point at the part to stamp the picture on it.'); return; }
  const w = view.clientWidth, h = view.clientHeight;
  const one = $<HTMLInputElement>('stamp-one').checked;
  const before = palette.length;
  const materials = stamp.layers.map((l) => (one ? activeMaterial : paletteIndexOf(hex(l.color))));
  if (palette.length !== before) renderPalette();
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const labels = new Int16Array(w * h).fill(-1);
  const ppm = pixelsPerMm(f);
  stamp.layers.forEach((layer, i) => {
    ctx.clearRect(0, 0, w, h);
    placeStamp(ctx, x, y, ppm, (l, _scale) => { if (l === layer) { ctx.fillStyle = '#fff'; ctx.fill(l.path, l.rule); } });
    canvasLabels(ctx, labels, materials[i]);
  });
  paintStamp(labels, stamp.name);
}
async function loadStamp(file: File) {
  try {
    if (/\.svg$/i.test(file.name)) {
      const doc = parseSvg(await file.text()); // y already up
      const shapes = doc.shapes.filter((sh) => sh.fill !== 'none');
      if (!shapes.length) throw new Error('no filled shapes in the SVG');
      stampRaster = null; stampSettings = {};
      setStamp(file.name, shapes.map((sh) => ({ color: cssColor(sh.fill ?? '#000000'), contours: sh.contours, rule: sh.fillRule })));
    } else {
      status(`Opening ${file.name}…`);
      const raster = await decodeImage(file);
      const prepared = await prepareImage(raster, file.name, stampSettings, { title: 'Prepare the picture to paint' });
      if (!prepared) { status(`${file.name} was not used.`); return; }
      stampRaster = raster; stampSettings = prepared.settings;
      setStamp(file.name, prepared.regions.map((r) => ({ color: r.color, contours: r.contours, rule: 'evenodd' as CanvasFillRule })));
    }
    status(`${file.name} is ready: click the part to paint it.`);
  } catch (err) {
    status(`${file.name}: ${(err as Error).message}`);
  }
}
$<HTMLInputElement>('stamp-file').onchange = async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) await loadStamp(file);
  input.value = '';
};
$('stamp-adjust').onclick = async () => {
  if (!stampRaster || !stamp) return;
  const prepared = await prepareImage(stampRaster, stamp.name, stampSettings, { title: 'Prepare the picture to paint' });
  if (!prepared) return;
  stampSettings = prepared.settings;
  setStamp(stamp.name, prepared.regions.map((r) => ({ color: r.color, contours: r.contours, rule: 'evenodd' as CanvasFillRule })));
};
for (const id of ['stamp-width', 'stamp-angle', 'stamp-width-num', 'stamp-angle-num']) $<HTMLInputElement>(id).addEventListener('input', drawOverlay);

for (const id of ['text-value', 'text-size', 'text-angle', 'text-font', 'text-size-num', 'text-angle-num']) $<HTMLInputElement>(id).addEventListener('input', drawOverlay);
renderer.domElement.addEventListener('pointerleave', () => { hover = null; drawOverlay(); });
renderer.domElement.addEventListener('dblclick', (e) => {
  if (tab !== 'paint' || paintTool !== 'corners') return;
  e.preventDefault();
  corners.pop(); // the second click of the double added one more corner
  applyCorners();
});

// ---------- tabs ----------
let tab = 'accessory';
function setTab(name: string) {
  tab = name;
  const lib = name === 'library';
  if (!lib) editorTab = name;
  for (const x of document.querySelectorAll<HTMLButtonElement>('.tabs button')) x.classList.toggle('active', x.dataset.tab === name);
  for (const t of ['accessory', 'clothing', 'hole', 'goose', 'paint', 'library']) $(`tab-${t}`).classList.toggle('hidden', t !== name);
  // the Library takes the view and the export column for its cards and the chosen build
  $('view').classList.toggle('hidden', lib);
  $('library').classList.toggle('hidden', !lib);
  $('editor-right').classList.toggle('hidden', !!lib);
  $('library-detail').classList.toggle('hidden', !lib);
  if (lib) void library.show();
  guides.visible = ringsWanted();
  updateCutGuide();
  showSeam();
  if (name !== 'clothing') cutView.hide();
  // magnet positions are not for clothing: the list goes on the Clothing tab, and while a garment is being painted
  $('points-section').classList.toggle('hidden', name === 'clothing' || (name === 'paint' && !!garmentKind && !fitted));
  // a model changes use with the tab (unless something is already fitted): a garment carries no puck, an accessory may need one
  const use = name === 'clothing' ? 'garment' : name === 'accessory' ? 'accessory' : modelUse;
  if (use !== modelUse && rawModel && !fittedObject && !fitting && !garmentBusy) {
    modelUse = use;
    if (use === 'garment' ? !!preparedPuckAt : $<HTMLSelectElement>('prep-puck').value !== 'never') void applyPrepare().then(() => { if (tab === 'clothing') wrapPreview(); });
  }
  if (name !== 'clothing') setGrabMode(false);
  renderHandleMarks();
  if (name === 'clothing') { updateGuides(); wrapPreview(); } else { hideGhost(); if (name === 'accessory') updatePreview(); }
  applyFocus();
  applyContact();
  // the print tab shows the slide-in build in place of the fitting character, without the accessory
  slotsGroup.visible = name === 'goose';
  accessoryRoot.visible = name !== 'goose';
  if (fittedObject) fittedObject.visible = name !== 'goose';
  showApart();
  if (name === 'goose' && !slotsBuilt && !figureBuilt && !slotsBuilding) void buildSlotsNow();
  if (name !== 'accessory') { showGizmo(false); setMoveMode(false); }
  showCrop();
  drawOverlay();
  // in paint mode the left button paints, the right button orbits (with Shift, Ctrl or Cmd it pans), the middle one pans,
  // and the wheel zooms towards the cursor, to get close to a small spot
  controls.mouseButtons = name === 'paint'
    ? { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }
    : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controls.zoomToCursor = name === 'paint';
  setSpacePan(false);
}
for (const b of document.querySelectorAll<HTMLButtonElement>('.tabs button')) b.onclick = () => {
  const name = b.dataset.tab!;
  setTab(name);
  // Paint with nothing fitted fits the accessory where it is placed (and brings its paint along after a move)
  if (name === 'paint' && !paint && accessoryManifold && !fitting) void runFit().then((ok) => { if (!ok && tab === 'paint' && !paint) setTab('accessory'); });
};
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (tab !== 'paint' || e.button !== 0 || !paint || spacePan) return;
  if (e.altKey) { pickColourAt(...local(e)); return; }
  if (paintTool !== 'brush' && paintTool !== 'eraser') return;
  const here = local(e);
  paint.snapshot();
  stroke = { last: here, changed: false };
  // Shift: a straight line from where the last stroke ended
  if (e.shiftKey && lastStrokeEnd) strokeTo(lastStrokeEnd, here);
  else strokeTo(here, here, false);
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (tab !== 'paint') return;
  if (stroke) {
    const here = local(e);
    strokeTo(stroke.last, here);
    stroke.last = here;
  }
  // the outline and previews follow the pointer, but not while the view turns (the face map would be drawn again every move)
  const turning = !stroke && e.buttons !== 0;
  hover = turning ? null : local(e);
  if (paintTool !== 'bucket' && paintTool !== 'pick') drawOverlay();
});
window.addEventListener('pointerup', () => {
  if (!stroke) return;
  lastStrokeEnd = stroke.last;
  const changed = stroke.changed;
  stroke = null;
  if (changed) updatePaintInfo();
});
/** Space held in Paint: the left button pans the view instead of painting. */
function setSpacePan(on: boolean) {
  if (spacePan === on) return;
  spacePan = on;
  if (tab === 'paint') controls.mouseButtons = { ...controls.mouseButtons, LEFT: on ? THREE.MOUSE.PAN : (null as unknown as THREE.MOUSE) };
  renderer.domElement.style.cursor = on ? 'grab' : '';
  drawOverlay();
}
window.addEventListener('keydown', (e) => {
  if (tab !== 'paint') return;
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return;
  if (e.code === 'Space') { e.preventDefault(); if (!stroke) setSpacePan(true); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '[' || e.key === ']') {
    // a fifth smaller or larger each press, so small sizes are as easy to reach as big ones
    const range = $<HTMLInputElement>('brush');
    const v = Math.max(Number(range.min), Math.min(Number(range.max), brushRadius() * (e.key === ']' ? 1.25 : 0.8)));
    range.value = String(Math.round(v * 100) / 100);
    range.dispatchEvent(new Event('input', { bubbles: true }));
    status(`Brush radius ${range.value} mm.`);
    return;
  }
  const keyTool: Record<string, PaintTool> = { b: 'brush', e: 'eraser', g: 'bucket', i: 'pick' };
  const t = keyTool[e.key.toLowerCase()];
  if (t && !e.shiftKey) setPaintTool(t);
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') setSpacePan(false); });
window.addEventListener('blur', () => setSpacePan(false));
$<HTMLInputElement>('brush').addEventListener('input', drawOverlay);

// ---------- the neck band ----------
function neckOptions(): NeckOptions {
  const num = (id: string, d: number) => { const v = boxNumber(id); return Number.isFinite(v) ? v : d; };
  return {
    height: num('neck-height', DEFAULT_NECK.height),
    bandHeight: num('neck-band-h', DEFAULT_NECK.bandHeight),
    thickness: num('neck-thick', DEFAULT_NECK.thickness),
    clearance: num('neck-clear', DEFAULT_NECK.clearance),
    opening: num('neck-opening', DEFAULT_NECK.opening),
    attach: $<HTMLSelectElement>('neck-attach').value as NeckOptions['attach'],
    tabDiameter: num('neck-tab-d', DEFAULT_NECK.tabDiameter),
    tabLength: num('neck-tab-l', DEFAULT_NECK.tabLength),
    tabSpacing: num('neck-tab-s', DEFAULT_NECK.tabSpacing),
    tabClearance: DEFAULT_NECK.tabClearance,
  };
}
let bandPending: Promise<NeckBand | null> | null = null;
/** Builds the band for the current options when the neck is the chosen point (once per set of options), and shows it. */
function ensureBand(): Promise<NeckBand | null> {
  if (activePoint !== 'neck' || !gooseManifold) { if (bandObject) bandObject.visible = false; return Promise.resolve(null); }
  const o = neckOptions();
  const key = JSON.stringify(o);
  if (key === neckKey && neckBand) { if (bandObject) bandObject.visible = !focusOn(); return Promise.resolve(neckBand); }
  if (key === neckKey && bandPending) return bandPending;
  neckKey = key;
  clearFitted();
  bandPending = makeNeckBand(gooseManifold, profile, o).then((b) => {
    if (key !== neckKey) return neckBand;
    const old = neckBand;
    neckBand = b;
    retire(old);
    showBand(b.band);
    $('neck-info').textContent = `Neck ${b.neckWidth.toFixed(1)} mm across here, opening ${b.openingWidth.toFixed(1)} mm at the back${b.tabs.length ? `, ${b.tabs.length} tabs` : ''}.${b.warnings.length ? ` ${b.warnings.join('; ')}.` : ''}`;
    updatePreview();
    return b;
  }).catch((err) => { status(`Band failed: ${(err as Error).message}`); $('neck-info').textContent = (err as Error).message; return null; });
  return bandPending;
}
/** Shows a band on the neck: the one the options make, or the one fitted with its tabs shortened. */
function showBand(m: ManifoldT) {
  if (bandObject) { scene.remove(bandObject); bandObject.geometry.dispose(); }
  bandObject = new THREE.Mesh(toGeometry(fromManifold(m)), bandMaterial);
  bandObject.visible = activePoint === 'neck' && !focusOn();
  scene.add(bandObject);
}
let bandTimer = 0;
for (const id of ['neck-height', 'neck-band-h', 'neck-thick', 'neck-clear', 'neck-opening', 'neck-attach', 'neck-tab-d', 'neck-tab-l', 'neck-tab-s']) {
  $<HTMLInputElement>(id).addEventListener('input', () => {
    syncSlider('neck-height'); syncSlider('neck-opening');
    $('neck-tab-row').classList.toggle('hidden', $<HTMLSelectElement>('neck-attach').value !== 'tabs');
    clearTimeout(bandTimer);
    bandTimer = window.setTimeout(() => { ensureBand(); }, 150);
  });
}

// ---------- clothing ----------
// two rings on the goose mark the hem and neck heights (a shirt, the wrap) or the height range (the natural fit)
const guides = new THREE.Group();
guides.visible = false;
scene.add(guides);
/** A ring: a thin tube along a closed loop (its points kept in userData.pts), drawn over what is in front of it. */
type Ring = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
function ringTube(pts: THREE.Vector3[]): THREE.BufferGeometry {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true, 'centripetal'), pts.length * 2, 0.7, 6, true);
}
function ring(color: number): Ring {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 96; i++) { const a = (i / 96) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * 72, Math.sin(a) * 72, 0)); }
  const r = new THREE.Mesh(ringTube(pts), new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false }));
  r.renderOrder = 14;
  r.userData.pts = pts;
  return r;
}
const hemRing = ring(0xf2b84b), neckRing = ring(0x6fb1ff);
guides.add(hemRing, neckRing);
/** true while the contact map is shown in the view (the rings make way for it) */
let contactShown = false;
/** The rings show on the Clothing tab, except over the contact map. */
const ringsWanted = () => tab === 'clothing' && !contactShown;
/** the character's outline at a height, kept per mesh and half millimetre */
const outlineCache = new WeakMap<IndexedMesh, Map<number, Float32Array | null>>();
/**
 * The character's outline at height `z`, 4 mm out from its section's convex outline: 96 points (x, y), or null
 * where nothing of it is at that height.
 */
function gooseOutline(z: number): Float32Array | null {
  if (!gooseMesh) return null;
  let byZ = outlineCache.get(gooseMesh);
  if (!byZ) outlineCache.set(gooseMesh, (byZ = new Map()));
  const key = Math.round(z * 2) / 2;
  if (byZ.has(key)) return byZ.get(key)!;
  // where the mesh's edges cross the height
  const P = gooseMesh.positions, T = gooseMesh.triangles, xs: number[] = [];
  for (let t = 0; t < T.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = T[t + e] * 3, b = T[t + ((e + 1) % 3)] * 3, za = P[a + 2] - key, zb = P[b + 2] - key;
    if ((za < 0) === (zb < 0)) continue;
    const f = za / (za - zb);
    xs.push(P[a] + f * (P[b] - P[a]), P[a + 1] + f * (P[b + 1] - P[a + 1]));
  }
  let loop: Float32Array | null = null;
  if (xs.length >= 6) {
    // the farthest crossing in each of 96 directions, pushed out along it: the convex outline, rounded off 4 mm out
    const N = 96, OUT = 4;
    loop = new Float32Array(N * 2);
    for (let k = 0; k < N; k++) {
      const ux = Math.cos((k / N) * Math.PI * 2), uy = Math.sin((k / N) * Math.PI * 2);
      let best = -Infinity, bx = 0, by = 0;
      for (let i = 0; i < xs.length; i += 2) { const d = xs[i] * ux + xs[i + 1] * uy; if (d > best) { best = d; bx = xs[i]; by = xs[i + 1]; } }
      loop[k * 2] = bx + OUT * ux; loop[k * 2 + 1] = by + OUT * uy;
    }
  }
  if (byZ.size > 600) byZ.clear();
  byZ.set(key, loop);
  return loop;
}
/** Puts a ring at height `z`, shaped to the character there; a dimmed ring only shows where something lands. */
function placeRing(r: Ring, z: number, dim = false) {
  r.position.set(0, 0, z);
  const key = Math.round(z * 2) / 2;
  if (r.userData.key !== key || r.userData.mesh !== gooseMesh) {
    r.userData.key = key;
    r.userData.mesh = gooseMesh;
    const loop = gooseOutline(z), pts: THREE.Vector3[] = [];
    if (loop) for (let k = 0; k < loop.length; k += 2) pts.push(new THREE.Vector3(loop[k], loop[k + 1], 0));
    else {
      // above or below the character: a small circle on its middle
      const bb = gooseObject?.geometry.boundingBox ?? gooseObject?.geometry.computeBoundingBox() ?? gooseObject?.geometry.boundingBox;
      const cx = bb ? (bb.min.x + bb.max.x) / 2 : 115, cy = bb ? (bb.min.y + bb.max.y) / 2 : 140;
      for (let i = 0; i < 96; i++) { const a = (i / 96) * Math.PI * 2; pts.push(new THREE.Vector3(cx + Math.cos(a) * 20, cy + Math.sin(a) * 20, 0)); }
    }
    r.geometry.dispose();
    r.geometry = ringTube(pts);
    r.userData.pts = pts;
  }
  r.material.opacity = dim ? 0.3 : 0.9;
  r.userData.dim = dim;
}
/** Where the rings are: the hem and neck, or the natural fit's height range (the top where the model's size puts it, when a size is typed). */
function updateRings() {
  const kind = clothKind();
  let lo: number, hi: number | null, dim = false, note = '';
  if (kind === 'natural') {
    const b = boxNumber('nat-bottom'), t = boxNumber('nat-top'), size = boxNumber('nat-size');
    lo = Number.isFinite(b) ? b : 40;
    hi = Number.isFinite(t) ? t : 124;
    const legs = $<HTMLInputElement>('nat-leg-holes').checked && $<HTMLInputElement>('nat-leg-align').checked && accessoryManifold && gooseManifold ? frameNow() : null;
    if (legs?.legsAligned) {
      // lined up with the goose's legs: the model stands by them, and the rings only show where it lands
      [lo, hi] = legs.span;
      dim = true;
      note = `Lined up with the goose's legs, it sits from ${lo.toFixed(0)} to ${hi.toFixed(0)} mm. Untick Line its legs up to use the height range.`;
    } else if (Number.isFinite(size)) {
      dim = true;
      if (accessoryManifold && gooseManifold) {
        hi = frameNow().span[1];
        note = `Size ×${size} puts the top edge at ${hi.toFixed(0)} mm. Clear Size to use the top again.`;
      } else { hi = null; note = 'With a size typed, the top follows from the size.'; }
    }
  } else {
    const o = garmentOptions();
    lo = o.hem!; hi = o.neck!;
  }
  placeRing(hemRing, lo, kind === 'natural' && dim && note.startsWith('Lined'));
  neckRing.visible = hi !== null;
  if (hi !== null) placeRing(neckRing, hi, dim);
  $('nat-top-slider').classList.toggle('dim', dim);
  const n = $('nat-top-note');
  n.textContent = note;
  n.classList.toggle('hidden', !note);
}
/** The height range's sliders follow its number boxes, which keep the ids nat-bottom and nat-top (saved builds hold them). */
const NAT_RANGE: [string, string][] = [['nat-bottom', 'nat-bottom-range'], ['nat-top', 'nat-top-range']];
function syncNatRange() {
  for (const [box, range] of NAT_RANGE) {
    const v = boxNumber(box), r = $<HTMLInputElement>(range);
    if (Number.isFinite(v)) r.value = String(v);
    fillRange(r);
  }
}
function garmentOptions(): Partial<WrapOptions> {
  const num = (id: string) => { const v = boxNumber(id); return Number.isFinite(v) ? v : 0; };
  return {
    hem: num('cloth-hem'), neck: num('cloth-neck'), thickness: num('cloth-thick'), clearance: num('cloth-clear'),
    collar: $<HTMLSelectElement>('cloth-collar').value as GarmentOptions['collar'], collarGap: num('cloth-gap'), smooth: num('cloth-smooth'),
    neckSpread: num('cloth-spread'), neckSpreadHeight: num('cloth-spread-height'),
    neckline: $<HTMLSelectElement>('cloth-neckline').value as GarmentOptions['neckline'], necklineDepth: num('cloth-neckline-depth'), necklineWidth: num('cloth-neckline-width'),
    collarHeight: num('cloth-collar-height'), frontOffset: num('cloth-front'),
    fabric: $<HTMLSelectElement>('cloth-fabric').value as GarmentOptions['fabric'], fabricDepth: num('cloth-fabric-depth'), fabricPitch: num('cloth-fabric-pitch'),
    buttons: num('cloth-buttons'), buttonDiameter: num('cloth-button-dia'), placket: $<HTMLInputElement>('cloth-placket').checked,
    hemBand: num('cloth-hem-band'), stripes: num('cloth-stripes'), axisToNeck: num('cloth-lean'),
    split: $<HTMLSelectElement>('cloth-split').value as GarmentOptions['split'], formFit: $<HTMLInputElement>('cloth-form-fit').checked,
    splitMagnets: num('cloth-split-magnets'), splitMagnetDiameter: num('cloth-split-magnet-dia'), splitMagnetThickness: num('cloth-split-magnet-thick'),
    splitMove: num('cloth-split-move'), splitTurn: num('cloth-split-turn'), splitLean: num('cloth-split-lean'),
    splitPads: $<HTMLInputElement>('cloth-split-pads').checked, splitSites: readSites() ?? undefined, splitDome: domeChoice('cloth-split-dome'), splitDomeRise: num('cloth-split-dome-rise'),
    keepTop: num('cloth-keep-top'), liner: num('cloth-liner'), smoothModel: num('cloth-smooth-model'), garmentTurn: num('wrap-turn'), garmentShift: [num('wrap-dx'), num('wrap-dy')],
    garmentBand: [num('wrap-band-lo'), $<HTMLInputElement>('wrap-band-hi').value === '' ? Infinity : num('wrap-band-hi')],
    garmentCrop: [num('wrap-crop-l'), num('wrap-crop-r'), num('wrap-crop-f'), num('wrap-crop-b')],
    tags: modelTags ?? undefined,
  };
}

/** How a loaded model is fitted: 'natural' keeps its shape (the default), 'wrap' stretches it between hem and neck. */
const clothFit = () => $<HTMLSelectElement>('cloth-fit').value as 'natural' | 'wrap';
/** The natural fit's settings; the turn, shift, band, crops, clearance, wall, collar and split are the fields the wrap uses too. */
function naturalOptions(): NaturalOptions {
  const o = garmentOptions();
  const box = (id: string) => boxNumber(id);
  const lo = box('nat-plain-lo'), hi = box('nat-plain-hi'), pct = box('nat-plain-pct');
  return {
    size: Number.isFinite(box('nat-size')) ? box('nat-size') : undefined,
    bottom: Number.isFinite(box('nat-bottom')) ? box('nat-bottom') : 40, top: Number.isFinite(box('nat-top')) ? box('nat-top') : 124,
    maxPush: $<HTMLSelectElement>('nat-back').value === 'cover' ? Infinity : Number.isFinite(box('nat-push')) ? box('nat-push') : 4,
    drawIn: $<HTMLSelectElement>('nat-draw').value === 'none' ? 0 : Number.isFinite(box('nat-draw-max')) ? box('nat-draw-max') : 30, drawWhere: $<HTMLSelectElement>('nat-draw').value === 'all' ? 'all' : 'front',
    plain: Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? { from: lo, to: hi, factor: (Number.isFinite(pct) ? pct : 20) / 100 } : undefined,
    turn: o.garmentTurn, garmentShift: o.garmentShift, garmentBand: o.garmentBand, garmentCrop: o.garmentCrop, smoothModel: o.smoothModel,
    clearance: o.clearance, minWall: Math.max(0.4, o.thickness ?? 1.2), collar: o.collar,
    collarGap: o.collarGap, neckSpread: o.neckSpread, neckSpreadHeight: o.neckSpreadHeight, formFit: o.formFit,
    legHoles: $<HTMLInputElement>('nat-leg-holes').checked, legAlign: $<HTMLInputElement>('nat-leg-align').checked, straps: $<HTMLSelectElement>('nat-straps').value === 'off' ? 'off' : 'auto',
    split: o.split, splitMagnets: o.splitMagnets, splitMagnetDiameter: o.splitMagnetDiameter, splitMagnetThickness: o.splitMagnetThickness,
    splitMove: o.splitMove, splitTurn: o.splitTurn, splitLean: o.splitLean, splitPads: o.splitPads, splitSites: o.splitSites, splitDome: o.splitDome, splitDomeRise: o.splitDomeRise,
    tags: o.tags, handles: readHandles(),
  };
}
/** Shows the fields of the chosen fit, and what the two rings mean with it. */
function updateFitControls() {
  const natural = clothFit() === 'natural';
  $('fit-natural').classList.toggle('hidden', !natural);
  $('fit-wrap').classList.toggle('hidden', natural);
  $('nat-push-row').classList.toggle('hidden', $<HTMLSelectElement>('nat-back').value === 'cover');
  $('nat-draw-row').classList.toggle('hidden', $<HTMLSelectElement>('nat-draw').value === 'none');
  $('nat-leg-align-row').classList.toggle('hidden', !$<HTMLInputElement>('nat-leg-holes').checked);
  if (!natural) setGrabMode(false);
  updateClothPanel();
  renderHandleList();
  renderHandleMarks();
}

// ---------- the Clothing tab's panel: what is being made, and its settings a group at a time ----------
/** what the Clothing tab is making: a shirt shaped here, or the loaded model fitted */
let clothMode: 'shirt' | 'model' = 'shirt';
/** the group of settings shown */
let clothGroup = 'fit';
/** what the settings are for: fields marked `data-for` show only for the kinds they name */
const clothKind = (): 'shirt' | 'natural' | 'wrap' => (clothMode === 'shirt' ? 'shirt' : clothFit());
function updateClothPanel() {
  const kind = clothKind(), panel = $('tab-clothing');
  for (const el of panel.querySelectorAll<HTMLElement>('[data-for]')) el.classList.toggle('not-for', !el.dataset.for!.split(' ').includes(kind));
  for (const b of $('cloth-mode').querySelectorAll<HTMLButtonElement>('button')) { b.classList.toggle('active', b.dataset.mode === clothMode); b.setAttribute('aria-selected', String(b.dataset.mode === clothMode)); }
  const groups = [...$('cloth-groups').querySelectorAll<HTMLButtonElement>('button')];
  // a group that is not for what is being made gives way to the first
  if (!groups.some((b) => b.dataset.group === clothGroup && !b.classList.contains('not-for'))) clothGroup = 'fit';
  for (const b of groups) { b.classList.toggle('active', b.dataset.group === clothGroup); b.setAttribute('aria-selected', String(b.dataset.group === clothGroup)); }
  for (const g of panel.querySelectorAll<HTMLElement>('.cloth-group')) g.classList.toggle('active', g.dataset.group === clothGroup);
  $('cloth-split-fields').classList.toggle('hidden', $<HTMLSelectElement>('cloth-split').value === 'none');
  // the rings show the hem and neck of a shirt or the wrap, and the height range of the natural fit
  guides.visible = ringsWanted();
  updateRings();
}
function setClothMode(mode: 'shirt' | 'model') {
  if (mode === clothMode) return;
  clothMode = mode;
  if (mode === 'shirt') setGrabMode(false);
  updateClothPanel();
  renderHandleList();
  renderHandleMarks();
  updateCutGuide();
}
/** Shows a group of the Clothing tab's settings (for the tests, and for a button elsewhere that leads to one). */
function showClothGroup(group: string) { clothGroup = group; updateClothPanel(); }
for (const b of $('cloth-mode').querySelectorAll<HTMLButtonElement>('button')) b.onclick = () => setClothMode(b.dataset.mode as 'shirt' | 'model');
for (const b of $('cloth-groups').querySelectorAll<HTMLButtonElement>('button')) b.onclick = () => showClothGroup(b.dataset.group!);
$('cloth-split').addEventListener('change', updateClothPanel);
$('nat-draw').addEventListener('change', updateFitControls);
for (const id of ['nat-leg-holes', 'nat-leg-align', 'nat-straps']) $(id).addEventListener('change', () => { updateFitControls(); wrapPreview(); updateRings(); });

/** where the loaded model stands for the natural fit, kept per model and placing (see `frameNow`) */
let frameCount = 0;
let frameMemo: { garment: ManifoldT; goose: ManifoldT; key: string; frame: ReturnType<typeof naturalFrame> } | null = null;
/**
 * Where the loaded model stands for the natural fit. Measuring it slices the model, which takes a moment on a large
 * one, so it is measured once per model and placing: the cut, the ghost and the handle marks then move without waiting.
 */
function frameNow() {
  const n = naturalOptions();
  const key = JSON.stringify([n.bottom, n.top, n.size, n.turn, n.garmentShift, n.garmentBand, n.garmentCrop, n.plain, n.legHoles, n.legAlign, n.straps, n.clearance, n.minWall]);
  if (!frameMemo || frameMemo.garment !== accessoryManifold || frameMemo.goose !== gooseManifold || frameMemo.key !== key) {
    frameMemo = { garment: accessoryManifold!, goose: gooseManifold, key, frame: naturalFrame(accessoryManifold!, gooseManifold, n) };
    frameCount++;
  }
  return frameMemo.frame;
}
/** set when a build from before the natural fit was opened with the wrap chosen for it: the next model loaded by hand goes back to the natural fit */
let legacyWrap = false;

// ---------- handles: parts of a loaded garment grabbed by hand, to slide along the body or keep in their own shape ----------
/** A handle as the panel keeps it: where it was grabbed, and the radius of the model there before fitting (for dragging its dot). */
type PanelHandle = NaturalHandle & { r?: number };
/** The handles live in a hidden field of the panel, so a saved build carries them with its other settings. */
function readHandles(): PanelHandle[] {
  try {
    const v = JSON.parse($<HTMLInputElement>('nat-handles').value || '[]');
    return Array.isArray(v) ? v.filter((h) => h && Number.isFinite(h.angle) && Number.isFinite(h.z) && h.size > 0) : [];
  } catch { return []; }
}
function writeHandles(list: PanelHandle[]) { $<HTMLInputElement>('nat-handles').value = list.length ? JSON.stringify(list) : ''; }
/** true while the next click on the garment places a handle */
let grabMode = false;
function setGrabMode(on: boolean) {
  grabMode = on;
  const b = $<HTMLButtonElement>('nat-grab');
  b.classList.toggle('on', on);
  b.textContent = on ? 'Click the garment…' : 'Grab a part';
  renderer.domElement.style.cursor = on ? 'crosshair' : '';
}
/** where the last fit left each handle on the garment; null once a setting has moved them */
let handleMarks: ([number, number, number] | null)[] | null = null;
let activeHandle = -1;
const handleGroup = new THREE.Group();
scene.add(handleGroup);
const handleDot = new THREE.SphereGeometry(2.6, 20, 14);
const handleRing = (() => {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 64; i++) { const a = (i / 64) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0)); }
  return new THREE.BufferGeometry().setFromPoints(pts);
})();
/** The garment as it shows now: the fitted one when it came from the natural fit, else the model standing where it will be fitted. */
function handleTarget(): { object: THREE.Object3D; fitted: boolean } | null {
  if (fittedObject && garmentKind === 'wrap' && clothFit() === 'natural') return { object: fittedObject, fitted: true };
  if (ghost && ghost.visible) { ghost.updateMatrixWorld(true); return { object: ghost, fitted: false }; }
  return null;
}
/** The same handle on another list: a handle is known by where it took hold of the model. */
const sameHandle = (a: PanelHandle, b: PanelHandle) => a.angle === b.angle && a.z === b.z;
/** The handles the garment shown was fitted with: their slides are already in it. */
let fittedHandles: PanelHandle[] = [];
/** How far a handle is still to slide: its slide, less what the garment shown already has of it. */
function pendingMove(h: PanelHandle): { up: number; around: number } {
  const f = handleTarget()?.fitted ? fittedHandles.find((b) => sameHandle(b, h)) : undefined;
  return { up: (h.up ?? 0) - (f?.up ?? 0), around: (h.around ?? 0) - (f?.around ?? 0) };
}
/** Whether the handles differ from what the garment shown was fitted with, so Apply has something to do. */
const handlesPending = () => !!accessoryManifold && handleKey(readHandles()) !== (handleTarget()?.fitted ? fittedHandleKey : '[]');
/** Apply is live while there is a move, a size or a Keep its shape that the garment shown does not have yet. */
function updateApply() {
  const b = $<HTMLButtonElement>('nat-apply');
  const pending = handlesPending();
  b.disabled = !pending || garmentBusy;
  b.classList.toggle('primary', pending);
  b.title = pending ? 'Fit again with the handles as they are now' : 'Nothing to apply: move a handle first';
}
/**
 * Draws each handle on the garment: a ring the size of its patch on the part it holds, its dot where that part is to go,
 * and a line between the two while the move has not been applied.
 */
function renderHandleMarks() {
  refreshHandleRows(); // what is waiting for Apply depends on the garment shown, as the marks do
  for (const c of [...handleGroup.children]) { handleGroup.remove(c); ((c as THREE.Mesh).material as THREE.Material).dispose(); if (c.userData.own) (c as THREE.Line).geometry.dispose(); }
  const list = readHandles();
  const target = tab === 'clothing' && clothFit() === 'natural' && accessoryManifold && gooseManifold && list.length ? handleTarget() : null;
  if (!target) return;
  const { axis, front } = frameNow();
  const ray = new THREE.Raycaster();
  // the garment's outside along a direction from the axis at a height
  const outside = (th: number, z: number) => {
    const out = new THREE.Vector3(Math.cos(th), Math.sin(th), 0);
    ray.set(new THREE.Vector3(axis[0], axis[1], z).addScaledVector(out, 400), out.clone().negate());
    return { out, hit: ray.intersectObject(target.object)[0] };
  };
  list.forEach((h, i) => {
    const mark = target.fitted ? handleMarks?.[i] : null;
    const th = mark ? Math.atan2(mark[1] - axis[1], mark[0] - axis[0]) : front + (h.angle * Math.PI) / 180;
    const z = mark ? mark[2] : h.z;
    const { out, hit } = outside(th, z);
    const at = mark ? new THREE.Vector3(...mark) : hit ? hit.point.clone() : new THREE.Vector3(axis[0], axis[1], z).addScaledVector(out, h.r ?? 40);
    const normal = hit?.face && hit.point.distanceTo(at) < 6 ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize() : out;
    const colour = h.keep ? 0xe0592a : 0x2f6fdf;
    // where the part is to go: round the body and up from where it is, on the garment's outside there
    const move = pendingMove(h), moving = Math.abs(move.up) > 0.01 || Math.abs(move.around) > 0.01;
    let to = at;
    if (moving) {
      const th2 = th + move.around / Math.max(5, h.r ?? 40), z2 = z + move.up;
      const there = outside(th2, z2);
      to = there.hit ? there.hit.point.clone() : new THREE.Vector3(axis[0], axis[1], z2).addScaledVector(there.out, Math.hypot(at.x - axis[0], at.y - axis[1]));
    }
    const dot = new THREE.Mesh(handleDot, new THREE.MeshBasicMaterial({ color: colour, depthTest: false, transparent: true, opacity: i === activeHandle ? 1 : 0.85 }));
    dot.position.copy(to);
    dot.renderOrder = 20;
    dot.userData = { handle: i };
    const ringLine = new THREE.LineLoop(handleRing, new THREE.LineBasicMaterial({ color: colour, depthTest: false, transparent: true, opacity: 0.9 }));
    ringLine.position.copy(at).addScaledVector(normal, 0.5);
    ringLine.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    ringLine.scale.setScalar(h.size);
    ringLine.renderOrder = 19;
    const link = new THREE.Line(new THREE.BufferGeometry().setFromPoints([at, to]), new THREE.LineBasicMaterial({ color: colour, depthTest: false, transparent: true, opacity: 0.9 }));
    link.renderOrder = 19;
    link.visible = moving;
    link.userData = { link: i, own: true, from: at.clone() };
    handleGroup.add(dot, ringLine, link);
  });
}
/** The handles' rows in the panel: size, slide and Keep its shape for each. */
function renderHandleList() {
  const box = $('nat-handle-list');
  const list = readHandles();
  box.textContent = '';
  list.forEach((h, i) => {
    const row = document.createElement('div');
    row.className = `handle-row${i === activeHandle ? ' active' : ''}`;
    row.innerHTML = `<div class="field"><span>Handle ${i + 1}</span><span class="val"><span class="unit">size</span><input type="number" min="3" max="60" step="1" data-k="size" /><span class="unit">mm</span><button type="button" class="icon" data-k="remove" title="Remove this handle">✕</button></span></div>
      <div class="field"><span>Slide</span><span class="val"><span class="unit">up</span><input type="number" min="-80" max="80" step="1" data-k="up" /><span class="unit">round</span><input type="number" min="-80" max="80" step="1" data-k="around" /><span class="unit">mm</span></span></div>
      <label class="check"><input type="checkbox" data-k="keep" /> Keep its shape</label>
      <p class="small muted handle-pending" data-k="pending"></p>`;
    const field = (k: string) => row.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!;
    field('size').value = String(h.size); field('up').value = String(h.up ?? 0); field('around').value = String(h.around ?? 0); field('keep').checked = !!h.keep;
    const changed = () => {
      const now = readHandles();
      if (!now[i]) return;
      const num = (k: string, lo: number, hi: number, d: number) => { const v = Number(field(k).value); return Number.isFinite(v) && field(k).value !== '' ? Math.min(hi, Math.max(lo, v)) : d; };
      now[i] = { ...now[i], size: num('size', 3, 60, 12), up: num('up', -80, 80, 0), around: num('around', -80, 80, 0), keep: field('keep').checked };
      activeHandle = i;
      handlesChanged(now);
    };
    for (const k of ['size', 'up', 'around', 'keep']) field(k).addEventListener('change', changed);
    field('remove').onclick = () => { const now = readHandles(); now.splice(i, 1); activeHandle = -1; handlesChanged(now, true); };
    row.addEventListener('pointerdown', () => { if (activeHandle !== i) { activeHandle = i; for (const [n, el] of [...box.children].entries()) el.classList.toggle('active', n === i); renderHandleMarks(); } });
    box.append(row);
  });
  refreshHandleRows();
}
/** A move as words: "12 mm up, 5 mm round" (round the body is signed as its box in the row is). */
const moveText = (up: number, around: number) => {
  const mm = (v: number) => v.toFixed(Math.abs(v) % 1 ? 1 : 0);
  const parts = [Math.abs(up) < 0.25 ? '' : `${mm(Math.abs(up))} mm ${up > 0 ? 'up' : 'down'}`, Math.abs(around) < 0.25 ? '' : `${mm(around)} mm round`];
  return parts.filter(Boolean).join(', ') || 'no distance';
};
/** Marks the active row and says, on each, what is waiting for Apply. */
function refreshHandleRows() {
  const list = readHandles(), fitted = !!handleTarget()?.fitted;
  // while any handle slides, every handle counts: the ones left where they are hold their part
  const live = list.some((h) => h.up || h.around);
  for (const [n, el] of [...$('nat-handle-list').children].entries()) {
    el.classList.toggle('active', n === activeHandle);
    const h = list[n], note = el.querySelector<HTMLElement>('[data-k="pending"]');
    if (!h || !note) continue;
    const was = fitted ? fittedHandles.find((b) => sameHandle(b, h)) : undefined;
    const move = pendingMove(h), moving = Math.abs(move.up) > 0.01 || Math.abs(move.around) > 0.01;
    const other = !!h.keep !== !!was?.keep || ((live || !!h.keep) && !!was && was.size !== h.size);
    note.textContent = moving ? `To move ${moveText(move.up, move.around)}. Press Apply to see it.` : other ? 'Changed. Press Apply to see it.' : '';
  }
  updateApply();
}
/** After a handle is added, changed or removed: keep it and show it. Nothing is fitted until Apply (or Fit loaded model) is pressed. */
function handlesChanged(list: PanelHandle[], rebuild = false) {
  const before = readHandles(), old = handleMarks;
  writeHandles(list);
  // the garment shown is as it was: each handle keeps the place the last fit left it
  handleMarks = handleTarget()?.fitted ? list.map((h) => { const k = before.findIndex((b) => sameHandle(b, h)); return k >= 0 ? old?.[k] ?? null : null; }) : null;
  if (rebuild) renderHandleList(); else refreshHandleRows();
  renderHandleMarks();
}
$('nat-apply').onclick = () => { if (handlesPending() && !garmentBusy) void makeGarment('wrap'); };
/** What the handles do to a fit, as text. While any of them slides they all count (one left where it is holds its part); else only those that keep their shape. */
const handleKey = (list: PanelHandle[]) => {
  const live = list.some((h) => h.up || h.around);
  return JSON.stringify(list.filter((h) => live || h.keep).map((h) => [h.angle, h.z, h.size, h.up ?? 0, h.around ?? 0, !!h.keep]));
};
/** What the handles of the garment shown did to it (see `fittedHandles`). */
let fittedHandleKey = '[]';
$('nat-grab').onclick = () => {
  if (!accessoryManifold) { status('Load a model first: a handle takes hold of a part of it.'); return; }
  if (!grabMode && !handleTarget()) { status('Fit the loaded model first, then grab a part of it.'); return; }
  setGrabMode(!grabMode);
  if (grabMode) status('Click the garment where you want to take hold of it.');
};
/** Forgets the handles: they belong to the model they were put on. */
function dropHandles() {
  writeHandles([]);
  handleMarks = null;
  activeHandle = -1;
  setGrabMode(false);
  renderHandleList();
  renderHandleMarks();
}
/** A click on the garment in grab mode puts a handle on the fabric under the cursor. */
function grabAt(e: PointerEvent) {
  const target = handleTarget();
  if (!target || !accessoryManifold) { setGrabMode(false); return; }
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
  const hit = raycaster.intersectObject(target.object)[0];
  if (!hit) { status('Click on the garment to take hold of it there.'); return; }
  const at = naturalGrab(accessoryManifold, gooseManifold, naturalOptions(), [hit.point.x, hit.point.y, hit.point.z], target.fitted);
  if (at.radius === null) { status('That spot is not on the loaded model. Click on the garment itself.'); return; }
  const list = readHandles();
  // fabric the other handles have already slid is held where it is now: the new handle starts with that slide, and the
  // garment shown has it already
  const handle: PanelHandle = { angle: at.angle, z: at.z, r: at.radius, size: 12, up: at.up, around: at.around, keep: false };
  list.push(handle);
  if (target.fitted) { fittedHandles = [...fittedHandles, { ...handle }]; fittedHandleKey = handleKey(fittedHandles); }
  activeHandle = list.length - 1;
  setGrabMode(false);
  handlesChanged(list, true);
  // on a fitted garment the dot sits where it was clicked (the handle's own place is on the model before fitting)
  if (target.fitted) { handleMarks ??= list.map(() => null); handleMarks[list.length - 1] = [hit.point.x, hit.point.y, hit.point.z]; renderHandleMarks(); }
  status(`Handle ${list.length} is on. Drag its dot to where that part of the fabric should go, then press Apply.`);
}
// dragging a handle's dot over the garment slides its part to where the dot is let go: up and down by its height, round the
// body by its angle about the model's axis
let handleDrag: { dot: THREE.Mesh; link: THREE.Line | null; start: THREE.Vector3; plane: THREE.Plane; axis: [number, number]; object: THREE.Object3D; up: number; turn: number; before: { up: number; around: number } } | null = null;
// the distance, beside the cursor while a dot is dragged
const handleTip = document.createElement('div');
handleTip.className = 'handle-tip hidden';
document.body.append(handleTip);
let handleDragged = false;
function rayAt(e: PointerEvent) {
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
}
renderer.domElement.addEventListener('pointerdown', (e) => {
  handleDragged = false;
  const target = handleTarget();
  if (tab !== 'clothing' || grabMode || e.button !== 0 || !handleGroup.children.length || garmentBusy || !target || !accessoryManifold) return;
  rayAt(e);
  // the dots are small: the nearest within 14 pixels of the cursor (4 mm at least) is taken
  const perPixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / renderer.domElement.clientHeight;
  let best: THREE.Mesh | null = null, bestD = Infinity;
  for (const c of handleGroup.children) {
    if (!(c instanceof THREE.Mesh)) continue;
    const d = raycaster.ray.distanceToPoint(c.position);
    if (d < Math.max(4, 14 * perPixel * camera.position.distanceTo(c.position)) && d < bestD) { bestD = d; best = c; }
  }
  if (!best) return;
  controls.enabled = false;
  activeHandle = best.userData.handle;
  const held = readHandles()[activeHandle];
  handleDrag = {
    dot: best, start: best.position.clone(), object: target.object, up: 0, turn: 0,
    link: (handleGroup.children.find((c) => c.userData.link === activeHandle) as THREE.Line | undefined) ?? null,
    before: held ? pendingMove(held) : { up: 0, around: 0 },
    plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).negate(), best.position),
    axis: frameNow().axis,
  };
  for (const [n, el] of [...$('nat-handle-list').children].entries()) el.classList.toggle('active', n === activeHandle);
});
window.addEventListener('pointermove', (e) => {
  if (!handleDrag) return;
  rayAt(e);
  // the dot rides on the garment under the cursor; off the garment, on the plane of the screen through where it started
  const p = raycaster.intersectObject(handleDrag.object)[0]?.point ?? raycaster.ray.intersectPlane(handleDrag.plane, new THREE.Vector3());
  if (!p) return;
  const [ax, ay] = handleDrag.axis, s = handleDrag.start;
  const turn = Math.atan2(p.y - ay, p.x - ax) - Math.atan2(s.y - ay, s.x - ax);
  handleDrag.turn = turn - Math.PI * 2 * Math.round(turn / (Math.PI * 2));
  handleDrag.up = p.z - s.z;
  handleDrag.dot.position.copy(p);
  if (handleDrag.link) { handleDrag.link.geometry.setFromPoints([handleDrag.link.userData.from as THREE.Vector3, p]); handleDrag.link.visible = true; }
  const h = readHandles()[activeHandle];
  if (!h) return;
  // the whole move waiting for Apply: what was already set, and this drag on top
  const words = moveText(handleDrag.before.up + handleDrag.up, handleDrag.before.around + handleDrag.turn * (h.r ?? 40));
  handleTip.textContent = words;
  handleTip.style.left = `${e.clientX + 16}px`;
  handleTip.style.top = `${e.clientY - 12}px`;
  handleTip.classList.remove('hidden');
  status(`Handle ${activeHandle + 1}: ${words}. Let go, then press Apply to see it.`);
});
window.addEventListener('pointerup', () => {
  if (!handleDrag) return;
  const { up, turn, dot, start } = handleDrag;
  handleDrag = null;
  controls.enabled = true;
  handleTip.classList.add('hidden');
  const list = readHandles(), h = list[activeHandle];
  if (!h || dot.position.distanceTo(start) < 0.7) { renderHandleMarks(); return; }
  handleDragged = true;
  // a millimetre round the body is measured on the model as it stands before fitting
  const half = (v: number) => Math.round(v * 2) / 2;
  h.up = Math.min(80, Math.max(-80, half((h.up ?? 0) + up)));
  h.around = Math.min(80, Math.max(-80, half((h.around ?? 0) + turn * (h.r ?? 40))));
  handlesChanged(list, true);
  const move = pendingMove(h);
  status(`Handle ${activeHandle + 1} is set to move ${moveText(move.up, move.around)}. Press Apply to see it, or keep adjusting.`);
});

// ghost preview of the loaded model, cropped, where the fit will put it; the body profile is cached per hem/neck/lean
let cavityKey = '', cavity: Cavity | null = null;
let cropKey = '', ghost: THREE.Mesh | null = null;
let previewTimer = 0;
function hideGhost() { if (ghost) ghost.visible = false; }
function wrapPreview() {
  updateCutGuide();
  if (tab !== 'clothing' || !accessoryManifold || !gooseManifold) { hideGhost(); return; }
  if (accessoryObject) accessoryObject.visible = false;
  const o = garmentOptions();
  const natural = clothFit() === 'natural';
  // with a size typed, the top ring shows where this model's top edge lands
  if (natural && Number.isFinite(boxNumber('nat-size'))) updateRings();
  if (!natural && o.neck! <= o.hem!) return;
  const key = natural ? 'natural' : [o.hem, o.neck, o.axisToNeck, o.clearance, o.collar, o.smooth, o.frontOffset, o.neckSpread, o.neckSpreadHeight].join('/');
  if (!natural && key !== cavityKey) {
    cavityKey = key;
    cavity = null;
    clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => { cavity = cavityProfile(gooseManifold, o); wrapPreview(); }, 50);
    return;
  }
  if (!natural && !cavity) return;
  const ck = [loadSerial, rawName, o.garmentBand, o.garmentCrop].join('/');
  if (ck !== cropKey || !ghost) {
    cropKey = ck;
    if (ghost) { scene.remove(ghost); ghost.geometry.dispose(); }
    const cut = trimGarment(accessoryManifold, o);
    ghost = new THREE.Mesh(toGeometry(fromManifold(cut.garment)), accessoryMaterial);
    retire(cut); // the cropped copy was only for the picture
    ghost.matrixAutoUpdate = false;
    scene.add(ghost);
  }
  ghost.matrix.fromArray(natural ? frameNow().matrix : wrapFrame(accessoryManifold, cavity!, o).matrix);
  ghost.visible = !fittedObject;
  if (accessoryObject) accessoryObject.visible = false;
  renderHandleMarks();
}
for (const id of ['wrap-turn', 'wrap-dx', 'wrap-dy', 'wrap-band-lo', 'wrap-band-hi', 'wrap-crop-l', 'wrap-crop-r', 'wrap-crop-f', 'wrap-crop-b', 'cloth-keep-top', 'cloth-spread', 'cloth-spread-height', 'cloth-lean', 'cloth-front', 'cloth-hem', 'cloth-neck',
  'nat-size', 'nat-bottom', 'nat-top', 'nat-plain-lo', 'nat-plain-hi', 'nat-plain-pct']) {
  $<HTMLInputElement>(id).addEventListener('input', wrapPreview);
}
for (const id of ['cloth-fit', 'nat-back']) $<HTMLSelectElement>(id).addEventListener('change', () => { updateFitControls(); wrapPreview(); });
updateFitControls();
function updateGuides() {
  syncSlider('cloth-hem');
  syncSlider('cloth-neck');
  syncNatRange();
  updateRings();
  updateCutGuide();
}
for (const id of ['cloth-hem', 'cloth-neck']) $<HTMLInputElement>(id).oninput = updateGuides;
// the height range: a slider moves its number box (whose own handlers move the ghost), and the box moves the slider and the ring
for (const [boxId, rangeId] of NAT_RANGE) {
  const box = $<HTMLInputElement>(boxId), range = $<HTMLInputElement>(rangeId);
  range.addEventListener('input', () => { box.value = range.value; box.dispatchEvent(new Event('input', { bubbles: true })); });
  range.addEventListener('change', () => box.dispatchEvent(new Event('change', { bubbles: true })));
  for (const ev of ['input', 'change']) box.addEventListener(ev, updateGuides);
}
for (const ev of ['input', 'change']) $('nat-size').addEventListener(ev, updateGuides);

// ---------- the rings' knobs: drag a ring, or its knob, up or down the character ----------
const ringKnobBox = $('ring-knobs');
const ringKnobs = [...ringKnobBox.querySelectorAll<HTMLButtonElement>('.ring-knob')];
const ringOf = (r: string) => (r === 'lo' ? hemRing : neckRing);
/** The field a ring's height is kept in, for what is being made: the range for a shirt or the wrap, the number box for the natural fit. */
function ringField(r: string): HTMLInputElement {
  if (clothKind() === 'natural') return $<HTMLInputElement>(r === 'lo' ? 'nat-bottom' : 'nat-top');
  return $<HTMLInputElement>(r === 'lo' ? 'cloth-hem' : 'cloth-neck');
}
const ringWords = (r: string, v: number) => `${clothKind() === 'natural' ? (r === 'lo' ? 'Bottom' : 'Top') : r === 'lo' ? 'Hem' : 'Neck'} ${v} mm`;
/** A ring can be dragged when it shows and holds its own height (not the top the size sets). */
const ringLive = (r: Ring) => guides.visible && r.visible && !r.userData.dim;
const ringPoint = new THREE.Vector3();
/** The ring's point farthest left on the screen, where its knob goes, with its place on the screen. */
function ringKnobAt(r: Ring): { at: THREE.Vector3; px: [number, number] } | null {
  const pts = r.userData.pts as THREE.Vector3[];
  let best: { at: THREE.Vector3; px: [number, number] } | null = null;
  for (let i = 0; i < pts.length; i += 2) {
    ringPoint.set(pts[i].x, pts[i].y, r.position.z);
    const px = onStage(ringPoint);
    if (px && (!best || px[0] < best.px[0])) best = { at: ringPoint.clone(), px };
  }
  return best;
}
function placeRingKnobs() {
  const on = guides.visible && tab === 'clothing' && !garmentBusy;
  ringKnobBox.classList.toggle('hidden', !on);
  if (!on) return;
  for (const b of ringKnobs) {
    const r = ringOf(b.dataset.r!);
    const k = ringLive(r) ? ringKnobAt(r) : null;
    b.classList.toggle('off', !k);
    if (k) b.style.transform = `translate(${k.px[0].toFixed(1)}px, ${k.px[1].toFixed(1)}px)`;
  }
}
/** The ring within 7 pixels of a point of the view (pixels from its top left), with the point of it nearest. */
function ringNear(x: number, y: number): { r: string; at: THREE.Vector3 } | null {
  let best: { r: string; at: THREE.Vector3 } | null = null, bestD = 7;
  for (const r of ['lo', 'hi']) {
    const ring = ringOf(r);
    if (!ringLive(ring)) continue;
    const pts = ring.userData.pts as THREE.Vector3[];
    let prev: [number, number] | null = null;
    for (let i = 0; i <= pts.length; i++) {
      ringPoint.set(pts[i % pts.length].x, pts[i % pts.length].y, ring.position.z);
      const p = onStage(ringPoint);
      if (p && prev) {
        const dx = p[0] - prev[0], dy = p[1] - prev[1], l = dx * dx + dy * dy;
        const t = l ? Math.max(0, Math.min(1, ((x - prev[0]) * dx + (y - prev[1]) * dy) / l)) : 0;
        const d = Math.hypot(prev[0] + t * dx - x, prev[1] + t * dy - y);
        if (d < bestD) { bestD = d; best = { r, at: ringPoint.clone() }; }
      }
      prev = p;
    }
  }
  return best;
}
let ringDrag: { r: string; x: number; y: number; start: number; per: [number, number]; knob: HTMLButtonElement | null } | null = null;
/** Starts dragging a ring from a point of it; false when it cannot be dragged as the view looks at it. */
function startRingDrag(r: string, at: THREE.Vector3, x: number, y: number, knob: HTMLButtonElement | null): boolean {
  const a = onStage(at), u = onStage(at.clone().add(new THREE.Vector3(0, 0, 10)));
  if (!a || !u) return false;
  // how a millimetre up runs on the screen
  const per: [number, number] = [(u[0] - a[0]) / 10, (u[1] - a[1]) / 10];
  if (Math.hypot(...per) < 0.25) { status('Turn the view to see the rings from the side, then drag them up or down.'); return false; }
  ringDrag = { r, x, y, start: Math.round(ringOf(r).position.z), per, knob };
  controls.enabled = false;
  knob?.classList.add('dragging');
  return true;
}
function moveRingDrag(e: PointerEvent) {
  if (!ringDrag) return;
  const { r, start, per } = ringDrag;
  const up = ((e.clientX - ringDrag.x) * per[0] + (e.clientY - ringDrag.y) * per[1]) / (per[0] * per[0] + per[1] * per[1]);
  const field = ringField(r), other = ringOf(r === 'lo' ? 'hi' : 'lo');
  // the bottom stays 10 mm under the top (when the top holds its own height), and the top 10 mm over the bottom
  let lo = Number(field.min), hi = Number(field.max);
  if (r === 'lo' && other.visible && !other.userData.dim) hi = Math.min(hi, Math.round(other.position.z) - 10);
  if (r === 'hi') lo = Math.max(lo, Math.round(other.position.z) + 10);
  const v = Math.min(hi, Math.max(lo, Math.round(start + up)));
  if (String(v) !== field.value) { field.value = String(v); field.dispatchEvent(new Event('input', { bubbles: true })); }
  handleTip.textContent = ringWords(r, v);
  handleTip.style.left = `${e.clientX + 16}px`;
  handleTip.style.top = `${e.clientY - 12}px`;
  handleTip.classList.remove('hidden');
}
function endRingDrag() {
  if (!ringDrag) return;
  const { r, knob } = ringDrag;
  ringDrag = null;
  controls.enabled = true;
  knob?.classList.remove('dragging');
  handleTip.classList.add('hidden');
  const field = ringField(r);
  field.dispatchEvent(new Event('change', { bubbles: true }));
  status(`${ringWords(r, Number(field.value))}.${fittedObject ? ` Press ${clothKind() === 'shirt' ? 'Make shirt' : 'Fit loaded model'} to make it there.` : ''}`);
}
for (const b of ringKnobs) {
  b.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = b.dataset.r!, k = ringKnobAt(ringOf(r));
    if (!k) return;
    e.preventDefault();
    if (!startRingDrag(r, k.at, e.clientX, e.clientY, b)) return;
    b.setPointerCapture(e.pointerId);
  });
  b.addEventListener('pointermove', (e) => { if (ringDrag?.knob === b) moveRingDrag(e); });
  b.addEventListener('pointerup', () => { if (ringDrag?.knob === b) endRingDrag(); });
  b.addEventListener('pointercancel', () => { if (ringDrag?.knob === b) endRingDrag(); });
}
// the ring itself: under the cursor it shows it can be dragged, and a drag on it moves it (before the view turns: this runs first)
const viewXY = (e: PointerEvent): [number, number] => { const rect = renderer.domElement.getBoundingClientRect(); return [e.clientX - rect.left, e.clientY - rect.top]; };
const ringsInPlay = () => tab === 'clothing' && guides.visible && !grabMode && !garmentBusy && !handleDrag && !knobDrag;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !ringsInPlay()) return;
  const hit = ringNear(...viewXY(e));
  if (!hit || !startRingDrag(hit.r, hit.at, e.clientX, e.clientY, null)) return;
  // the view does not turn, and nothing else takes this press
  e.preventDefault();
  e.stopImmediatePropagation();
  renderer.domElement.setPointerCapture(e.pointerId);
}, { capture: true });
let ringHover = false;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (ringDrag && !ringDrag.knob) { moveRingDrag(e); return; }
  if (e.buttons || !ringsInPlay()) { if (ringHover && !grabMode) renderer.domElement.style.cursor = ''; ringHover = false; return; }
  const over = !!ringNear(...viewXY(e));
  if (over !== ringHover) { ringHover = over; renderer.domElement.style.cursor = over ? 'ns-resize' : ''; }
});
for (const ev of ['pointerup', 'pointercancel']) renderer.domElement.addEventListener(ev, () => { if (ringDrag && !ringDrag.knob) endRingDrag(); });

// ---------- the cut of a split garment: a sheet in the view with knobs to place it, the seam on the garment, the cut laid flat ----------
const cutGuide = new THREE.Group();
{
  const colour = 0xf2b84b;
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }));
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(x, y, 0))), new THREE.LineBasicMaterial({ color: colour }));
  // where it turns and leans: the upright through its middle
  const spine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(0, 0.5, 0)]), new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity: 0.6 }));
  sheet.renderOrder = 15;
  cutGuide.add(sheet, edge, spine);
}
cutGuide.matrixAutoUpdate = false;
cutGuide.visible = false;
scene.add(cutGuide);
/** where the garment shown is cut (a line round the wall on the cut) and its magnets (a ring each) */
const seamGroup = new THREE.Group();
seamGroup.visible = false;
scene.add(seamGroup);
const seamMaterial = new THREE.LineBasicMaterial({ color: 0x1d7bff, depthTest: false, transparent: true, opacity: 0.9 });
const magnetMaterial = new THREE.LineBasicMaterial({ color: 0xff7a00, depthTest: false, transparent: true, opacity: 0.95 });

/** The magnets placed by hand, as [u, v] on the cut; null while they are placed automatically. They live in a hidden field, so a saved build carries them. */
function readSites(): [number, number][] | null {
  const raw = $<HTMLInputElement>('cloth-split-sites').value;
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [p[0], p[1]] as [number, number]) : null;
  } catch { return null; }
}
function writeSites(sites: [number, number][] | null) { $<HTMLInputElement>('cloth-split-sites').value = sites ? JSON.stringify(sites) : ''; }

/** Everything a cut depends on: where it goes, and its magnets. */
const cutKey = (o: Partial<GarmentOptions>) => JSON.stringify(!o.split || o.split === 'none' ? ['none'] : [o.split, o.splitMove, o.splitTurn, o.splitLean, o.splitSites ?? o.splitMagnets, o.splitMagnetDiameter, o.splitMagnetThickness, !!o.splitPads, o.splitDome ?? 'pointed', o.splitDomeRise]);
/** Where a cut goes, whatever its magnets. */
const placeKey = (o: Partial<GarmentOptions>) => JSON.stringify([o.split, o.splitMove, o.splitTurn, o.splitLean]);
/** the cut the garment shown was made with, and where it was placed */
let cutFittedKey = '', cutPlacedKey = '';
/** the garment shown before it was cut, with the frame its cut is placed in: what Cut again works on */
let garmentCut: CutKit | null = null;
/** what the last cut said about itself, and the disc it was made for */
let cutNote = '', cutDisc = 3;
/** the cut as the sheet shows it, with the sheet's size */
let cutNow: { cut: SplitCut; width: number; height: number } | null = null;
/** the body's axis for a shirt or the wrap, kept per hem, neck and lean (it takes a moment to measure) */
let cutCavKey = '', cutCav: Cavity | null = null, cutTimer = 0;
/**
 * Shows the cut where it will be made, or hides it (no split, another tab, or its box unticked). Only the sheet
 * moves: nothing is cut until the garment is made or Cut again is pressed.
 */
function updateCutGuide() {
  const o = garmentOptions();
  updateRecut(o);
  cutNow = null;
  const off = () => { cutGuide.visible = false; placeKnobs(); };
  if (tab !== 'clothing' || !gooseManifold || !o.split || o.split === 'none' || !$<HTMLInputElement>('cloth-split-show').checked) return off();
  let cav: Pick<Cavity, 'centre' | 'front' | 'shear'>, hem = o.hem!, neck = o.neck!;
  if (fittedObject && garmentCut) {
    // the garment shown: the cut goes where Cut again would make it
    cav = garmentCut.frame;
    hem = garmentCut.hem; neck = garmentCut.neck;
  } else if (accessoryManifold && clothKind() === 'natural') {
    // a loaded model keeps its shape about the axis through the neck, from its own bottom to its top
    const f = frameNow();
    cav = { centre: f.axis, front: f.front, shear: { sx: 0, sy: 0, z0: f.span[0] } };
    [hem, neck] = f.span;
  } else {
    if (neck <= hem) return off();
    const key = [o.hem, o.neck, o.axisToNeck, o.frontOffset].join('/');
    if (key !== cutCavKey || !cutCav) {
      cutCavKey = key;
      cutCav = null;
      clearTimeout(cutTimer);
      cutTimer = window.setTimeout(() => { cutCav = cavityProfile(gooseManifold, o); updateCutGuide(); }, 60);
      return off();
    }
    cav = cutCav;
  }
  const cut = splitCut(cav, { ...o, split: o.split, hem, neck });
  const width = 170, height = neck - hem + 36;
  cutGuide.matrix.makeBasis(new THREE.Vector3(...cut.across).multiplyScalar(width), new THREE.Vector3(...cut.up).multiplyScalar(height), new THREE.Vector3(...cut.normal)).setPosition(...cut.pivot);
  cutNow = { cut, width, height };
  cutGuide.visible = true;
  placeKnobs();
}
for (const id of ['cloth-split', 'cloth-split-move', 'cloth-split-turn', 'cloth-split-lean', 'cloth-lean', 'cloth-front', 'cloth-split-show', 'cloth-split-magnets', 'cloth-split-magnet-dia', 'cloth-split-magnet-thick', 'cloth-split-pads', 'cloth-split-dome', 'cloth-split-dome-rise']) for (const ev of ['input', 'change']) $(id).addEventListener(ev, updateCutGuide);
// magnets placed by hand belong to the kind of cut they were placed on
$('cloth-split').addEventListener('change', () => { writeSites(null); updateCutGuide(); refreshCutView(); });

// the knobs on the sheet: the middle one slides the cut, the top one leans it, the side one turns it
const knobBox = $('cut-knobs');
const knobs = [...knobBox.querySelectorAll<HTMLButtonElement>('.cut-knob')];
const KNOB_FIELD: Record<string, string> = { move: 'cloth-split-move', lean: 'cloth-split-lean', turn: 'cloth-split-turn' };
function knobPoint(k: string): THREE.Vector3 | null {
  if (!cutNow) return null;
  const { cut, width, height } = cutNow;
  const p = new THREE.Vector3(...cut.pivot);
  if (k === 'lean') p.addScaledVector(new THREE.Vector3(...cut.up), height / 2);
  if (k === 'turn') p.addScaledVector(new THREE.Vector3(...cut.across), width / 2);
  return p;
}
/** A point of the scene on the view, in pixels from its top left; null when it is behind the camera. */
function onStage(w: THREE.Vector3): [number, number] | null {
  const v = w.clone().project(camera);
  if (v.z < -1 || v.z > 1) return null;
  return [((v.x + 1) / 2) * renderer.domElement.clientWidth, ((1 - v.y) / 2) * renderer.domElement.clientHeight];
}
function placeKnobs() {
  const on = cutGuide.visible && !!cutNow && !garmentBusy;
  knobBox.classList.toggle('hidden', !on);
  if (!on) return;
  for (const b of knobs) {
    const at = onStage(knobPoint(b.dataset.k!)!);
    b.classList.toggle('off', !at);
    if (at) b.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px)`;
  }
}
eachFrame = () => { placeKnobs(); placeRingKnobs(); };
let knobDrag: { k: string; b: HTMLButtonElement; id: string; x: number; y: number; start: number; per: [number, number]; arm: number } | null = null;
const knobWords = (k: string, v: number) => (k === 'move' ? `Move ${v} mm` : k === 'lean' ? `Lean ${v}°` : `Turn ${v}°`);
for (const b of knobs) {
  b.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !cutNow) return;
    const k = b.dataset.k!, at = knobPoint(k)!;
    const a = onStage(at), n = onStage(at.clone().addScaledVector(new THREE.Vector3(...cutNow.cut.normal), 10));
    if (!a || !n) return;
    e.preventDefault();
    // how the cut's own direction (across itself) runs on the screen, pixels per mm
    const per: [number, number] = [(n[0] - a[0]) / 10, (n[1] - a[1]) / 10];
    if (Math.hypot(...per) < 0.25) { status('Turn the view until you see the cut from its edge, then drag: the knobs move it across itself.'); return; }
    b.setPointerCapture(e.pointerId);
    b.classList.add('dragging');
    const id = KNOB_FIELD[k];
    knobDrag = { k, b, id, x: e.clientX, y: e.clientY, start: boxNumber(id) || 0, per, arm: k === 'lean' ? cutNow.height / 2 : cutNow.width / 2 };
  });
  b.addEventListener('pointermove', (e) => {
    if (!knobDrag || knobDrag.b !== b) return;
    const { k, id, start, per, arm } = knobDrag;
    const d = ((e.clientX - knobDrag.x) * per[0] + (e.clientY - knobDrag.y) * per[1]) / (per[0] * per[0] + per[1] * per[1]); // mm across the cut
    const field = $<HTMLInputElement>(id);
    // the cut slides against its normal as Move grows, and its top and its side swing against it as Lean and Turn grow
    const raw = k === 'move' ? start - d : start - (Math.atan2(d, arm) * 180) / Math.PI;
    const v = Math.min(Number(field.max), Math.max(Number(field.min), k === 'move' ? Math.round(raw * 2) / 2 : Math.round(raw)));
    if (String(v) !== field.value) { field.value = String(v); field.dispatchEvent(new Event('input', { bubbles: true })); }
    handleTip.textContent = knobWords(k, v);
    handleTip.style.left = `${e.clientX + 16}px`;
    handleTip.style.top = `${e.clientY - 12}px`;
    handleTip.classList.remove('hidden');
  });
  const done = () => {
    if (!knobDrag || knobDrag.b !== b) return;
    const { k, id } = knobDrag;
    knobDrag = null;
    b.classList.remove('dragging');
    handleTip.classList.add('hidden');
    $<HTMLInputElement>(id).dispatchEvent(new Event('change', { bubbles: true }));
    status(`${knobWords(k, boxNumber(id) || 0)}. ${garmentCut && fittedObject ? 'Press Cut again to cut the garment there.' : 'The garment is cut there when you make it.'}`);
  };
  b.addEventListener('pointerup', done);
  b.addEventListener('pointercancel', done);
}

/** Draws the seam of the garment shown: the wall on its cut, and a ring for each magnet. */
function renderSeam() {
  for (const c of [...seamGroup.children]) { seamGroup.remove(c); (c as THREE.Line).geometry.dispose(); }
  const kit = garmentCut;
  if (kit?.cut && kit.section && garmentSplit && fittedObject) {
    const cut = kit.cut, at = (u: number, v: number) => new THREE.Vector3(...cutPoint(cut, u, v));
    const wall: THREE.Vector3[] = [];
    for (const loop of kit.section.outline) loop.forEach(([u, v], i) => { const [u2, v2] = loop[(i + 1) % loop.length]; wall.push(at(u, v), at(u2, v2)); });
    const rings: THREE.Vector3[] = [];
    for (const m of kit.sites ?? []) for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2, b = ((i + 1) / 24) * Math.PI * 2, r = cutDisc / 2;
      rings.push(at(m.u + r * Math.cos(a), m.v + r * Math.sin(a)), at(m.u + r * Math.cos(b), m.v + r * Math.sin(b)));
    }
    const lines = [new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(wall), seamMaterial), new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(rings), magnetMaterial)];
    for (const l of lines) l.renderOrder = 16;
    seamGroup.add(...lines);
  }
  showSeam();
}
/** The seam shows on the Clothing tab, where the cut is placed. */
function showSeam() { seamGroup.visible = seamGroup.children.length > 0 && tab === 'clothing'; }

/** the two halves of the garment shown, pulled apart across the cut: a look at them as the two pieces they are */
const apartGroup = new THREE.Group();
scene.add(apartGroup);
function showApart() {
  for (const c of [...apartGroup.children]) { apartGroup.remove(c); (c as THREE.Mesh).geometry.dispose(); }
  const on = $<HTMLInputElement>('cloth-split-apart').checked && tab === 'clothing' && !!garmentSplit && !!paint && !!fittedObject && !fitted;
  if (fittedObject) fittedObject.visible = tab !== 'goose' && !on;
  if (!on) return;
  const [nx, ny] = garmentSplit!.normal, level = Math.hypot(nx, ny) || 1, GAP = 9;
  const colours = palette.map((m) => new THREE.Color(m.color));
  halvesOfMesh(paint!.mesh, garmentSplit!, paint!.faceMaterial).forEach((h, i) => {
    // each face in its main colour; the second half a shade darker, so the two read as two
    const T = h.mesh.triangles, P = h.mesh.positions, pos = new Float32Array(T.length * 3), col = new Float32Array(T.length * 3), shade = i ? 0.74 : 1;
    for (let c = 0; c < T.length; c++) {
      const v = T[c] * 3, k = colours[h.faceMaterial![Math.floor(c / 3)]] ?? colours[0];
      pos[c * 3] = P[v]; pos[c * 3 + 1] = P[v + 1]; pos[c * 3 + 2] = P[v + 2];
      col[c * 3] = k.r * shade; col[c * 3 + 1] = k.g * shade; col[c * 3 + 2] = k.b * shade;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, fittedMaterial);
    m.position.set(((i ? -1 : 1) * GAP * nx) / level, ((i ? -1 : 1) * GAP * ny) / level, 0);
    apartGroup.add(m);
  });
}
$('cloth-split-apart').addEventListener('change', showApart);

/** Cut again is live when there is a garment and its cut is not the one the settings ask for. */
function updateRecut(o: Partial<GarmentOptions> = garmentOptions()) {
  const b = $<HTMLButtonElement>('cloth-recut'), view = $<HTMLButtonElement>('cloth-split-view');
  const have = !!garmentCut && !!fittedObject, pending = have && cutKey(o) !== cutFittedKey;
  b.disabled = !pending || garmentBusy;
  b.classList.toggle('primary', pending);
  b.title = !have ? 'Make or fit the garment first' : pending ? 'Cuts the garment shown where the cut is now, without fitting it again' : 'The garment shown is already cut this way';
  view.disabled = !have || !o.split || o.split === 'none';
  view.title = !have ? 'Make or fit the garment first' : view.disabled ? 'Choose a split first' : 'Lays the cut flat: see where the wall can hold a magnet, and place them yourself';
}

/** What a fit or a cut leaves for the next cut: the halves, the seam, the buttons. */
function takeCut(kit: CutKit | null | undefined, plane: SplitPlane | undefined, o: Partial<GarmentOptions>, notes: string[]) {
  const old = garmentCut;
  garmentCut = kit ?? null;
  if (old && old.whole !== garmentCut?.whole) retire(old);
  garmentSplit = plane ?? null;
  cutFittedKey = cutKey(o);
  cutPlacedKey = placeKey(o);
  cutDisc = boxNumber('cloth-split-magnet-dia') || 3;
  cutNote = notes.filter((n) => /split/i.test(n)).join('; ');
  renderSeam();
  showApart();
  updateCutGuide();
  refreshCutView();
}

/** Cuts the garment shown again, where the cut is now and with the magnets as they are set: the fit itself stays. */
async function recut() {
  const kit = garmentCut;
  if (!kit || !fittedObject || garmentBusy) return;
  const o = garmentOptions();
  garmentBusy = true;
  updateRecut(o);
  placeKnobs();
  status(o.split && o.split !== 'none' ? 'Cutting the garment…' : 'Putting the garment back in one piece…');
  await new Promise((r) => setTimeout(r, 20));
  try {
    const t0 = performance.now(), notes: string[] = [];
    const tagged = (m: ManifoldT) => (modelTags && garmentKind === 'wrap' ? fromManifoldTagged(m, modelTags.firstID, modelTags.count, modelTags.fallback ?? 0) : { mesh: fromManifold(m), faceMaterial: undefined as Uint8Array | undefined });
    let out: { mesh: IndexedMesh; faceMaterial?: Uint8Array }, plane: SplitPlane | undefined;
    const next: CutKit = { whole: kit.whole, frame: kit.frame, hem: kit.hem, neck: kit.neck };
    if (o.split && o.split !== 'none') {
      const r = await splitGarment(kit.whole, kit.frame, { ...DEFAULT_GARMENT, ...o, hem: kit.hem, neck: kit.neck } as GarmentOptions, notes);
      plane = r.plane;
      out = plane ? meshOfHalves(r.parts, modelTags && garmentKind === 'wrap' ? modelTags : undefined) : tagged(kit.whole);
      Object.assign(next, { cut: r.cut, section: r.section, sites: r.sites });
      retire(r); // the halves are kept as a mesh; the uncut garment stays for the next cut
    } else out = tagged(kit.whole);
    showFitted(out.mesh, out.faceMaterial, true);
    takeCut(next, plane, o, notes);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $('cloth-result').textContent = `Cut in ${secs} s. ${notes.join('; ') || 'One piece, not split.'}`;
    updateExports();
    status(plane ? `The garment is in two halves. ${cutNote}.` : notes.join('; ') || 'The garment is in one piece.');
  } catch (err) {
    status(`The cut failed: ${(err as Error).message}`);
  } finally {
    garmentBusy = false;
    updateRecut();
    placeKnobs();
    refreshHandleRows();
  }
}
$('cloth-recut').onclick = () => { void recut(); };

// the cut laid flat, for placing the magnets by hand
const cutView = createCutView($('cut-view'), {
  change: (sites) => { writeSites(sites); updateRecut(); },
  automatic: () => { writeSites(null); void recut(); },
  apply: () => { void recut(); },
  close: () => {},
});
/** What the flat view shows: the cut the garment has, with the magnets as they are set (those moved by hand since wait to be cut in). */
function cutViewModel(): Parameters<typeof cutView.show>[0] | null {
  const kit = garmentCut, o = garmentOptions();
  if (!kit?.section || !garmentSplit || !o.split || o.split === 'none') return null;
  const byHand = readSites();
  return {
    section: kit.section, sites: byHand ? byHand.map(([u, v]) => ({ u, v })) : kit.sites ?? [], diameter: cutDisc, pads: !!o.splitPads,
    sides: o.split === 'sides' ? ['back', 'front'] : [`the ${character.word}'s right`, `the ${character.word}'s left`],
    byHand: !!byHand, pending: cutKey(o) !== cutFittedKey, note: cutNote ? `Last cut: ${cutNote}.` : '',
  };
}
/** Brings the flat view up to date, when it is open. */
function refreshCutView() {
  if (!cutView.visible) return;
  const m = cutViewModel();
  if (!m) { cutView.hide(); return; }
  cutView.show(m, true);
}
$('cloth-split-view').onclick = async () => {
  if (cutView.visible) { cutView.hide(); return; }
  const o = garmentOptions();
  if (!garmentCut || !fittedObject || garmentBusy || !o.split || o.split === 'none') return;
  // it shows the cut the garment has: when the cut was moved since, or the garment is still whole, it is cut first
  if (!garmentSplit || placeKey(o) !== cutPlacedKey) await recut();
  const m = cutViewModel();
  if (!m) { status('The cut misses the garment: move it onto the garment first.'); return; }
  cutView.title = o.split === 'sides' ? 'The cut, flat: seen from the right side' : 'The cut, flat: seen from the front';
  cutView.show(m);
};
for (const id of ['cloth-split-magnets', 'cloth-split-magnet-dia', 'cloth-split-magnet-thick', 'cloth-split-pads', 'cloth-split-move', 'cloth-split-turn', 'cloth-split-lean']) $(id).addEventListener('change', refreshCutView);

async function makeGarment(kind: 'shirt' | 'wrap') {
  setClothMode(kind === 'shirt' ? 'shirt' : 'model');
  const o = garmentOptions();
  const natural = kind === 'wrap' && clothFit() === 'natural';
  if (!natural && o.neck! <= o.hem!) { status('The neck must be above the hem.'); return; }
  if (kind === 'wrap' && !accessoryManifold) { status('Choose a model to fit first, under Garment.'); return; }
  status(kind === 'shirt' ? 'Building the shirt…' : natural ? `Fitting the model to the ${character.word}…` : 'Wrapping the model over the body…');
  $<HTMLButtonElement>('make-shirt').disabled = true;
  $<HTMLButtonElement>('wrap-garment').disabled = true;
  garmentBusy = true;
  updateApply();
  updateRecut(o);
  placeKnobs();
  await new Promise((r) => setTimeout(r, 20));
  try {
    const t0 = performance.now();
    const handlesFit = natural ? readHandles() : [];
    const handlesNow = handleKey(handlesFit);
    const fit = natural ? await naturalFit(accessoryManifold!, gooseManifold, naturalOptions()) : null;
    const g = fit ? { ...fit, warnings: fit.notes } : kind === 'shirt' ? await contourGarment(gooseManifold, o) : await wrapGarment(accessoryManifold!, gooseManifold, o);
    clearFitted();
    contactClearance = o.clearance ?? 0.4;
    showFitted(g.mesh, g.faceMaterial);
    garmentKind = kind;
    applyContact();
    takeCut(g.recut, g.parts?.length === 2 ? g.splitPlane : undefined, o, g.warnings);
    handleMarks = fit?.handles ?? null;
    fittedHandleKey = handlesNow;
    fittedHandles = handlesFit;
    renderHandleMarks();
    garmentName = kind === 'shirt' ? `shirt.${o.hem}-${o.neck}` : `${rawName.replace(/\.[^.]+$/, '')}.${natural ? 'fitted' : 'wrapped'}`;
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $('cloth-result').textContent = `Done in ${secs} s: ${g.solid.volume().toFixed(0)} mm³, ${(g.mesh.triangles.length / 3).toLocaleString()} faces. ${g.warnings.join('; ')}`;
    retire(g); // the garment is kept as meshes from here on, and uncut for cutting it again
    updateExports();
    const wanted = !!o.split && o.split !== 'none';
    status(wanted && !garmentSplit ? 'Garment ready, but NOT split: the cut misses it. Move the cut onto the garment and press Cut again.' : `Garment ready${garmentSplit ? ' in two halves' : ''}. Export it on the right, or paint it on the Paint tab.`);
  } catch (err) {
    status(`Failed: ${(err as Error).message}`);
  } finally {
    garmentBusy = false;
    refreshHandleRows();
    updateRecut();
    placeKnobs();
    $<HTMLButtonElement>('make-shirt').disabled = false;
    $<HTMLButtonElement>('wrap-garment').disabled = !accessoryManifold;
  }
}
/** true while a garment is being made */
let garmentBusy = false;
let garmentName = 'shirt';
/** what the garment shown was made as, for saving it */
let garmentKind: 'shirt' | 'wrap' | null = null;
/** the cut of a split garment: the painted mesh is both halves, and this says which half a face is in */
let garmentSplit: SplitPlane | null = null;
$('make-shirt').onclick = () => { makeGarment('shirt'); };
$('wrap-garment').onclick = () => { makeGarment('wrap'); };

// ---------- where the garment touches the body: a contact map on the garment, or on the body under it ----------
// Measured once per garment shown (in a worker: a large garment takes a second or two), and drawn by meshes of its
// own hung under the garment and the character, so the paint's meshes and materials are never touched: they are only
// hidden, or the garment made see-through, while the map shows.
/** the clearance the garment shown was made with: touching is within it and a quarter millimetre */
let contactClearance = 0.4;
/** what was measured for the garment shown: each of its vertices' distance to the body (carried through its wall), and each of the body's to it (Infinity past the limit) */
let contact: { mesh: IndexedMesh; goose: IndexedMesh; garment: Float32Array; body: Float32Array; ms: number; levels: ContactLevels; summary: string; touching: number } | null = null;
let contactSerial = 0, contactBusy = false;
let contactView: 'garment' | 'body' = 'garment';
let contactWorker: Worker | null = null;
let contactGarment: THREE.Mesh | null = null, contactBody: THREE.Mesh | null = null;
const contactHidden = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const contactMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, flatShading: true });
const contactBodyMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
const seeThroughMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, transparent: true, opacity: 0.16, depthWrite: false });

/** A garment is shown that the map is for (not a fitted accessory). */
const contactFor = () => !!paint && !fitted && !!garmentKind && !!fittedObject;
const contactOn = () => $<HTMLInputElement>('cloth-contact-on').checked;

/** Each vertex's distance to the other surface, in the worker; on this thread a piece at a time when there is no worker. */
async function measureDistances(id: number, mesh: IndexedMesh, goose: IndexedMesh, maxDist: number, through: number): Promise<ContactAnswer> {
  // the worker gets copies, given to it outright
  const copy = (m: IndexedMesh) => ({ positions: m.positions.slice(), triangles: m.triangles.slice() });
  try {
    contactWorker ??= new Worker(new URL('./contact-worker.ts', import.meta.url), { type: 'module' });
    const w = contactWorker, job: ContactJob = { id, maxDist, through, garment: copy(mesh), body: copy(goose) };
    return await new Promise<ContactAnswer>((resolve, reject) => {
      const done = (e: MessageEvent<ContactAnswer>) => { if (e.data.id !== job.id) return; w.removeEventListener('message', done); w.removeEventListener('error', fail); resolve(e.data); };
      const fail = (e: ErrorEvent) => { w.removeEventListener('message', done); w.removeEventListener('error', fail); reject(new Error(e.message || 'the worker failed')); };
      w.addEventListener('message', done);
      w.addEventListener('error', fail);
      w.postMessage(job, [job.garment.positions.buffer, job.garment.triangles.buffer, job.body.positions.buffer, job.body.triangles.buffer]);
    });
  } catch {
    contactWorker?.terminate();
    contactWorker = null;
    const t0 = performance.now(), STEP = 40000;
    const run = async (pts: Float32Array, other: IndexedMesh) => {
      const g = triangleGrid(other, 2), out = new Float32Array(pts.length / 3);
      for (let i = 0; i < out.length; i += STEP) { surfaceDistances(pts, g, maxDist, out, i, Math.min(out.length, i + STEP)); await new Promise((r) => setTimeout(r, 0)); }
      return out;
    };
    const garment = await run(mesh.positions, goose), body = await run(goose.positions, mesh);
    return { id, garment, shown: spreadNear(mesh.positions, garment, through), body, ms: performance.now() - t0 };
  }
}

/** The height the neck starts at: the lowest above the body where the character is under 52 mm across. */
const neckFromCache = new WeakMap<IndexedMesh, number>();
function neckFrom(): number {
  let z = neckFromCache.get(gooseMesh);
  if (z !== undefined) return z;
  z = 100;
  for (let h = 70; h <= 150; h += 2) {
    const loop = gooseOutline(h);
    if (!loop) continue;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < loop.length; k += 2) { x0 = Math.min(x0, loop[k]); x1 = Math.max(x1, loop[k]); y0 = Math.min(y0, loop[k + 1]); y1 = Math.max(y1, loop[k + 1]); }
    if (Math.max(x1 - x0, y1 - y0) - 8 < 52) { z = h; break; } // the outline is 4 mm out all round
  }
  neckFromCache.set(gooseMesh, z);
  return z;
}
const REGIONS = ['the chest', 'the left side', 'the back', 'the right side', 'the front of the neck', 'the left of the neck', 'the back of the neck', 'the right of the neck'];
/**
 * What the map says in words: how much of the body the garment touches, and where most. It is measured on the body,
 * whose triangles are small: a coarse garment's big triangles can rest on it between corners that are farther off.
 */
function contactSummary(mesh: IndexedMesh, dist: Float32Array, levels: ContactLevels): { text: string; touching: number } {
  const frame = garmentCut?.frame;
  const neck = neckFrom();
  // which quarter round the body (front, the goose's left, back, its right) and whether on the neck
  const binOf = frame ? (x: number, y: number, z: number) => {
    let a = Math.atan2(y - frame.centre[1], x - frame.centre[0]) - frame.front;
    a -= Math.PI * 2 * Math.round(a / (Math.PI * 2));
    const quarter = ((Math.round(a / (Math.PI / 2)) % 4) + 4) % 4;
    return quarter + (z >= neck ? 4 : 0);
  } : undefined;
  const touch = touchingArea(mesh, dist, levels.touch, binOf, 8), close = touchingArea(mesh, dist, levels.close);
  const cm2 = (a: number) => (a / 100 >= 10 ? (a / 100).toFixed(0) : (a / 100).toFixed(1));
  if (touch.area < 1) return { text: `It does not touch the body anywhere (nothing within ${levels.touch.toFixed(2)} mm). ${cm2(close.area)} cm² is within ${levels.close.toFixed(1)} mm.`, touching: 0 };
  const where = [...touch.bins].map((a, i) => ({ a, i })).filter((b) => b.a >= 0.15 * touch.area).sort((p, q) => q.a - p.a).slice(0, 3).map((b) => REGIONS[b.i]);
  const list = where.length > 1 ? `${where.slice(0, -1).join(', ')} and ${where.at(-1)}` : where[0] ?? '';
  return { text: `Touches the body over ${cm2(touch.area)} cm²${list ? `, mostly ${list}` : ''}; within ${levels.close.toFixed(1)} mm over ${cm2(close.area)} cm².`, touching: touch.area };
}

/** Measures the garment shown against the body, then shows the map (when it is still wanted). */
async function measureContact() {
  if (!contactFor() || contactBusy) return;
  const mesh = paint!.mesh, goose = gooseMesh, serial = ++contactSerial;
  const levels = contactLevels(contactClearance);
  contactBusy = true;
  $('cloth-contact-summary').textContent = 'Measuring where it touches…';
  try {
    const t0 = performance.now();
    // the outside shows what its inside touches, through a wall up to 4 mm thick (or the wall asked for, when thicker)
    const answer = await measureDistances(serial, mesh, goose, levels.close + 0.25, Math.max(4, (boxNumber('cloth-thick') || 0) + 1));
    if (answer.error) throw new Error(answer.error);
    if (serial !== contactSerial || !paint || paint.mesh !== mesh || gooseMesh !== goose) return; // the garment changed meanwhile
    const { text, touching } = contactSummary(goose, answer.body, levels);
    contact = { mesh, goose, garment: answer.shown, body: answer.body, ms: performance.now() - t0, levels, summary: text, touching };
    status(`Contact measured in ${(contact.ms / 1000).toFixed(1)} s. ${text}`);
  } catch (err) {
    status(`Could not measure where it touches: ${(err as Error).message}`);
    $<HTMLInputElement>('cloth-contact-on').checked = false;
  } finally {
    contactBusy = false;
    applyContact();
  }
}

/** Colours a mesh's vertices by the map over their own colours. */
function contactGeometry(mesh: IndexedMesh, dist: Float32Array, levels: ContactLevels, base: Float32Array, smooth: boolean): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.triangles, 1));
  if (smooth) g.computeVertexNormals();
  const col = new Float32Array(mesh.positions.length), c = [0, 0, 0], b: [number, number, number] = [0, 0, 0];
  for (let v = 0; v < dist.length; v++) {
    b[0] = base[v * 3]; b[1] = base[v * 3 + 1]; b[2] = base[v * 3 + 2];
    contactColour(dist[v], levels, b, c);
    col[v * 3] = c[0]; col[v * 3 + 1] = c[1]; col[v * 3 + 2] = c[2];
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
/** Each vertex in the colour of a face it is on. */
function vertexColours(mesh: IndexedMesh, faceMaterial: ArrayLike<number> | null, materials: Material[], fallback: string): Float32Array {
  const rgb = materials.map((m) => new THREE.Color(m.color)), other = new THREE.Color(fallback);
  const out = new Float32Array(mesh.positions.length), T = mesh.triangles;
  for (let i = 0; i < T.length; i++) {
    const k = faceMaterial ? rgb[faceMaterial[(i / 3) | 0]] ?? rgb[0] ?? other : other;
    out[T[i] * 3] = k.r; out[T[i] * 3 + 1] = k.g; out[T[i] * 3 + 2] = k.b;
  }
  return out;
}
function dropContactMesh(m: THREE.Mesh | null) { if (m) { m.removeFromParent(); m.geometry.dispose(); } }

/**
 * Shows the map, or puts the garment and the character back as they were: it shows on the Clothing tab with the box
 * ticked once the garment shown is measured. `off` puts everything back whatever is asked (for a thumbnail).
 */
function applyContact(off = false) {
  const have = contactFor();
  $('cloth-contact').classList.toggle('hidden', !have);
  const wanted = have && tab === 'clothing' && contactOn();
  $('cloth-contact-view').classList.toggle('hidden', !wanted);
  if (wanted && (!contact || contact.mesh !== paint!.mesh || contact.goose !== gooseMesh) && !contactBusy) void measureContact();
  const ready = wanted && !off && !!contact && contact.mesh === paint!.mesh && contact.goose === gooseMesh;
  const onGarment = ready && contactView === 'garment', onBody = ready && contactView === 'body';
  // the garment: its own look, hidden under the map, or see-through over the body's
  if (fittedObject) {
    if (onGarment && contactGarment?.parent !== fittedObject) {
      dropContactMesh(contactGarment);
      contactGarment = new THREE.Mesh(contactGeometry(contact!.mesh, contact!.garment, contact!.levels, vertexColours(contact!.mesh, paint!.faceMaterial, palette, '#9aa3ad'), false), contactMaterial);
      fittedObject.add(contactGarment);
    }
    fittedObject.material = onGarment ? contactHidden : onBody ? seeThroughMaterial : fittedMaterial;
    for (const c of fittedObject.children) c.visible = c === contactGarment ? onGarment : !ready;
  }
  if (!onGarment && contactGarment) { dropContactMesh(contactGarment); contactGarment = null; }
  // the character: its own look, or hidden under the map of where the garment touches it
  if (gooseObject) {
    if (onBody && contactBody?.parent !== gooseObject) {
      dropContactMesh(contactBody);
      contactBody = new THREE.Mesh(contactGeometry(contact!.goose, contact!.body, contact!.levels, vertexColours(contact!.goose, gooseFaceMaterial, gooseMaterials, '#e9dcc3'), true), contactBodyMaterial);
      gooseObject.add(contactBody);
    }
    gooseObject.material = onBody ? contactHidden : gooseFaceMaterial ? gooseColouredMaterial : gooseMaterial;
  }
  if (!onBody && contactBody) { dropContactMesh(contactBody); contactBody = null; }
  contactShown = ready;
  guides.visible = ringsWanted();
  // the legend and what it says
  const legend = $('cloth-contact-legend');
  legend.classList.toggle('hidden', !ready);
  if (contact) {
    const L = contact.levels;
    legend.innerHTML = `<span><i class="sw touch"></i>touching, ≤ ${L.touch.toFixed(2)} mm</span><span><i class="sw close"></i>close, ≤ ${L.close.toFixed(1)} mm</span>`;
  }
  const summary = $('cloth-contact-summary');
  if (!wanted) summary.textContent = '';
  else if (ready) summary.textContent = contact!.summary;
  for (const b of $('cloth-contact-view').querySelectorAll<HTMLButtonElement>('button')) { b.classList.toggle('active', b.dataset.v === contactView); b.setAttribute('aria-selected', String(b.dataset.v === contactView)); }
}
$('cloth-contact-on').addEventListener('change', () => applyContact());
for (const b of $('cloth-contact-view').querySelectorAll<HTMLButtonElement>('button')) b.onclick = () => { contactView = b.dataset.v as 'garment' | 'body'; applyContact(); };

// ---------- magnet hole tool ----------
$<HTMLSelectElement>('hole-mode').onchange = (e) => {
  $('skin-row').classList.toggle('hidden', (e.target as HTMLSelectElement).value !== 'embedded');
  $('hole-dome-row').classList.toggle('hidden', (e.target as HTMLSelectElement).value === 'embedded');
};

const raycaster = new THREE.Raycaster();
let downAt = [0, 0];
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; // a drag, not a click
  if (tab === 'paint' && e.button === 0 && paint && fittedObject) {
    const [x, y] = local(e);
    if (e.altKey || spacePan) return; // a colour picked on the way down, or the end of a pan
    if (paintTool === 'pick') {
      pickColourAt(x, y);
    } else if (paintTool === 'bucket') {
      // the drawn triangle under the cursor says which face, and which piece of it when it is painted in part
      const rect = renderer.domElement.getBoundingClientRect();
      raycaster.setFromCamera(new THREE.Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1), camera);
      const hit = raycaster.intersectObject(fittedObject)[0];
      const t = hit?.faceIndex ?? -1;
      if (t < 0 || paint.triFace[t] < 0) { status('Click on the part to fill a region.'); return; }
      paint.snapshot();
      const n = paint.bucket(paint.triFace[t], paint.triLeaf[t], activeMaterial, {
        maxAngleDeg: Number($<HTMLInputElement>('bucket-angle').value),
        smart: $<HTMLInputElement>('bucket-smart').checked,
        specks: $<HTMLInputElement>('bucket-specks').checked,
      });
      updatePaintInfo();
      status(n ? `Filled ${n.toLocaleString()} faces ${palette[activeMaterial].name}.` : 'That region is already this colour.');
    } else if (paintTool === 'corners') {
      corners.push([x, y]);
      $<HTMLButtonElement>('corners-apply').disabled = corners.length < 3;
      $('corners-info').textContent = `${corners.length} corner${corners.length === 1 ? '' : 's'}.${corners.length >= 3 ? ' Double-click, Enter or Fill inside to paint.' : ''}`;
      drawOverlay();
    } else if (paintTool === 'text') {
      stampText(x, y);
    } else if (paintTool === 'image') {
      stampImage(x, y);
    }
    return;
  }
  if (tab === 'clothing' && e.button === 0 && handleDragged) return;
  if (tab === 'clothing' && grabMode && e.button === 0) { grabAt(e); return; }
  if (tab === 'accessory' && moveMode && e.button === 0 && (fittedObject || accessoryObject)) {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const target = fittedObject ?? accessoryObject!;
    const hit = raycaster.intersectObject(target, false)[0]; // the model itself, not the crop's sheet on it
    if (!hit) { status(isFree() ? 'Click on the model: that spot goes on the plug.' : 'Click on the model to put the magnet there.'); return; }
    moveMountTo(hit.point);
    return;
  }
  if (tab === 'accessory' && accessoryObject && accessoryObject.visible && !gizmo.dragging) {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    if (cropGizmo.dragging || cropGizmo.axis) return; // the crop's arrow
    showGizmo(raycaster.intersectObject(accessoryObject, false).length > 0);
    return;
  }
  if (tab !== 'hole' || !gooseObject) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(gooseObject)[0];
  if (!hit || !hit.face) return;
  const n = hit.face.normal.clone().transformDirection(gooseObject.matrixWorld).normalize();
  pick = { point: [hit.point.x, hit.point.y, hit.point.z], normal: [n.x, n.y, n.z] };
  if (pickMarker) scene.remove(pickMarker);
  pickMarker = new THREE.ArrowHelper(n, hit.point, 10, 0xff6060, 3, 2);
  scene.add(pickMarker);
  $('pick').textContent = `Picked (${pick.point.map((v) => v.toFixed(1)).join(', ')}), normal (${pick.normal.map((v) => v.toFixed(2)).join(', ')})`;
  $<HTMLButtonElement>('cut-hole').disabled = false;
});

$('cut-hole').onclick = async () => {
  if (!pick) return;
  const name = $<HTMLInputElement>('hole-name').value.trim() || 'point';
  const mode = $<HTMLSelectElement>('hole-mode').value as 'open' | 'embedded';
  status('Cutting hole…');
  await new Promise((r) => setTimeout(r, 20));
  try {
    const result = await addMagnetHole(gooseManifold, gooseMesh, {
      point: pick.point,
      axis: pick.normal,
      diameter: Number($<HTMLInputElement>('hole-dia').value),
      thickness: Number($<HTMLInputElement>('hole-thick').value),
      mode,
      skin: Number($<HTMLInputElement>('hole-skin').value),
      dome: domeChoice('hole-dome'),
      domeRise: boxNumber('hole-dome-rise'),
    });
    const whole = gooseManifold;
    gooseManifold = result.model;
    retire(whole);
    if (gooseFaceMaterial) {
      const tagged = fromManifoldTagged(gooseManifold, gooseFirstID, gooseMaterials.length, gooseFallback);
      setGoose(tagged.mesh, tagged.faceMaterial);
    } else {
      setGoose(fromManifold(gooseManifold));
    }
    profile.points[name] = result.point;
    savePosition();
    activePoint = name;
    restorePosition();
    renderPoints();
    $('hole-result').textContent = `${mode} hole "${name}" cut.` + (result.pauseZ !== undefined ? ` Pause the print at Z = ${result.pauseZ.toFixed(2)} mm to insert the magnet.` : '') + roofNote(result.roof).replace(/pocket/g, 'hole');
    status(`Hole "${name}" added. Export the ${character.word} STL to print it.`);
    if (pickMarker) { scene.remove(pickMarker); pickMarker = null; }
    pick = null;
    $<HTMLButtonElement>('cut-hole').disabled = true;
  } catch (err) {
    status(`Cut failed: ${(err as Error).message}`);
  }
};

$('export-goose').onclick = () => download(`${character.id}.holed.stl`, serializeStl(gooseMesh));
$('export-profile').onclick = () => download(character.files.profile, new TextEncoder().encode(JSON.stringify(profile, null, 2)));

/** A download in the browser; the Save dialog on the desktop. */
function download(name: string, bytes: Uint8Array) {
  saveExport(name, bytes).catch((err) => status(`Could not save ${name}: ${(err as Error).message}`));
}
/** Several files at once: downloads in the browser; on the desktop one Save dialog for the first, and the others go beside it. */
function downloadAll(files: [string, Uint8Array][]) {
  saveExports(files).then((saved) => {
    if (!saved) return; // cancelled
    if (files.length > 1) status(`Saved ${saved.length} files: ${saved.join(', ')}.`);
  }).catch((err) => status(`Could not save ${files.map((f) => f[0]).join(', ')}: ${(err as Error).message}`));
}


// ---------- the print tab (Goose, Otter or Bear): the slide-in-magnet print ----------
// The goose's is built from the project 3MFs served beside it (goose.3mf, goose-voids.3mf) with src/slots-build.ts, the
// same code as `npm run build-slots`; the otter's and the bear's from the one in the view with their plans in
// src/slide-in-characters.ts, as `npm run build-otter` / `npm run build-bear`.
// Shown in place of the fitting character, exported as a print 3MF or a zip of STLs.
let slotsSource: { parts: Part[]; voids: Part[] } | null = null;
let slotsBuilt: SlotsBuild | null = null;
/** the otter's or the bear's build */
let figureBuilt: CharacterSlotsBuild | null = null;
let slotsObjects: BuildObject[] | null = null;
let slotsBuilding = false;
const slotsGroup = new THREE.Group();
slotsGroup.visible = false;
scene.add(slotsGroup);
const slotsMaterials = {
  orange: new THREE.MeshStandardMaterial({ color: 0xff8000, roughness: 0.7 }),
  green: new THREE.MeshStandardMaterial({ color: 0x3cc83c, roughness: 0.7 }),
  key: new THREE.MeshStandardMaterial({ color: 0x6fb1ff, roughness: 0.5 }),
  magnet: new THREE.MeshStandardMaterial({ color: 0x55555f, roughness: 0.4, metalness: 0.6 }),
  eyes: new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.5 }),
};
const SLOT_VERSION_NOTES: Record<Character['id'], Record<string, string>> = {
  goose: {
    side: 'A rectangular bore square to the channel; the keys are flat bars that lie on a side to print.',
    upright: 'The same bore; the belly keys get a level inner end and print standing on it, upside down, so their outer face has the belly\'s own layer lines. The head key still lies on its side, and wing keys that carry their magnets lie down too, pocket up.',
    swept: 'The magnet\'s own shape swept along the channel, so the channel is as small as it can be; the keys have six sloping sides and lie on the seat\'s face plane to print.',
  },
  otter: {
    side: 'A rectangular bore square to each channel; the keys are flat bars that lie on a side to print.',
    upright: 'The same bore; the keys print standing on the end that is part of the base, so it has the base\'s finish. They lean like their channels and the head key is about 114 mm tall: give it a brim.',
    swept: 'The magnet\'s own shape swept along each channel: a round bore up to the head, a flattened one to the chest. The keys print standing on their base end; give the head key a brim.',
  },
  bear: {
    side: 'A rectangular bore square to the head\'s channel; the key is a flat bar that lies on a side to print. The paws\' magnets go into their open pockets from below, with glue.',
    upright: 'The same bore; the head key prints standing on the end that is part of the base, so it has the base\'s finish. It is about 109 mm tall: give it a brim.',
    swept: 'The magnet\'s own shape swept along the head\'s channel, so the channel is as small as it can be. The key prints standing on its base end; give it a brim.',
  },
};
const slotVersionNote = () => SLOT_VERSION_NOTES[character.id][$<HTMLSelectElement>('slots-version').value] ?? '';
function slotOptions(): SlotOptions {
  const version = $<HTMLSelectElement>('slots-version').value;
  const n = (id: string, fallback: number) => { const v = Number($<HTMLInputElement>(id).value); return Number.isFinite(v) ? v : fallback; };
  return {
    style: version === 'swept' ? 'swept' : 'flat',
    keyEnd: version === 'upright' ? 'level' : 'square',
    channelClear: n('slots-clear', DEFAULT_SLOTS.channelClear),
    keyClear: n('slots-key-clear', DEFAULT_SLOTS.keyClear),
    keyGap: n('slots-gap', DEFAULT_SLOTS.keyGap),
    boreStart: DEFAULT_SLOTS.boreStart,
    cradle: character.id === 'goose' && $<HTMLInputElement>('slots-cradle').checked
      ? { clear: n('slots-cradle-clear', DEFAULT_SLOTS.cradle!.clear), slack: DEFAULT_SLOTS.cradle!.slack }
      : null,
    tongue: character.id === 'goose' && $<HTMLInputElement>('slots-tongue').checked
      ? { proud: n('slots-proud', 1.5), clear: n('slots-tongue-clear', 0.15), size: [n('slots-tongue-w', 6), n('slots-tongue-h', 2)], offset: DEFAULT_SLOTS.tongue!.offset }
      : null,
  };
}
/** Forgets the build (another character, or the one in the view changed). */
function resetSlots() {
  slotsBuilt = null; figureBuilt = null; slotsObjects = null;
  for (const o of [...slotsGroup.children]) { slotsGroup.remove(o); (o as THREE.Mesh).geometry?.dispose(); }
  $('slots-result').textContent = 'Not built yet.';
  for (const id of ['export-slots-3mf', 'export-slots-stl']) $<HTMLButtonElement>(id).disabled = true;
}
async function buildSlotsNow() {
  if (slotsBuilding) return;
  slotsBuilding = true;
  const c = character;
  $<HTMLButtonElement>('build-slots').disabled = true;
  status(`Building the slide-in ${c.word}…`);
  await new Promise((r) => setTimeout(r, 20));
  try {
    const options = slotOptions();
    let channels: Record<string, { length: number; bore: [number, number]; key: ManifoldT; tongue: ManifoldT | null }>, notes: string[];
    const figure = slideInCharacter(c.id);
    if (figure) {
      const b = await buildSlideIn(figure, gooseManifold, profile, options, () => {});
      if (c !== character) return;
      resetSlots();
      figureBuilt = b;
      slotsObjects = layoutCharacter(b, characterPaint(b, gooseFirstID), c.id);
      ({ channels, notes } = b);
    } else {
      if (!slotsSource) {
        const [a, b] = await Promise.all([
          fetch(import.meta.env.BASE_URL + 'goose.3mf').then((r) => { if (!r.ok) throw new Error('goose.3mf is not served'); return r.arrayBuffer(); }),
          fetch(import.meta.env.BASE_URL + 'goose-voids.3mf').then((r) => { if (!r.ok) throw new Error('goose-voids.3mf is not served'); return r.arrayBuffer(); }),
        ]);
        slotsSource = { parts: await parse3mf(a), voids: await parse3mf(b) };
      }
      const b = await buildSlots(slotsSource.parts, slotsSource.voids, options, () => {});
      if (c !== character) return;
      resetSlots();
      slotsBuilt = b;
      slotsObjects = layoutBuild(b);
      ({ channels, notes } = b);
    }
    showSlots();
    const f = (v: number) => v.toFixed(1);
    const lines = Object.entries(channels).map(([name, ch]) => `${name.replace('_', ' ')}: ${f(ch.length)} mm channel, bore ${f(ch.bore[0])} × ${f(ch.bore[1])} mm, key ${f(ch.key.volume() / 1000)} cm³${ch.tongue ? `, tongue ${f(options.tongue!.proud)} mm proud` : ''}`);
    $('slots-result').textContent = [...lines, ...notes].join(' · ');
    for (const id of ['export-slots-3mf', 'export-slots-stl']) $<HTMLButtonElement>(id).disabled = false;
    status(`Slide-in ${c.word} built: ${Object.keys(channels).length} channels, ${slotsObjects!.length} objects to print${notes.length ? '; ' + notes.join(' ') : '.'}`);
    if (tab === 'goose') frameView();
  } catch (err) {
    status(`Build failed: ${(err as Error).message}`);
  } finally {
    slotsBuilding = false;
    $<HTMLButtonElement>('build-slots').disabled = false;
  }
}
/** The built character in the view: the body as it prints, keys (and the goose's beak) and magnets in place. */
function showSlots() {
  for (const o of [...slotsGroup.children]) { slotsGroup.remove(o); (o as THREE.Mesh).geometry?.dispose(); }
  const add = (m: ManifoldT, material: THREE.Material) => slotsGroup.add(new THREE.Mesh(toGeometry(fromManifold(m)), material));
  const showKeys = $<HTMLInputElement>('slots-show-keys').checked, showMagnets = $<HTMLInputElement>('slots-show-magnets').checked;
  if (figureBuilt) {
    const body = fromManifoldTagged(figureBuilt.body, gooseFirstID, gooseMaterials.length, gooseFallback);
    slotsGroup.add(new THREE.Mesh(colouredGeometry(body.mesh, body.faceMaterial, gooseMaterials), gooseColouredMaterial));
    for (const ch of Object.values(figureBuilt.channels)) {
      if (showKeys) add(ch.key, slotsMaterials.key);
      if (showMagnets) add(ch.magnet, slotsMaterials.magnet);
    }
    return;
  }
  if (!slotsBuilt) return;
  add(slotsBuilt.goose.body, gooseMaterial);
  add(slotsBuilt.goose.base, slotsMaterials.green);
  for (const l of slotsBuilt.goose.legs) add(l, slotsMaterials.orange);
  if ($<HTMLInputElement>('slots-show-beak').checked) add(slotsBuilt.beak, slotsMaterials.orange);
  for (const ch of Object.values(slotsBuilt.channels)) {
    if (showKeys) add(ch.key, slotsMaterials.key);
    if (showMagnets) add(ch.magnet, slotsMaterials.magnet);
  }
}
$('build-slots').onclick = () => { void buildSlotsNow(); };
$<HTMLSelectElement>('slots-version').onchange = () => { $('slots-version-note').textContent = slotVersionNote(); };
for (const id of ['slots-show-keys', 'slots-show-beak', 'slots-show-magnets']) $<HTMLInputElement>(id).onchange = showSlots;
const slotFileName = (o: { name: string }, p: { name: string }) => `${o.name === p.name ? p.name : `${o.name}-${p.name}`}.stl`.replace(/\s+/g, '-');
$('export-slots-3mf').onclick = () => {
  if (!slotsObjects) return;
  const figure = slideInCharacter(character.id);
  if (figureBuilt && figure) download(`${figure.id}-slots.3mf`, write3mfBuild(slotsObjects, gooseMaterials, `${figure.name}, slide-in magnets`));
  else if (slotsBuilt) download('goose-slots.3mf', write3mfBuild(slotsObjects, slotsBuilt.materials, 'Gus Gus Goose, slide-in magnets'));
};
$('export-slots-stl').onclick = () => { if (slotsObjects) download(`${character.id}-slots-parts.zip`, zipStore(slotsObjects.flatMap((o) => o.parts.map((p) => [slotFileName(o, p), serializeStl(p.mesh)] as [string, Uint8Array])))); };

// ---------- the library: save the build, open it again later ----------
// A build keeps the file it was made from, every setting (as the panel's inputs hold them, plus each position's
// placement, the moved puck or mount, the picture's trace settings and the palette), the fitted part with its paint,
// a 3MF of it and a thumbnail. Opening it loads the file again, puts the settings back, fits again and lays the paint
// back on: straight onto the same faces when the fit comes out the same, else by where it lay.
interface SavedState {
  version: 1;
  /** the character it was made for (absent: the goose) */
  character?: Character['id'];
  inputs: Record<string, string | boolean>;
  activePoint: string;
  positions: [string, PositionState][];
  puckAt?: [number, number];
  flatMountAt?: [number, number];
  flatImageSettings?: Partial<ImageSettings>;
  palette: Material[];
  garment: 'shirt' | 'wrap' | null;
  fitted: boolean;
  tab: string;
  camera: { position: number[]; target: number[] };
}
/** the build open in the editor when it came from (or went to) the library */
let currentBuild: BuildMeta | null = null;
/** the file the loaded model or picture came from, kept to save with the build */
let sourceFile: { name: string; bytes: Uint8Array } | null = null;
/** the editor tab to go back to from the Library */
let editorTab = 'accessory';

/** Inputs that are part of a build: every named field of the panel and the export column, but not file pickers or the library's own. */
function buildInputs(): (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[] {
  return [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('#panel [id]:is(input, select, textarea), #editor-right [id]:is(input, select, textarea)')]
    .filter((el) => !(el instanceof HTMLInputElement && el.type === 'file') && !el.closest('#tab-library'));
}
function readInputs(): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const el of buildInputs()) out[el.id] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value;
  return out;
}
/**
 * Puts saved values back without firing their handlers (the caller rebuilds what they feed), then lines up the sliders.
 * A field the build was saved without (one added since) goes back to what it starts at, so a build is not opened with
 * whatever that field happens to hold now.
 */
function writeInputs(values: Record<string, string | boolean>) {
  for (const el of buildInputs()) {
    if (!(el.id in values)) {
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = el.defaultChecked;
      else if (el instanceof HTMLSelectElement) el.selectedIndex = Math.max(0, [...el.options].findIndex((o) => o.defaultSelected));
      else el.value = el.defaultValue;
      continue;
    }
    const v = values[el.id];
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = v === true;
    else el.value = String(v);
  }
  for (const r of document.querySelectorAll<HTMLInputElement>('#panel input[type="range"]')) syncSlider(r.id);
  $('skin-row').classList.toggle('hidden', $<HTMLSelectElement>('hole-mode').value !== 'embedded');
  $('hole-dome-row').classList.toggle('hidden', $<HTMLSelectElement>('hole-mode').value === 'embedded');
}

function savedState(): SavedState {
  savePosition();
  return {
    version: 1,
    character: character.id,
    inputs: readInputs(),
    activePoint,
    positions: [...positions],
    puckAt, flatMountAt,
    flatImageSettings: flatDesign ? flatImageSettings : undefined,
    palette: palette.map((m) => ({ ...m })),
    garment: paint && !fitted ? garmentKind : null,
    fitted: !!paint,
    tab: tab === 'library' ? editorTab : tab,
    camera: { position: camera.position.toArray(), target: controls.target.toArray() },
  };
}
/** The saved settings, put back where loading the file would have set its defaults. */
function applySaved(st: SavedState) {
  positions.clear();
  for (const [k, v] of st.positions) positions.set(k, v);
  if (st.activePoint === 'neck' || st.activePoint === PREFITTED || profile.points[st.activePoint] || (isFace(st.activePoint) && bill())) activePoint = st.activePoint;
  writeInputs(st.inputs);
  // a build saved before the natural fit existed was wrapped: it opens as it was made
  if (!('cloth-fit' in st.inputs)) { $<HTMLSelectElement>('cloth-fit').value = 'wrap'; legacyWrap = true; }
  updateFitControls();
  puckAt = st.puckAt;
  flatMountAt = st.flatMountAt;
  if (st.flatImageSettings) flatImageSettings = st.flatImageSettings;
  renderPoints();
  updateMountControls();
  updateGuides();
}

const sameArray = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
/** Lays saved paint on the part just fitted: face for face when it is the same mesh, else from where it lay. */
function restorePaint(bytes: Uint8Array): string {
  if (!paint) return '';
  const saved = decodePart(bytes);
  if (sameArray(saved.mesh.triangles, paint.mesh.triangles) && sameArray(saved.mesh.positions, paint.mesh.positions)) {
    paint.restore(saved.faceMaterial, saved.trees);
  } else {
    const old = new PaintModel(saved.mesh);
    old.restore(saved.faceMaterial, saved.trees);
    paint.transferFrom(old, (p) => p);
  }
  paint.recolor();
  updatePaintInfo();
  updateExports();
  return paint.painted ? ' Its paint is back on.' : '';
}

/** The view as it is, cropped square, without the magnet markers, rings or grid. */
async function captureThumbnail(size = 512): Promise<Uint8Array> {
  applyContact(true); // the garment and the character in their own colours
  const hide = [markers, guides, cutGuide, seamGroup, grid, gizmo.getHelper(), cropGizmo.getHelper(), cropSheet, cropAway, pickMarker].filter((o): o is THREE.Object3D => !!o);
  const was = hide.map((o) => o.visible);
  for (const o of hide) o.visible = false;
  // the part fills the middle with a little of the goose round it, seen from where the view looks now
  const cam = camera.clone();
  const subject = fittedObject ?? (accessoryObject?.visible ? accessoryRoot : null) ?? (ghost?.visible ? ghost : null);
  if (subject) {
    const box = new THREE.Box3().setFromObject(subject);
    if (!box.isEmpty()) {
      const centre = box.getCenter(new THREE.Vector3());
      const radius = Math.max(20, box.getSize(new THREE.Vector3()).length() / 2) * 2.8;
      const dir = camera.position.clone().sub(controls.target).normalize();
      const vfov = THREE.MathUtils.degToRad(cam.fov), hfov = 2 * Math.atan(Math.tan(vfov / 2) * cam.aspect);
      cam.position.copy(centre).addScaledVector(dir, radius / Math.sin(Math.min(vfov, hfov) / 2));
      cam.lookAt(centre);
      cam.updateMatrixWorld();
    }
  }
  renderer.render(scene, cam);
  const src = renderer.domElement, w = src.width, h = src.height, s = Math.min(w, h);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  c.getContext('2d')!.drawImage(src, (w - s) / 2, (h - s) / 2, s, s, 0, 0, size, size); // same task as the render, so the buffer is still there
  hide.forEach((o, i) => { o.visible = was[i]; });
  applyContact();
  return canvasPng(c);
}

const stripExt = (n: string) => n.replace(/\.[^.]+$/, '');
/** What is in the editor, as the library files it: something loaded, or a garment made. */
function buildKind(): BuildMeta['kind'] | null {
  if (paint && !fitted && garmentKind) return 'garment';
  if (flatDesign) return 'picture';
  if (rawModel) return 'model';
  return null;
}
function suggestedName(): string {
  const kind = buildKind();
  if (kind === 'garment') return garmentKind === 'shirt' ? 'Shirt' : stripExt(sourceFile?.name ?? 'Garment');
  const what = stripExt((kind === 'picture' ? flatName : rawName) || 'Accessory');
  return activePoint ? `${what} (${activePoint.replace('_', ' ')})` : what;
}

/** Saves what is in the editor to the library: over the build it was opened from, or as a new one. */
async function saveToLibrary() {
  const kind = buildKind();
  if (!kind || tab === 'library') { status('Load a model or a picture, or make a garment, to save it to the library.'); return; }
  const thumb = await captureThumbnail();
  const thumbUrl = URL.createObjectURL(new Blob([thumb as BlobPart], { type: 'image/png' }));
  const initial = currentBuild
    ? { name: currentBuild.name, description: currentBuild.description, tags: currentBuild.tags, collection: currentBuild.collection }
    : { name: suggestedName(), description: '', tags: [], collection: kind === 'garment' ? 'clothing' : '' };
  const answer = await library.detailsDialog({ title: currentBuild ? `Save ${currentBuild.name}` : 'Save to library', initial, thumbUrl, saveAsNew: !!currentBuild });
  URL.revokeObjectURL(thumbUrl);
  if (!answer) return;
  status('Saving to the library…');
  await new Promise((r) => setTimeout(r, 20));
  try {
    const state = savedState();
    const files: Record<string, Uint8Array> = { 'state.json': jsonBytes(state), 'thumb.png': thumb };
    const garmentSource = kind !== 'garment' || garmentKind === 'wrap';
    if (sourceFile && garmentSource) files[`source-${safeName(sourceFile.name)}`] = sourceFile.bytes;
    if (paint) { files['part.bin'] = encodePart(paint); files['part.3mf'] = painted3mf().bytes; }
    const now = Date.now();
    const reuse = currentBuild && !answer.asNew ? currentBuild : null;
    const store = libraryStore();
    // saving over a build keeps what it was as the newest version in its history, so any earlier save can be opened again
    const past = reuse ? await pushVersion(reuse, Object.keys(files), (f) => store.read(reuse.id, f)) : null;
    if (past) Object.assign(files, past.files);
    const used = paint?.materialsUsed();
    const meta: BuildMeta = {
      version: 1,
      id: reuse?.id ?? newId(),
      name: answer.name, description: answer.description, tags: answer.tags, collection: answer.collection,
      kind,
      character: character.id,
      point: kind === 'garment' ? '' : activePoint,
      sourceName: garmentSource ? sourceFile?.name ?? '' : '',
      created: reuse?.created ?? now,
      updated: now,
      fitted: !!paint,
      faces: paint?.count,
      colours: used ? palette.filter((_, i) => used.has(i)).map((m) => ({ name: m.name, color: m.color })) : undefined,
      files: Object.keys(files).filter((f) => !f.startsWith('history/')),
      history: past ? past.history : undefined,
      // a variant (Save as new) remembers the build it came from; a save over one keeps the link it had
      origin: reuse ? reuse.origin : currentBuild ? { id: currentBuild.id, name: currentBuild.name } : undefined,
    };
    await store.save(meta, files);
    // files an older save had that this one does not (a part fitted then, or another source file) go; the history has its own copies
    if (reuse) for (const f of reuse.files) if (!meta.files.includes(f)) await store.removePath(meta.id, f);
    for (const d of past?.dropped ?? []) await store.removePath(meta.id, d);
    currentBuild = meta;
    updateLibraryButtons();
    status(`Saved ${meta.name} to the library${paint ? ' with its fitted part and paint' : ''}.${past ? ` The previous save is kept in its history (${past.history.length} version${past.history.length === 1 ? '' : 's'}).` : ''}`);
  } catch (err) {
    status(`Could not save to the library: ${(err as Error).message}`);
  }
}

let opening = false;
/**
 * Opens a saved build in the editor: its file, its settings, the fit and the
 * paint; or, given `version`, one of its earlier saves (from the same source
 * model, refitted with that save's settings). Saving it then makes that the
 * build's present state, with the one before it kept in the history.
 */
async function openBuild(meta: BuildMeta, version?: BuildVersion, refit = false) {
  if (opening || fitting) return;
  opening = true;
  const store = libraryStore();
  // a version's own copies, else the build's present files
  const has = (f: string) => (version ? version.files.includes(f) : meta.files.includes(f));
  const readFile = (f: string) => store.read(meta.id, version && version.files.includes(f) ? historyPath(version.at, f) : f);
  try {
    status(`Opening ${meta.name}${version ? ` as saved ${new Date(version.at).toLocaleString()}` : ''}…`);
    const stateBytes = has('state.json') ? await readFile('state.json') : null;
    if (!stateBytes) throw new Error('its settings file is missing');
    const st = bytesJson<SavedState>(stateBytes);
    const srcName = (version?.files.find((f) => f.startsWith('source-'))) ?? meta.files.find((f) => f.startsWith('source-'));
    const src = srcName ? await readFile(srcName) : null;
    if (srcName && !src) throw new Error('its model file is missing');
    const part = st.fitted && has('part.bin') ? await readFile('part.bin') : null;
    clearModel();
    // the character it was made for comes back first, so the positions and the fit are its own
    if (characterOf(st.character).id !== character.id) await loadCharacter(characterOf(st.character).id);
    setTab(st.garment ? 'clothing' : 'accessory');
    const before = () => applySaved(st);
    if (src) {
      const file = new File([src as BlobPart], (!version || meta.files.includes(srcName!) ? meta.sourceName : '') || srcName!.slice(7));
      if (meta.kind === 'picture') await loadFlat(file, { settings: st.flatImageSettings ?? {}, before });
      else await loadFile(file, !!st.garment, before);
      if (!rawModel && !flatDesign) throw new Error('its model could not be loaded again');
    } else {
      applySaved(st);
    }
    setPalette(st.palette);
    let note = '';
    if (st.garment) await makeGarment(st.garment);
    else if (st.fitted || activePoint === PREFITTED) await runFit(); // a prefitted part is always shown whole
    if (part && paint) note = restorePaint(part);
    else if (st.fitted && !paint) note = ' The fit did not come out this time; see the status above and fit again.';
    controls.target.fromArray(st.camera.target);
    camera.position.fromArray(st.camera.position);
    controls.update();
    idMap = null;
    setTab(refit ? (st.garment ? 'clothing' : 'accessory') : st.tab === 'paint' && paint ? 'paint' : st.garment ? 'clothing' : st.tab === 'hole' ? 'hole' : 'accessory');
    currentBuild = meta;
    updateLibraryButtons();
    if (refit && !st.garment) {
      // back to the original model, placed with the saved settings and ready to change: the fitted part goes, its paint
      // is held to go onto the next fit (whether the placement, the magnet, or the prepare settings change)
      clearFitted();
      updatePreview();
      status(`${meta.name} is ready to refit from ${meta.sourceName || 'its original'} with its saved settings.${note} Change the side, size, fill or plug, the position, sink, spin or magnet, then Fit; the paint follows. Save to library keeps the earlier fit in its history.`);
      return;
    }
    if (refit) { status(`${meta.name}: change the garment's settings here and make it again.${note} Save to library keeps the earlier one in its history.`); return; }
    status(version
      ? `Opened ${meta.name} as it was saved ${new Date(version.at).toLocaleString()}.${note} Save to library makes this its present version; the present one stays in the history.`
      : `Opened ${meta.name}.${note} Save to library keeps your changes.`);
  } catch (err) {
    status(`Could not open ${meta.name}: ${(err as Error).message}`);
  } finally {
    opening = false;
  }
}

/** The editor's Save button says what it will do. */
function updateLibraryButtons() {
  const b = $<HTMLButtonElement>('save-library');
  const kind = buildKind();
  b.disabled = !kind;
  b.title = kind ? '' : 'Load a model or a picture, or make a garment, first';
  $('library-current').textContent = currentBuild ? `Open from the library: ${currentBuild.name}.` : kind ? 'Not saved yet.' : 'Saved builds can be opened again from the Library tab.';
}

const library = new LibraryView({
  open: openBuild,
  status,
  saveFile: saveExport,
  currentId: () => currentBuild?.id ?? null,
}, { side: $('tab-library'), grid: $('library-grid'), detail: $('library-detail') });
$('save-library').onclick = () => { void saveToLibrary(); };
$('settings').onclick = () => openSettings({ status, libraryChanged: () => { currentBuild = null; updateLibraryButtons(); void library.refresh(); } });
$('open-library').onclick = () => setTab('library');
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (tab !== 'library') void saveToLibrary(); }
});
updateLibraryButtons();
if (isDesktop()) document.documentElement.classList.add('desktop');


// ---------- the crop's controls and its sheet in the view ----------
/** The crop as set, for a loaded accessory (not a garment) with Crop ticked. */
function cropOptions(): Crop | undefined {
  if (!$<HTMLInputElement>('crop-on').checked || modelUse === 'garment') return undefined;
  return {
    axis: $<HTMLSelectElement>('crop-axis').value as Crop['axis'],
    at: Number($<HTMLInputElement>('crop-at').value) || 0,
    tilt: [Number($<HTMLInputElement>('crop-tilt-a').value) || 0, Number($<HTMLInputElement>('crop-tilt-b').value) || 0],
    keep: $<HTMLSelectElement>('crop-keep').value as Crop['keep'],
  };
}
/** The cut's slider reaches across the model along its axis. */
function updateCropRange(length: number) {
  const max = String(Math.max(1, Math.ceil(length * 2) / 2));
  for (const id of ['crop-at', 'crop-at-num']) $<HTMLInputElement>(id).max = max;
  syncSlider('crop-at');
}
/** The Keep choices name the sides of the axis the cut runs across. */
function cropKeepWords() {
  const axis = $<HTMLSelectElement>('crop-axis').value;
  const [hi, lo] = axis === 'z' ? ['the part above the cut', 'the part below the cut'] : axis === 'x' ? ['the right side (+X)', 'the left side (−X)'] : ['the back (+Y)', 'the front (−Y)'];
  const keep = $<HTMLSelectElement>('crop-keep');
  keep.options[0].textContent = hi;
  keep.options[1].textContent = lo;
}
const cropOpen = () => $<HTMLInputElement>('crop-on').checked && ($('crop-details') as HTMLDetailsElement).open;
/** The unsigned normal (toward the high side of the axis) of a crop's plane. */
function cropNormal(c: Crop): THREE.Vector3 {
  const i = 'xyz'.indexOf(c.axis), j = (i + 1) % 3, k = (i + 2) % 3;
  const a = THREE.MathUtils.degToRad(c.tilt[0]), b = THREE.MathUtils.degToRad(c.tilt[1]);
  const n = [0, 0, 0];
  n[i] = Math.cos(a) * Math.cos(b); n[j] = Math.sin(a) * Math.cos(b); n[k] = Math.sin(b);
  return new THREE.Vector3(...n);
}
/** Puts the sheet where the crop's fields say, from where the model was last cut. */
function placeSheet() {
  if (!lastCrop) return;
  const c = cropOptions() ?? lastCrop.crop;
  const p = new THREE.Vector3(...lastCrop.plane.point);
  if (c.axis === lastCrop.crop.axis) p.setComponent('xyz'.indexOf(c.axis), p.getComponent('xyz'.indexOf(c.axis)) + c.at - lastCrop.crop.at);
  const n = cropNormal(c).multiplyScalar(c.keep === 'high' ? 1 : -1);
  cropSheet.position.copy(p);
  cropSheet.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  const size = lastCrop.plane.size * 1.1;
  for (const ch of cropSheet.children) ch.scale.set(size, size, 1);
}
/** Shows the sheet, the part cut away and the arrow while the crop is ticked and open, on the model as placed. */
function showCrop() {
  const on = !!lastCrop && !!rawModel && !!accessoryObject && accessoryObject.visible && tab === 'accessory' && cropOpen();
  if (!on) {
    cropSheet.removeFromParent();
    cropAway?.removeFromParent();
    cropGizmo.detach();
    return;
  }
  const obj = accessoryObject!;
  if (cropSheet.parent !== obj) obj.add(cropSheet);
  // the whole loaded model, where prepare put it, clipped to the part on the far side of the cut
  if (!cropAway || cropAwayOf !== rawModel) {
    cropAway?.removeFromParent();
    cropAway?.geometry.dispose();
    cropAway = new THREE.Mesh(toGeometry(fromManifold(rawModel!)), cropAwayMaterial);
    cropAway.matrixAutoUpdate = false;
    cropAwayOf = rawModel;
  }
  cropAway.matrix.fromArray(lastCrop!.transform);
  if (cropAway.parent !== obj) obj.add(cropAway);
  if (!cropGizmo.dragging) placeSheet();
  if (cropGizmo.object !== cropSheet) cropGizmo.attach(cropSheet);
}
/** The clip follows the sheet every frame (the model moves with the placement). */
function updateCropClip() {
  if (!cropSheet.parent) return;
  cropSheet.updateWorldMatrix(true, false);
  const n = new THREE.Vector3(0, 0, 1).transformDirection(cropSheet.matrixWorld);
  const p = new THREE.Vector3().setFromMatrixPosition(cropSheet.matrixWorld);
  cropClip.setFromNormalAndCoplanarPoint(n.negate(), p);
}
{
  const before = eachFrame;
  eachFrame = () => { before?.(); updateCropClip(); };
}
cropGizmo.addEventListener('dragging-changed', (e) => {
  const dragging = (e as unknown as { value: boolean }).value;
  controls.enabled = !dragging;
  if (!dragging) { puckAt = undefined; void applyPrepare(); } // let go: cut there
});
cropGizmo.addEventListener('objectChange', () => {
  if (!lastCrop) return;
  const c = cropOptions();
  if (!c || c.axis !== lastCrop.crop.axis) return;
  // how far the sheet went along the axis, from where the model was last cut
  const n = cropNormal(c);
  const i = 'xyz'.indexOf(c.axis);
  const along = n.dot(cropSheet.position.clone().sub(new THREE.Vector3(...lastCrop.plane.point))) / (n.getComponent(i) || 1);
  const max = Number($<HTMLInputElement>('crop-at').max);
  $<HTMLInputElement>('crop-at').value = String(Math.max(0, Math.min(max, Math.round((lastCrop.crop.at + along) * 2) / 2)));
  syncSlider('crop-at');
});
/** Crop ticked or turned to another axis: the cut starts a fifth of the way up the model, once its length is known. */
async function startCrop() {
  puckAt = undefined;
  cropKeepWords();
  $<HTMLInputElement>('crop-at').value = '0';
  if ($<HTMLInputElement>('crop-on').checked) ($('crop-details') as HTMLDetailsElement).open = true;
  await applyPrepare();
  if (lastCrop && $<HTMLInputElement>('crop-on').checked) {
    $<HTMLInputElement>('crop-at').value = String(Math.round(lastCrop.plane.length * 0.2 * 2) / 2);
    syncSlider('crop-at');
    await applyPrepare();
  }
  showCrop();
}
$<HTMLInputElement>('crop-on').onchange = () => { void startCrop(); };
$<HTMLSelectElement>('crop-axis').onchange = () => { void startCrop(); };
$<HTMLSelectElement>('crop-keep').onchange = () => { puckAt = undefined; void applyPrepare(); };
for (const id of ['crop-at', 'crop-tilt-a', 'crop-tilt-b']) {
  $<HTMLInputElement>(id).addEventListener('input', () => placeSheet());
  for (const el of [$<HTMLInputElement>(id), $<HTMLInputElement>(`${id}-num`)]) el.addEventListener('change', () => { puckAt = undefined; void applyPrepare(); });
}
$('crop-details').addEventListener('toggle', () => showCrop());

// small hook for the headless smoke test: where a world point lands on screen
(window as unknown as { __goose: unknown }).__goose = {
  get profile() { return profile; },
  get gooseVisible() { return gooseObject.visible; },
  get ringsShown() { return !!gizmo.object; },
  get band() { return neckBand ? { width: neckBand.neckWidth, opening: neckBand.openingWidth, tabs: neckBand.tabs.length, volume: neckBand.band.volume(), shown: !!bandObject && bandObject.visible } : null; },
  get mount() { return flatResult ? flatResult.mountAt : preparedPuckAt; },
  /** the paint's area per palette colour, mm², from its baked faces (for checking paint survives a refit) */
  get paintAreas() {
    if (!paint) return null;
    const b = paint.baked(), P = b.mesh.positions, T = b.mesh.triangles, out: Record<number, number> = {};
    for (let i = 0; i < T.length / 3; i++) {
      const p = [0, 1, 2].map((k) => T[i * 3 + k] * 3);
      const u = [0, 1, 2].map((d) => P[p[1] + d] - P[p[0] + d]), v = [0, 1, 2].map((d) => P[p[2] + d] - P[p[0] + d]);
      const a = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
      out[b.faceMaterial[i]] = (out[b.faceMaterial[i]] ?? 0) + a;
    }
    return out;
  },
  /** the paint's area per palette colour, mm², over the faces that look along (x, y, z) (for checking which side of a wall took paint) */
  paintAreasFacing(x: number, y: number, z: number) {
    if (!paint) return null;
    const b = paint.baked(), P = b.mesh.positions, T = b.mesh.triangles, out: Record<number, number> = {};
    for (let i = 0; i < T.length / 3; i++) {
      const p = [0, 1, 2].map((k) => T[i * 3 + k] * 3);
      const u = [0, 1, 2].map((d) => P[p[1] + d] - P[p[0] + d]), v = [0, 1, 2].map((d) => P[p[2] + d] - P[p[0] + d]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], a = Math.hypot(n[0], n[1], n[2]) / 2;
      if (!a || (n[0] * x + n[1] * y + n[2] * z) / (2 * a) < 0.5) continue;
      out[b.faceMaterial[i]] = (out[b.faceMaterial[i]] ?? 0) + a;
    }
    return out;
  },
  /** a world point as the view shows it, in page pixels */
  worldOnScreen(x: number, y: number, z: number) {
    const v = new THREE.Vector3(x, y, z).project(camera), rect = renderer.domElement.getBoundingClientRect();
    return [rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height];
  },
  get brushRadius() { return brushRadius(); },
  get activeColour() { return activeMaterial; },
  /** the model's width along x over a band of heights, in its own frame (for checking which way up a picture is) */
  accessoryWidth(zLo: number, zHi: number) {
    if (!accessoryMesh) return 0;
    const p = accessoryMesh.positions;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < p.length; i += 3) if (p[i + 2] >= zLo && p[i + 2] <= zHi) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); }
    return hi - lo;
  },
  get accessoryBox() {
    if (!accessoryMesh) return null;
    const p = accessoryMesh.positions, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) { min[i % 3] = Math.min(min[i % 3], p[i]); max[i % 3] = Math.max(max[i % 3], p[i]); }
    return { min, max };
  },
  get moveMode() { return moveMode; },
  /** whether the sheet that shows a split garment's cut is in the view */
  get cutShown() { return cutGuide.visible; },
  /** the cut of the garment shown: whether it is in two halves, its magnets, how much wall a magnet has room in, and what the flat view shows */
  get cut() {
    const k = garmentCut;
    return { split: !!garmentSplit, sites: k?.sites ?? null, byHand: readSites(), wall: k?.section?.outline.length ?? 0, room: k?.section?.room.length ?? 0, note: cutNote, seam: seamGroup.visible, flat: cutView.visible, flatSites: cutView.sites };
  },
  /** where a point of the flat view's cut is on the screen */
  cutOnScreen(u: number, v: number) { return cutView.screenOf(u, v); },
  /** the place of a knob of the cut on the screen */
  knobOnScreen(k: string) { const b = knobs.find((x) => x.dataset.k === k); if (!b || b.classList.contains('off') || knobBox.classList.contains('hidden')) return null; const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; },
  /** the two rings: shown or not, their heights, whether the top is dimmed (set by the size), and their knobs on the screen */
  get rings() {
    const knob = (r: string) => { const b = ringKnobs.find((x) => x.dataset.r === r); if (!b || b.classList.contains('off') || ringKnobBox.classList.contains('hidden')) return null; const q = b.getBoundingClientRect(); return [q.left + q.width / 2, q.top + q.height / 2]; };
    const box = (r: Ring) => { const b = new THREE.Box3().setFromPoints(r.userData.pts); return [b.max.x - b.min.x, b.max.y - b.min.y]; };
    return { visible: guides.visible, lo: hemRing.position.z, hi: neckRing.visible ? neckRing.position.z : null, hiDim: !!neckRing.userData.dim, loKnob: knob('lo'), hiKnob: knob('hi'), loSize: box(hemRing), hiSize: box(neckRing) };
  },
  /** the contact map: shown or not, on what, how long it took, what it says, and how many vertices of the garment and the body it colours as touching */
  get contact() {
    if (!contact) return { shown: contactShown, busy: contactBusy, view: contactView };
    const count = (d: Float32Array, within = contact!.levels.touch) => { let n = 0; for (const v of d) if (v <= within) n++; return n; };
    return { shown: contactShown, busy: contactBusy, view: contactView, ms: contact.ms, summary: contact.summary, touching: contact.touching, garmentTouching: count(contact.garment), bodyTouching: count(contact.body), garmentClose: count(contact.garment, contact.levels.close), bodyClose: count(contact.body, contact.levels.close), garmentMap: !!contactGarment?.parent, bodyMap: !!contactBody?.parent, levels: contact.levels };
  },
  /** how often the loaded model's standing place has been measured (it must not be while the cut is only moved) */
  get frameCount() { return frameCount; },
  /** the fitted (or prefitted, placed) part's box in the world, and the character's */
  get fittedBox() { if (!paint) return null; const b = new THREE.Box3().setFromObject(fittedObject!); return { min: b.min.toArray(), max: b.max.toArray() }; },
  get characterBox() { return characterBox?.box ?? null; },
  get slots() { const b = slotsBuilt ?? figureBuilt; return b ? { channels: Object.keys(b.channels), objects: slotsObjects?.map((o) => o.name) ?? [], shown: slotsGroup.visible && slotsGroup.children.length, notes: b.notes } : null; },
  get character() { return characterReady; },
  lookAt(target: V3, position: V3) { controls.target.set(...target); camera.position.set(...position); controls.update(); },
  get camera() { return { position: camera.position.toArray(), target: controls.target.toArray() }; },
  modelOnScreen(dx: number, dy: number, dz: number) {
    // a point given in the model's own frame, as the view shows it
    if (!accessoryObject) return [0, 0];
    accessoryRoot.updateMatrixWorld(true);
    const w = accessoryObject.localToWorld(new THREE.Vector3(dx, dy, dz));
    const v = w.project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return [rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height];
  },
  /** a point given in the model's own frame, in the world as the view shows it */
  modelToWorld(dx: number, dy: number, dz: number) {
    if (!accessoryObject) return [0, 0, 0];
    accessoryRoot.updateMatrixWorld(true);
    return accessoryObject.localToWorld(new THREE.Vector3(dx, dy, dz)).toArray();
  },
  /** the middle of the top of the plug in the world, as the view shows it (null without one) */
  get plugTop() {
    if (!plugObject || !accessoryMount) return null;
    plugObject.updateMatrixWorld(true);
    return new THREE.Vector3(0, 0, accessoryMount.boundingBox().max[2]).applyMatrix4(plugObject.matrixWorld).toArray();
  },
  get crop() { return lastCrop ? { ...lastCrop.plane, at: lastCrop.crop.at, shown: !!cropSheet.parent, arrow: cropGizmo.object === cropSheet } : null; },
  /** the handle of the crop's arrow, or of the move or turn gizmo, under the pointer */
  get handles() { return { crop: cropGizmo.axis, gizmo: gizmo.axis, mode: gizmo.object ? gizmo.mode : null }; },
  /** the crop sheet's middle and a point along its arrow, in the world */
  get cropArrow() {
    if (!cropSheet.parent) return null;
    cropSheet.updateWorldMatrix(true, false);
    const p = new THREE.Vector3().setFromMatrixPosition(cropSheet.matrixWorld);
    const n = new THREE.Vector3(0, 0, 1).transformDirection(cropSheet.matrixWorld);
    return { at: p.toArray(), normal: n.toArray() };
  },
  /** the middle the free model moves and turns about, in the world */
  get freeCentre() { freeFrame.updateMatrixWorld(true); return new THREE.Vector3().setFromMatrixPosition(freeFrame.matrixWorld).toArray(); },
  showRings(on: boolean) { showGizmo(on); },
  setPaintTool(t: string) { setPaintTool(t as PaintTool); },
  faceAt(x: number, y: number) { return faceAt(x, y); },
  toScreen(p: V3) {
    const v = new THREE.Vector3(...p).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return [rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height];
  },
};

init().catch((e) => status(`Failed to load: ${e.message}`));
