// Cinema hall seat view: pick any seat and see the screen from it.
// The hall data uses the same shape as the booking site's 3D seat map
// (rows → { letter, seats: [{ id, col, status }] }, width = columns incl. aisles),
// so this viewer could later be mounted in place of theirs.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// rendered seat views (made by blender/web_views.py); optional, the 3D works without them
const REAL = await import('./views/manifest.js').catch(() => ({ VIEWS: {}, CAMERA: null, SCREEN_IMAGE: null }));

// ---------- hall data (approximated from public photos and the site's seat map) ----------
const SEAT_X = 0.62;          // seat pitch across a row (m)
const EYE = 1.2;              // seated eye height above the tier (m)
const PRICE = 200;            // sample price, EGP
const BLOCKS = [[1, 5], [7, 14], [16, 20]];   // columns per block; 6 and 15 are aisles
const WIDTH = 20;

// rows A-C sit this far further from the screen than first modelled: in the real hall
// there is room in front of row A, and from 4.5 m the 12 m screen is too close to take in
const FRONT_SHIFT = 0.8;
// every row sits this much further back, and the screen 1 m lower, to follow common
// cinema design rules: front row about 0.6 x the screen width away, and no more than
// about 35 degrees up to the top of the screen from there (it was 49)
const ROW_SHIFT = 2.0;
const AISLE_A = 4.8 + ROW_SHIFT + FRONT_SHIFT + 2 * 1.12 + 0.56, AISLE_B = 9.9 + ROW_SHIFT - 1.15 / 2;   // cross aisle: behind row C to row D

function makeHall() {
  const rnd = mulberry32(19122026);
  const rows = [];
  'ABCDEFGHI'.split('').forEach((letter, i) => {
    const front = i < 3;
    const z = front ? 4.8 + ROW_SHIFT + FRONT_SHIFT + i * 1.12 : 9.9 + ROW_SHIFT + (i - 3) * 1.15;
    const y = front ? i * 0.12 : 0.75 + (i - 3) * 0.42;
    const seats = [];
    let n = 0;
    for (const [a, b] of BLOCKS) for (let col = a; col <= b; col++) {
      n += 1;
      const centre = 1 - Math.abs(col - (WIDTH + 1) / 2) / ((WIDTH + 1) / 2);
      const back = i / 8;
      const sold = rnd() < 0.18 + 0.45 * centre * back;
      seats.push({ id: `${letter}${n}`, number: n, col, status: sold ? 'taken' : 'free' });
    }
    rows.push({ letter, z, y, front, seats });
  });
  return { key: 'standard-demo', width: WIDTH, rows };
}

const HALL = makeHall();
const HALF_W = 7.6;
const CEIL = 8.6;
const LAST = HALL.rows[HALL.rows.length - 1];
const BACK = LAST.z + 1.55;
const SCREEN = { w: 12.2, h: 5.1, y: 3.75, z: 0.35 };
const AISLE_X = [6, 15].map(colX);

function colX(col) { return (col - (HALL.width + 1) / 2) * SEAT_X; }

// ---------- renderer, scene, camera ----------
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
const mobile = matchMedia('(max-width: 720px)').matches;
// quality tiers: start high, step down automatically if frames are slow (see adapt())
const TIERS = [
  { name: 'high', dpr: mobile ? 1.5 : 1.5, bloom: true, lamps: true, msaa: 4 },
  { name: 'medium', dpr: 1, bloom: true, lamps: false, msaa: 0 },
  { name: 'low', dpr: 0.75, bloom: false, lamps: false, msaa: 0, noAreaLight: true },
];
let tier = 0;
renderer.setPixelRatio(Math.min(devicePixelRatio, TIERS[0].dpr));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#050506');
scene.fog = new THREE.FogExp2('#0b0b10', 0.011);

const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 6;
controls.maxDistance = 42;
controls.maxPolarAngle = Math.PI * 0.47;
controls.enablePan = false;

RectAreaLightUniformsLib.init();

// ---------- textures ----------
function loadScreen(file) {
  const t = new THREE.TextureLoader().load('views/' + file, () => { dirty = true; });
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
// the film clip: one <video> element feeds the 3D screen and is laid over the
// screen in the rendered seat views
const film = (() => {
  if (!REAL.FILM) return null;
  const v = document.getElementById('film');
  v.src = 'views/' + REAL.FILM;
  v.muted = true; v.loop = true; v.playsInline = true;
  const play = () => v.play().catch(() => {});
  play(); addEventListener('pointerdown', play, { once: true });
  const tex = new THREE.VideoTexture(v);
  tex.colorSpace = THREE.SRGBColorSpace;
  // redraw the 3D only when a new video frame arrives
  if (v.requestVideoFrameCallback) { const tick = () => { dirty = true; v.requestVideoFrameCallback(tick); }; v.requestVideoFrameCallback(tick); }
  else setInterval(() => { if (!v.paused) dirty = true; }, 40);
  return { video: v, tex };
})();
function screenTexture() {
  const c = document.createElement('canvas');
  c.width = 2048; c.height = 856;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, c.height);
  sky.addColorStop(0, '#16213f');
  sky.addColorStop(0.42, '#5b3a63');
  sky.addColorStop(0.62, '#e0805a');
  sky.addColorStop(0.72, '#f7c27e');
  g.fillStyle = sky; g.fillRect(0, 0, c.width, c.height);
  const sun = g.createRadialGradient(1290, 600, 10, 1290, 600, 420);
  sun.addColorStop(0, 'rgba(255,240,200,1)');
  sun.addColorStop(0.12, 'rgba(255,214,150,0.9)');
  sun.addColorStop(1, 'rgba(255,170,110,0)');
  g.fillStyle = sun; g.fillRect(0, 0, c.width, c.height);
  const rnd = mulberry32(7);
  const dune = (base, amp, col1, col2, seed) => {
    const r = mulberry32(seed);
    const ph = [r() * 6, r() * 6, r() * 6];
    g.beginPath(); g.moveTo(0, c.height);
    for (let x = 0; x <= c.width; x += 8) {
      const y = base + amp * (Math.sin(x / 310 + ph[0]) * 0.6 + Math.sin(x / 140 + ph[1]) * 0.28 + Math.sin(x / 61 + ph[2]) * 0.12);
      g.lineTo(x, y);
    }
    g.lineTo(c.width, c.height); g.closePath();
    const gr = g.createLinearGradient(0, base - amp, 0, c.height);
    gr.addColorStop(0, col1); gr.addColorStop(1, col2);
    g.fillStyle = gr; g.fill();
  };
  dune(640, 40, '#9a5a4a', '#5a3036', 3);
  dune(700, 55, '#7a3f35', '#3a1c22', 5);
  dune(780, 70, '#4c2424', '#1d0d12', 11);
  for (let i = 0; i < 160; i++) { // a few stars high in the sky
    g.fillStyle = `rgba(255,255,255,${0.2 + rnd() * 0.5})`;
    g.fillRect(rnd() * c.width, rnd() * 260, 2, 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function carpetTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#1a1a1e'; g.fillRect(0, 0, 256, 256);
  const r = mulberry32(3);
  for (let i = 0; i < 9000; i++) {
    const v = 20 + r() * 26;
    g.fillStyle = `rgb(${v},${v},${v + 4})`;
    g.fillRect(r() * 256, r() * 256, 1.5, 1.5);
  }
  g.strokeStyle = 'rgba(120,100,70,0.12)'; g.lineWidth = 2;
  for (let k = -256; k < 512; k += 64) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + 256, 256); g.stroke(); g.beginPath(); g.moveTo(k + 256, 0); g.lineTo(k, 256); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 1);
  return t;
}

// ---------- materials ----------
const M = {
  carpet: new THREE.MeshStandardMaterial({ map: carpetTexture(), roughness: 0.95 }),
  wall: new THREE.MeshStandardMaterial({ color: '#2b3038', roughness: 0.85, metalness: 0.0, emissive: '#0b0d10' }),     // slate fabric panels (faint glow so they read on low quality)
  groove: new THREE.MeshBasicMaterial({ color: '#050506' }),
  lamp: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.8, 0.46).multiplyScalar(3), toneMapped: false }),   // soft yellow
  bezel: new THREE.MeshStandardMaterial({ color: '#16161a', roughness: 0.32, metalness: 0.6 }),
  black: new THREE.MeshStandardMaterial({ color: '#08080a', roughness: 0.9 }),
  ceiling: new THREE.MeshStandardMaterial({ color: '#09090c', roughness: 0.95 }),
  leather: (() => {
    const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.42, metalness: 0.0 });
    // a soft glow in the seat's own colour, so free / sold / selected read in the dark hall
    m.onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += vColor.rgb * 0.22;');
    };
    return m;
  })(),
  frame: new THREE.MeshStandardMaterial({ color: '#0c0c0e', roughness: 0.45, metalness: 0.5 }),    // black metal legs
  wood: new THREE.MeshStandardMaterial({ color: '#5c3d25', roughness: 0.4, metalness: 0.0 }),       // brown wood armrests
  gold: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.6, 0.22).multiplyScalar(3.2), toneMapped: false }),
  step: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 0.95, 1.0).multiplyScalar(2.2), toneMapped: false }),
  exit: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 1.0, 0.45).multiplyScalar(1.8), toneMapped: false }),
  screen: new THREE.MeshBasicMaterial({ map: film ? film.tex : REAL.SCREEN_IMAGE ? loadScreen(REAL.SCREEN_IMAGE) : screenTexture(), toneMapped: false, color: new THREE.Color().setScalar(mobile ? 0.82 : 1.05) }),   // phones: dimmer, or the bloom washes the film out white
};

const SEAT_COLOR = {
  free: new THREE.Color('#62626c'),       // black leather, lit lighter than sold so it reads on phones
  taken: new THREE.Color('#0d0d0f'),
  picked: new THREE.Color('#c99637'),
  hover: new THREE.Color('#8a8a96'),
  current: new THREE.Color('#e6b85a'),
  glow: new THREE.Color(1.0, 0.6, 0.16).multiplyScalar(2.2),   // the seat you're looking from glows gold (bloom picks it up)
};

// ---------- room ----------
const hide = { ceiling: [], back: [] };   // hidden while looking from outside the room

function box(w, h, d, mat, x, y, z, parent = scene) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

// floor in front of the rows, tiers, cross aisle
box(HALF_W * 2, 0.2, 4.25 + ROW_SHIFT + FRONT_SHIFT, M.carpet, 0, -0.1, (4.25 + ROW_SHIFT + FRONT_SHIFT) / 2);
HALL.rows.forEach((r) => {
  const d = r.front ? 1.12 : 1.15;
  const h = r.y + 0.2;
  box(HALF_W * 2, h, d, M.carpet, 0, r.y - h / 2, r.z + 0.02);
});
box(HALF_W * 2, 0.5, AISLE_B - AISLE_A, M.carpet, 0, 0.05, (AISLE_A + AISLE_B) / 2);              // cross aisle, y 0.3
box(HALF_W * 2, LAST.y + 0.2, BACK - (LAST.z + 0.6), M.carpet, 0, (LAST.y - 0.2) / 2, (LAST.z + 0.6 + BACK) / 2);

// side walls: tall slate panels with dark grooves, a small lamp in each panel
// throwing a cone of light up the wall and one down (as in the reference)
const wallH = CEIL + 0.3;
const PANEL = 2.1;
function floorY(z) {
  let y = 0;
  HALL.rows.forEach((r) => { if (z >= r.z - (r.front ? 1.12 : 1.15) / 2) y = r.y; });
  return y;
}
const coneTex = (() => {
  // soft V of light: bright at the lamp, widening and fading away from it
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const g = c.getContext('2d'); const img = g.createImageData(128, 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 128; x++) {
    const t = Math.abs(y - 128) / 128, half = 0.05 + t * 0.42, dx = Math.abs(x - 64) / 64;
    const a = Math.max(0, 1 - dx / half) ** 1.6 * (1 - t) ** 1.3 * Math.min(1, t * 9);
    const i = (y * 128 + x) * 4; img.data[i] = 255; img.data[i + 1] = 200; img.data[i + 2] = 112; img.data[i + 3] = a * 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const coneMat = new THREE.MeshBasicMaterial({ map: coneTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, color: new THREE.Color(1.15, 1.15, 1.15) });
const SCONCES = [];
function sconce(x, y, z, nx) {
  // nx: which way the wall faces (+1 / -1 along x, 0 = front wall facing +z)
  const lamp = box(nx ? 0.07 : 0.07, 0.3, nx ? 0.07 : 0.07, M.lamp, x, y, z);
  const cone = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 5.2), coneMat);
  cone.position.set(x + nx * 0.02, y, z + (nx ? 0 : 0.03));
  if (nx) cone.rotation.y = nx > 0 ? Math.PI / 2 : -Math.PI / 2;
  scene.add(cone);
  SCONCES.push(new THREE.Vector3(x + nx * 0.6, y, z + (nx ? 0 : 0.6)));
  return lamp;
}
// the entrance: double doors in the left wall at the cross aisle (floor 0.3)
const DOOR = { z: 0, w: 1.3, h: 2.3, y: 0.3 };
for (const s of [-1, 1]) {
  const n = Math.floor((BACK - 0.6) / PANEL), z0 = (BACK - n * PANEL) / 2;
  const doorK = s < 0 ? Math.round((8.4 + ROW_SHIFT - z0) / PANEL - 0.5) : -1;      // the panel nearest the cross aisle
  if (doorK >= 0) {
    DOOR.z = z0 + (doorK + 0.5) * PANEL;
    const a = DOOR.z - DOOR.w / 2, b = DOOR.z + DOOR.w / 2, top = DOOR.y + DOOR.h;
    box(0.1, wallH, a, M.wall, s * (HALF_W + 0.05), wallH / 2 - 0.3, a / 2);
    box(0.1, wallH, BACK - b, M.wall, s * (HALF_W + 0.05), wallH / 2 - 0.3, (b + BACK) / 2);
    box(0.1, wallH - 0.3 - top, DOOR.w, M.wall, s * (HALF_W + 0.05), (top + wallH - 0.3) / 2, DOOR.z);
  } else box(0.1, wallH, BACK, M.wall, s * (HALF_W + 0.05), wallH / 2 - 0.3, BACK / 2);
  for (let k = 0; k <= n; k++) box(0.04, wallH, 0.05, M.groove, s * (HALF_W - 0.005), wallH / 2 - 0.3, z0 + k * PANEL);
  for (let k = 0; k < n; k++) { if (k === doorK) continue; const z = z0 + (k + 0.5) * PANEL; sconce(s * (HALF_W - 0.06), floorY(z) + 2.6, z, -s); }
  // tall pillars either side of the screen (no lamps on them: nothing lit around the picture)
  const px = s * (SCREEN.w / 2 + 0.8);
  box(0.9, wallH, 0.25, M.wall, px, wallH / 2 - 0.3, 0.12);
}
// screen wall, masking, screen
box(HALF_W * 2, wallH, 0.2, M.black, 0, wallH / 2 - 0.3, -0.1);
const screen = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), M.screen);
screen.position.set(0, SCREEN.y, SCREEN.z);
scene.add(screen);
// a thin plain black frame around the screen, as in the real hall (same as the renders)
{
  const FR = 0.06, D = 0.04, zf = SCREEN.z + D / 2, W = SCREEN.w / 2, H = SCREEN.h / 2;
  box(2 * (W + FR), FR, D, M.black, 0, SCREEN.y + H + FR / 2, zf);
  box(2 * (W + FR), FR, D, M.black, 0, SCREEN.y - H - FR / 2, zf);
  box(FR, 2 * H, D, M.black, -W - FR / 2, SCREEN.y, zf);
  box(FR, 2 * H, D, M.black, W + FR / 2, SCREEN.y, zf);
}

// back wall with the projection window
const back = box(HALF_W * 2, wallH, 0.2, M.black, 0, wallH / 2 - 0.3, BACK + 0.1);
hide.back.push(back);
const port = box(1.0, 0.5, 0.05, new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.6, 1.8), toneMapped: false }), 0, 7.3, BACK - 0.02);
hide.back.push(port);

// door leaves (padded leather, steel push bar), hinged at the frame, and a
// short lobby corridor outside for the walk-in intro
const doorLeaves = [];
const lobby = [];
let lobbyLight = null;
function hideLobby() { lobby.forEach((o) => { o.visible = false; }); if (lobbyLight) lobbyLight.intensity = 0; }
{
  const x = -HALF_W, { z, w, h, y } = DOOR;
  const trim = new THREE.MeshStandardMaterial({ color: '#16171a', roughness: 0.5, metalness: 0.4 });
  const pad = new THREE.MeshStandardMaterial({ color: '#3a1a24', roughness: 0.45 });
  const steel = new THREE.MeshStandardMaterial({ color: '#b9bcc2', roughness: 0.25, metalness: 1 });
  box(0.16, 0.08, w + 0.16, trim, x, y + h + 0.04, z);                          // frame
  for (const e of [-1, 1]) box(0.16, h, 0.08, trim, x, y + h / 2, z + e * (w / 2 + 0.04));
  for (const e of [-1, 1]) {                                                       // e: which side the hinge is on
    const pivot = new THREE.Group(); pivot.position.set(x, y, z + e * w / 2); scene.add(pivot);
    const leaf = box(0.05, h - 0.02, w / 2 - 0.01, pad, 0, h / 2, -e * (w / 4), pivot);
    box(0.03, 0.04, w / 2 - 0.2, steel, 0.04, 1.05, -e * (w / 4), pivot);       // push bar on the lobby side… and the hall side
    box(0.03, 0.04, w / 2 - 0.2, steel, -0.04, 1.05, -e * (w / 4), pivot);
    doorLeaves.push({ pivot, e });
  }
  box(0.5, 0.18, 0.04, M.exit, x + 0.08, y + h + 0.3, z).rotation.y = Math.PI / 2;   // exit sign over the door, inside
  // lobby outside: floor, ceiling with a warm light, a plaque by the door
  const lobbyMat = new THREE.MeshStandardMaterial({ color: '#1b1714', roughness: 0.9 });
  lobby.push(box(5, 0.1, 5, M.carpet, x - 2.5, y - 0.05, z));
  lobby.push(box(5, 0.1, 5, lobbyMat, x - 2.5, y + 3.2, z));
  for (const e of [-1, 1]) lobby.push(box(5, 3.3, 0.1, lobbyMat, x - 2.5, y + 1.6, z + e * 2.5));
  lobby.push(box(0.04, 0.3, 0.6, M.lamp, x - 0.06, y + h + 0.35, z));            // lit hall sign over the door, outside
  const warm = new THREE.PointLight('#ffd9a8', 1.6, 6, 2); warm.position.set(x - 1.6, y + 2.9, z); scene.add(warm); lobbyLight = warm;   // switched off by intensity, never hidden: hiding a light rebuilds every material
}
function setDoors(open) { doorLeaves.forEach(({ pivot, e }) => { pivot.rotation.y = e * open * 1.75; }); }

// dark ceiling with two lines of small round downlights
const ceiling = box(HALF_W * 2, 0.2, BACK, M.ceiling, 0, CEIL + 0.1, BACK / 2);
hide.ceiling.push(ceiling);
{
  const g = new THREE.CircleGeometry(0.06, 16).rotateX(Math.PI / 2);
  for (const s of [-1, 1]) for (let z = 1.2; z < BACK - 0.5; z += 2.4) {
    const d = new THREE.Mesh(g, M.lamp); d.position.set(s * (HALF_W - 1.4), CEIL - 0.01, z); scene.add(d); hide.ceiling.push(d);
  }
}
// no exit signs by the screen or on the back wall: the only way in and out is the side door (its sign is over it)
// a thin white LED line under the edge of each tier
HALL.rows.forEach((r) => { if (r.y > 0.05) box(HALF_W * 2 - 0.4, 0.012, 0.012, M.step, 0, r.y - 0.035, r.z + 0.02 - 0.575); });// step lights along the aisles
HALL.rows.forEach((r) => {
  if (r.front) return;
  for (const x of [...AISLE_X, -HALF_W + 0.8, HALF_W - 0.8]) box(0.22, 0.03, 0.03, M.step, x, r.y - 0.06, r.z - 0.56);
});

// projector beam through the haze
{
  const from = new THREE.Vector3(0, 7.3, BACK - 0.05);
  const to = new THREE.Vector3(0, SCREEN.y, SCREEN.z);
  const dir = to.clone().sub(from);
  const L = dir.length();
  const g = new THREE.CylinderGeometry(3.4, 0.12, L, 48, 1, true);
  // fades out before it reaches the screen and towards its edges, like light in haze
  const beamMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { color: { value: new THREE.Color('#a9b8ff') }, strength: { value: 0.05 } },
    vertexShader: 'varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position,1.); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform vec3 color; uniform float strength; varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ float along = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.45, 0.95, vUv.y)); float edge = pow(abs(dot(vN, vV)), 1.5); gl_FragColor = vec4(color * strength * along * edge, 1.0); }',
  });
  const beam = new THREE.Mesh(g, beamMat);
  beam.position.copy(from).addScaledVector(dir, 0.5);
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  scene.add(beam);
  hide.back.push(beam);
}

// ---------- light ----------
const LAMPS = [];
const sky = new THREE.HemisphereLight('#5d6674', '#0a0a0c', 0.35);
scene.add(sky);
const screenLight = new THREE.RectAreaLight('#e4e8ef', 7.5, SCREEN.w, SCREEN.h);   // rows sit 2 m further back now, so a little stronger
screenLight.position.set(0, SCREEN.y, SCREEN.z + 0.05);
screenLight.lookAt(0, SCREEN.y, 10);
scene.add(screenLight);
// a little real light from every other wall lamp onto the seats (high quality only)
SCONCES.forEach((p, i) => {
  if (i % 2) return;
  const l = new THREE.PointLight('#ffc978', 0.9, 7, 2);
  LAMPS.push(l);
  l.position.copy(p);
  scene.add(l);
});
// soft reflections on the leather: a dark room with the screen's colour in front
{
  const env = new THREE.Scene();
  env.background = new THREE.Color('#050507');
  const p = new THREE.Mesh(new THREE.PlaneGeometry(16, 7), new THREE.MeshBasicMaterial({ color: new THREE.Color('#dfe4ec').multiplyScalar(1.4) }));
  p.position.set(0, 1, -8); env.add(p);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(env, 0.04).texture;
  scene.environmentIntensity = 0.55;
}

// ---------- seats ----------
const SEATS = [];
HALL.rows.forEach((r, ri) => r.seats.forEach((s) => {
  SEATS.push({ ...s, row: r.letter, rowIndex: ri, front: r.front, x: colX(s.col), y: r.y, z: r.z });
}));
document.getElementById('seat-total').textContent = SEATS.length;

// Scene's Standard seat: black leather, a thick cushion with a rounded front,
// a tall back in two padded parts (lumbar, then a slightly wider upper part,
// with the tufted seam between), dark wood armrest tops on black legs.
// The back's height matches the Blender seat the renders use, so the
// seats in front look the same in 3D as in the seat photos.
const BACK_TOP = 1.02;   // matched by eye to the seat-fixed renders (B15: row A backs line up)
const body = mergeGeometries([
  new RoundedBoxGeometry(0.52, 0.17, 0.5, 3, 0.075).translate(0, 0.46, -0.03),                // cushion
  new RoundedBoxGeometry(0.5, 0.44, 0.15, 3, 0.065).rotateX(-0.14).translate(0, 0.79, 0.24),  // lumbar
  new RoundedBoxGeometry(0.55, 0.4, 0.17, 3, 0.08).rotateX(-0.14).translate(0, BACK_TOP, 0.3),    // upper back
  new THREE.CylinderGeometry(0.07, 0.07, 0.55, 12).toNonIndexed().rotateZ(Math.PI / 2).translate(0, 0.2, 0.01).rotateX(-0.14).translate(0, BACK_TOP, 0.3),   // rolled top edge
]);
const frame = mergeGeometries([                         // black metal legs and arm stalks
  new THREE.BoxGeometry(0.05, 0.28, 0.34).toNonIndexed().translate(-0.31, 0.5, 0.05),
  new THREE.BoxGeometry(0.05, 0.28, 0.34).toNonIndexed().translate(0.31, 0.5, 0.05),
  new THREE.BoxGeometry(0.06, 0.36, 0.07).toNonIndexed().translate(-0.31, 0.18, 0.08),
  new THREE.BoxGeometry(0.06, 0.36, 0.07).toNonIndexed().translate(0.31, 0.18, 0.08),
  new THREE.BoxGeometry(0.1, 0.02, 0.32).toNonIndexed().translate(-0.31, 0.01, 0.06),
  new THREE.BoxGeometry(0.1, 0.02, 0.32).toNonIndexed().translate(0.31, 0.01, 0.06),
]);
const armTops = mergeGeometries([                       // dark wood armrests
  new RoundedBoxGeometry(0.075, 0.05, 0.5, 2, 0.02).translate(-0.31, 0.665, 0.0),
  new RoundedBoxGeometry(0.075, 0.05, 0.5, 2, 0.02).translate(0.31, 0.665, 0.0),
]);
const bodies = new THREE.InstancedMesh(body, M.leather, SEATS.length);
const frames = new THREE.InstancedMesh(frame, M.frame, SEATS.length);
const arms = new THREE.InstancedMesh(armTops, M.wood, SEATS.length);
{
  const o = new THREE.Object3D();
  SEATS.forEach((s, i) => {
    o.position.set(s.x, s.y, s.z);
    // every row straight, as in the real hall and Scene's own seat map
    o.updateMatrix();
    bodies.setMatrixAt(i, o.matrix);
    frames.setMatrixAt(i, o.matrix);
    arms.setMatrixAt(i, o.matrix);
  });
}
scene.add(bodies, frames, arms);

const picked = new Set();
let hover = -1, current = -1;
const dimmed = new THREE.Color();
function paint() {
  SEATS.forEach((s, i) => {
    let c = s.status === 'taken' ? SEAT_COLOR.taken : SEAT_COLOR.free;
    if (picked.has(i)) c = SEAT_COLOR.picked;
    if (i === hover && s.status !== 'taken' && !picked.has(i)) c = SEAT_COLOR.hover;
    if (i === current && mode === 'seat' && !beside) c = SEAT_COLOR.glow;   // (no yellow block in front of you when it is the next seat)
    // while looking from a seat, the rest of the hall dims so that seat stands out
    else if (mode === 'seat') c = dimmed.copy(c).multiplyScalar(0.4);
    bodies.setColorAt(i, c);
  });
  bodies.instanceColor.needsUpdate = true;
  dirty = true;
}

// ---------- post-processing ----------
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: TIERS[0].msaa }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.6, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ---------- camera moves ----------
let mode = 'hall';               // 'hall' | 'seat'
let beside = false;              // the last move was from one seat to another near by
const look = { yaw: 0, pitch: 0 };
const target = new THREE.Vector3();
const VIEWS = {
  // aimed so the whole film screen fits with a little room above it (it used to cut the top edge)
  hall: { pos: new THREE.Vector3(0, 13.5, 28), target: new THREE.Vector3(0, 1.6, 10.2), fov: 43 },
  top: { pos: new THREE.Vector3(0, 35, 9.9), target: new THREE.Vector3(0, 0, 9.8), fov: 40 },
};
let anim = null;
let dirty = true;                 // draw the next frame (set by anything that changes the picture)
const redraw = () => { dirty = true; };

function seatEye(i) {
  const s = SEATS[i];
  return new THREE.Vector3(s.x, s.y + EYE, s.z + 0.06);
}
// Seat view = the screen as seen from that seat: look at the centre of the
// screen and zoom until the whole screen just fits a 16:9 frame (6% margin).
// blender/build_cinema.py frames its renders with the same sum.
const SCREEN_CENTRE = new THREE.Vector3(0, SCREEN.y, SCREEN.z);
const SCREEN_CORNERS = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => new THREE.Vector3(sx * SCREEN.w / 2, SCREEN.y + sy * SCREEN.h / 2, SCREEN.z)));
// look halfway between the screen's edges as seen from the seat, so the screen
// sits in the middle of the view even from the front corners
function seatTarget(i) {
  const e = seatEye(i);
  const hs = SCREEN_CORNERS.map((c) => Math.atan2(c.x - e.x, e.z - c.z));
  const yaw = (Math.min(...hs) + Math.max(...hs)) / 2;
  const es = SCREEN_CORNERS.map((c) => Math.atan2(c.y - e.y, (c.x - e.x) * Math.sin(yaw) - (c.z - e.z) * Math.cos(yaw)));
  const pitch = (Math.min(...es) + Math.max(...es)) / 2;
  return new THREE.Vector3(e.x + Math.sin(yaw) * Math.cos(pitch), e.y + Math.sin(pitch), e.z - Math.cos(yaw) * Math.cos(pitch));
}
function seatTanH(i) {
  const eye = seatEye(i);
  const f = seatTarget(i).sub(eye).normalize();
  const r = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  const u = new THREE.Vector3().crossVectors(r, f);
  let tx = 0, ty = 0;
  for (const c of SCREEN_CORNERS) {
    const d = c.clone().sub(eye);
    const z = d.dot(f);
    tx = Math.max(tx, Math.abs(d.dot(r) / z)); ty = Math.max(ty, Math.abs(d.dot(u) / z));
  }
  return Math.max(tx, ty * 16 / 9) * 1.06;
}

// Where a seat's 16:9 render sits in the window. Every seat must see the WHOLE
// film screen on any window: the screen fits between the view buttons and the
// seat bar with a small margin; within that the picture is as large as possible
// (never more than filling the window) and as centred as it can be.
// The photo (placeFilm) and the 3D camera at the end of the flight (showSeat)
// both use this, so the flight lands exactly on the render: no jump.
function seatFrame(i) {
  const eye = seatEye(i), tanH = seatTanH(i), tanV = tanH * 9 / 16;
  const f = seatTarget(i).sub(eye).normalize();
  const r = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  const u = new THREE.Vector3().crossVectors(r, f);
  const W = innerWidth, H = innerHeight, m = Math.max(12, Math.round(W * 0.025));
  const bb = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
  const bottom = bb && bb.height ? bb.top - m : H - (mobile ? 230 : 100);
  // and below the view buttons when they sit at the top of the window
  const vb = document.querySelector('.views')?.getBoundingClientRect();
  const top = vb && vb.height && vb.bottom < H / 2 ? vb.bottom + 8 : m;
  const uv = (c) => { const d = c.clone().sub(eye), z = d.dot(f); return [(d.dot(r) / z / tanH + 1) / 2, (1 - d.dot(u) / z / tanV) / 2]; };
  // (the film is laid 1-2% larger than the screen: fit that size)
  const cs = SCREEN_CORNERS.map((c) => uv(new THREE.Vector3(c.x * 1.012, SCREEN.y + (c.y - SCREEN.y) * 1.02, c.z)));
  const us = cs.map((p) => p[0]), vs = cs.map((p) => p[1]);
  const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
  const k = Math.min(Math.max(W / 16, H / 9), (W - 2 * m) / (16 * (u1 - u0)), (bottom - top) / (9 * (v1 - v0)));
  const pw = 16 * k, ph = 9 * k;
  const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);
  const ox = clamp((W - pw) / 2, m - u0 * pw, W - m - u1 * pw);
  const oy = clamp((H - ph) / 2, top - v0 * ph, bottom - v1 * ph);
  // the 3D camera that shows the same picture: its field of view for the whole
  // window, and how far the picture's centre sits off the window's centre
  const fov = THREE.MathUtils.radToDeg(2 * Math.atan(tanV * H / ph));
  return { eye, f, r, u, tanH, tanV, uv, pw, ph, ox, oy, fov, shift: { x: ox + pw / 2 - W / 2, y: oy + ph / 2 - H / 2 } };
}
// the 3D picture's centre, moved off the window's centre (seat views only)
const shift = { x: 0, y: 0 };
function applyShift() {
  if (Math.abs(shift.x) < 0.01 && Math.abs(shift.y) < 0.01) { if (camera.view && camera.view.enabled) camera.clearViewOffset(); return; }
  const W = innerWidth, H = innerHeight;
  camera.setViewOffset(W, H, -shift.x, -shift.y, W, H);
}

// Moving to a nearby seat should feel like standing up, stepping across and sitting
// down again. What gives that feeling is the row in front: its seat backs show along
// the bottom of the view, sink away as you rise, and come back up as you sit down.
// From most rows they stay just below the window, so for the length of the move
// (only then) that row is raised until its backs peek in at the bottom. Sitting still,
// every seat is at its real height and the picture is the seat's own render.
const PEEK = 0.045;                 // how far they reach into the window (share of its height)
const backTop = (() => {            // the highest point of a seat's back
  const p = body.attributes.position;
  let m = 0;
  for (let j = 1; j < p.count; j++) if (p.getY(j) > p.getY(m)) m = j;
  return { y: p.getY(m), z: p.getZ(m) };
})();
const rowLift = HALL.rows.map(() => ({ now: 0, want: 0 }));
let settle = null;                  // after landing: { row, from, to, start }, letting them sink again
// how much the row in front of seat i has to rise for its backs to reach `peek` into the window
function liftToPeek(i, peek = PEEK) {
  const row = HALL.rows[SEATS[i].rowIndex - 1];
  if (!row) return 0;
  const { eye, f, u, tanV, ph, oy } = seatFrame(i);
  const q = tanV * (1 - 2 * (innerHeight * (1 - peek) - oy) / ph);
  const z = row.z + backTop.z;
  const d = new THREE.Vector3(f.x * (eye.z - z) / -f.z, row.y + backTop.y - eye.y, z - eye.z);
  return THREE.MathUtils.clamp((q * d.dot(f) - d.dot(u)) / (u.y - q * f.y), 0, 0.35);
}
const liftM = new THREE.Matrix4();
function liftRows(now) {
  const dt = Math.min(0.05, (now - (liftRows.t || now)) / 1000);
  liftRows.t = now;
  if (settle && now >= settle.start) {
    const q = Math.min(1, (now - settle.start) / 320);
    rowLift[settle.row].want = q < 1 ? THREE.MathUtils.lerp(settle.from, settle.to, THREE.MathUtils.smoothstep(q, 0, 1)) : 0;
    if (q >= 1) { rowLift[settle.row].now = 0; placeRow(settle.row); settle = null; }   // (they are out of the window by now)
  }
  rowLift.forEach((l, r) => {
    if (l.now === l.want) return;
    const step = 2.5 * dt;          // m per frame: quick, but never a jump, also when a move is interrupted
    l.now += THREE.MathUtils.clamp(l.want - l.now, -step, step);
    placeRow(r);
  });
}
function placeRow(r) {
  SEATS.forEach((s, i) => { if (s.rowIndex === r) bodies.setMatrixAt(i, liftM.makeTranslation(s.x, s.y + rowLift[r].now, s.z)); });
  bodies.instanceMatrix.needsUpdate = true;
  dirty = true;
}

function flyTo(pos, tgt, fov, dur = 1.6, done) {
  anim = { p0: camera.position.clone(), p1: pos.clone(), t0: target.clone(), t1: tgt.clone(), f0: camera.fov, f1: fov, start: performance.now(), dur: dur * 1000, done, arc: flyTo.arc !== false, step: flyTo.step,
    s0: { ...shift }, s1: flyTo.shift || { x: 0, y: 0 }, backs: flyTo.backs || null };
  flyTo.shift = null; flyTo.backs = null; settle = null;
  rowLift.forEach((l) => { l.want = 0; });
  if (anim.backs) anim.start += 90;     // the photo starts to clear first, then you stand up
  // turn the view direction evenly over the flight; moving the look-at point in a
  // straight line packs the turn into the last moment when it ends close to the
  // camera (seat views look 1 m ahead), so the front rows tilted up with a jolt
  anim.d0 = camera.getWorldDirection(new THREE.Vector3());
  anim.turn = new THREE.Quaternion().setFromUnitVectors(anim.d0, tgt.clone().sub(pos).normalize());
  anim.r0 = target.distanceTo(camera.position); anim.r1 = tgt.distanceTo(pos);
  flyTo.arc = true; flyTo.step = null;
  controls.enabled = false;
}

// fly along one smooth curve through several poses (no stops in between)
function flyPath(keys, dur, step, done) {
  const P = new THREE.CatmullRomCurve3(keys.map((k) => k.pos.clone()), false, 'centripetal');
  const T = new THREE.CatmullRomCurve3(keys.map((k) => k.target.clone()), false, 'centripetal');
  const F = new THREE.CatmullRomCurve3(keys.map((k) => new THREE.Vector3(k.fov, 0, 0)));
  anim = { path: { P, T, F }, start: performance.now(), dur: dur * 1000, done, step };
  controls.enabled = false;
}

function hallView(view) {
  const v = { ...VIEWS[view] };
  if (camera.aspect < 0.8) v.fov = view === 'top' ? 62 : 58;   // portrait phones: see the whole hall
  return v;
}

function enterHallMode(view) {
  clearTimeout(showSeat.t);
  real.hide();
  mode = 'hall';
  current = -1;
  document.body.classList.remove('in-seat');
  bar.hidden = true;
  paint();
  setViewButtons(view);
}

function showHall(view = 'hall') {
  enterHallMode(view);
  const v = hallView(view);
  flyTo(v.pos, v.target, v.fov, 1.6, () => { controls.target.copy(v.target); controls.enabled = true; });
}

function showSeat(i) {
  if (i < 0) return;
  const from = mode === 'seat' ? current : -1;
  const eye = seatEye(i);
  const far = camera.position.distanceTo(eye) > 6;
  beside = !far && from >= 0 && from !== i;
  mode = 'seat';
  current = i;
  look.yaw = 0; look.pitch = 0;
  document.body.classList.add('in-seat');
  updateBar();
  paint();
  // the flight ends on exactly the picture the render shows (same size, same place)
  const fr = seatFrame(i);
  real.hide();
  const id = SEATS[i].id;
  real.prepare(id);     // decode the picture and place the film now, not mid-flight

  const dur = far ? 3.0 : 1.2;
  // the flight ends exactly on the render's framing, so the render simply
  // takes over when the camera arrives (no fade, no zoom)
  clearTimeout(showSeat.t);
  flyTo.shift = fr.shift;
  if (beside) {
    flyTo.backs = { r0: SEATS[from].rowIndex - 1, h0: liftToPeek(from), r1: SEATS[i].rowIndex - 1, h1: liftToPeek(i), rest: liftToPeek(i, -0.012), a: SEATS[from].rowIndex, b: SEATS[i].rowIndex };
  }
  flyTo(eye, seatTarget(i), fr.fov, dur, () => { if (current === i) real.show(id); });
  setViewButtons(null);
}

// the free seat closest to the middle of row G: about two thirds of the way back,
// where the screen fills the view without looking up
function bestSeat() {
  const mid = (HALL.width + 1) / 2;
  let best = -1, d = 1e9;
  SEATS.forEach((s, i) => { const k = Math.abs(s.col - mid) + (s.status === 'taken' ? 100 : 0) + Math.abs(s.rowIndex - 6) * 1.5; if (k < d) { d = k; best = i; } });
  return best;
}

function setViewButtons(view) {
  document.getElementById('btn-hall').classList.toggle('on', view === 'hall');
  document.getElementById('btn-top').classList.toggle('on', view === 'top');
}

// CSS matrix3d that maps the four points src onto dst (a perspective warp)
function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [X, Y] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]); b.push(Y);
  }
  for (let c = 0; c < 8; c++) {                       // Gaussian elimination
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const m = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= m * A[c][k]; b[r] -= m * b[c]; }
  }
  const h = b.map((v, i) => v / A[i][i]);
  return `matrix3d(${h[0]},${h[3]},0,${h[6]},${h[1]},${h[4]},0,${h[7]},0,0,1,0,${h[2]},${h[5]},0,1)`;
}

// ---------- rendered views ----------
// The 3D flies to the seat at once; the render's tiny preview (inlined) shows the
// moment the flight ends and the sharp WebP fades in over it as soon as it has loaded,
// usually during the flight. Neighbouring seats and hovered seats preload.
const real = (() => {
  const box = document.getElementById('real');
  const lq = box.querySelector('.real-lq'), hd = box.querySelector('.real-hd'), bg = box.querySelector('.real-bg');
  const stage = box.querySelector('.real-stage');
  // so the film reads as light on a screen rather than a video pasted on a photo:
  // a soft glow of the film's own colours around the screen, a darker falloff
  // towards the screen edges, and moving grain over film and photo alike
  // (the glow is blurred inside this tiny canvas: a CSS blur on the big warped
  // layer would be redone for every film frame and made the picture stutter)
  const glow = document.createElement('canvas'); glow.className = 'film-glow'; glow.width = 52; glow.height = 32;
  const glowG = glow.getContext('2d');
  glowG.filter = 'blur(3.5px) saturate(1.3)';
  const shade = document.createElement('div'); shade.className = 'film-shade';
  const grain = document.createElement('div'); grain.className = 'real-grain';
  {
    const c = document.createElement('canvas'); c.width = c.height = 160;
    const g = c.getContext('2d'), im = g.createImageData(160, 160);
    for (let i = 0; i < im.data.length; i += 4) { const n = Math.random() * 255; im.data[i] = im.data[i + 1] = im.data[i + 2] = n; im.data[i + 3] = 255; }
    g.putImageData(im, 0, 0); grain.style.backgroundImage = `url(${c.toDataURL()})`;
  }
  stage.append(glow, shade); box.appendChild(grain);
  let glowOn = false;
  function glowTick() {
    if (!glowOn || !film) return;
    // the film sits in the middle of the glow area (1.3 x 1.6 the screen, a little low)
    const fw = glow.width / 1.3, fh = glow.height / 1.6;
    glowG.clearRect(0, 0, glow.width, glow.height);
    try { glowG.drawImage(film.video, (glow.width - fw) / 2, (glow.height - fh) / 2 - glow.height * 0.1 / 1.6, fw, fh); } catch (e) { /* not ready yet */ }
    if (film.video.requestVideoFrameCallback) film.video.requestVideoFrameCallback(glowTick); else setTimeout(glowTick, 80);
  }
  const btn3d = document.getElementById('btn-3d'), btnReal = document.getElementById('btn-real');
  const cache = new Map();
  let showing = null, pending = null, ready = null, covering = false, coverT = 0;
  const has = (id) => !!REAL.VIEWS[id];
  // the tiny preview, blurred once in a small canvas (a CSS blur on a
  // full-screen layer makes the GPU stall when it first shows)
  const blurCache = new Map();
  function blurred(id, px, dim = 1) {
    const key = id + '/' + px + '/' + dim;
    if (blurCache.has(key)) return blurCache.get(key);
    const p = new Promise((ok) => {
      const im = new Image();
      im.onload = () => {
        const cv = document.createElement('canvas'); cv.width = 160; cv.height = 90;
        const g = cv.getContext('2d');
        g.filter = 'blur(' + px + 'px) brightness(' + dim + ')';
        g.drawImage(im, -px * 2, -px * 2, 160 + px * 4, 90 + px * 4);
        ok(cv.toDataURL('image/jpeg', 0.85));
      };
      im.onerror = () => ok(REAL.VIEWS[id].lq);
      im.src = REAL.VIEWS[id].lq;
    });
    blurCache.set(key, p);
    return p;
  }
  async function setPreview(id) {
    const [a, b] = await Promise.all([blurred(id, 1.2), blurred(id, 6, 0.55)]);
    lq.src = a; bg.src = b;
    await Promise.all([lq.decode().catch(() => {}), bg.decode().catch(() => {})]);
  }
  const width = () => (innerWidth * Math.min(devicePixelRatio, 2) > 1400 ? 1920 : 1280);
  const url = (id) => `views/${id}-${width()}.webp`;
  function load(id) {
    if (!has(id) || cache.has(id)) return cache.get(id);
    blurred(id, 1.2); blurred(id, 6, 0.55);       // previews for hovered / neighbouring seats too
    const img = new Image();
    img.decoding = 'async';
    const p = new Promise((ok) => { img.onload = () => img.decode().catch(() => {}).then(ok); img.onerror = ok; });
    img.src = url(id);
    cache.set(id, p);
    return p;
  }
  // lay the view out (still transparent) and decode the sharp picture straight
  // away, so the fade-in later has nothing left to do but fade
  function prepare(id) {
    if (!has(id) || current < 0 || SEATS[current].id !== id) return;
    pending = id;
    box.classList.remove('in');
    hd.classList.remove('in'); hd.removeAttribute('src');
    // the backdrop stays dark until its blurred, dimmed copy is ready: the raw
    // preview there flashed white on phones (it fills the space around the picture)
    lq.src = REAL.VIEWS[id].lq; bg.removeAttribute('src');
    setPreview(id);
    box.hidden = false;
    placeFilm(current);
    const t0 = performance.now();
    ready = load(id).then(() => {
      if (pending !== id) return;
      hd.src = url(id);
      return hd.decode().catch(() => {}).then(() => {
        if (pending !== id) return;
        hd.classList.add('in');
        window.__realTiming = { id, ms: Math.round(performance.now() - t0) };
      });
    });
  }
  // lay the view layer out once behind the loading screen, so the first pick
  // doesn't pay for creating the blur layers and hooking up the film
  async function warm() {
    const id = Object.keys(REAL.VIEWS)[0];
    if (!id) return;
    await setPreview(id);
    await load(id);
    hd.src = url(id); await hd.decode().catch(() => {});
    box.style.transition = 'none';
    box.hidden = false; box.classList.add('in'); hd.classList.add('in');
    if (film) { placeFilm(SEATS.findIndex((s) => s.id === id)); }
    for (let n = 0; n < 6; n++) await new Promise((r) => requestAnimationFrame(r));
    box.classList.remove('in'); hd.classList.remove('in'); hd.removeAttribute('src');
    box.hidden = true;
    void box.offsetWidth; box.style.transition = '';
  }
  function show(id) {
    btnReal.hidden = true; btn3d.hidden = true;   // only the rendered view from the seat: no look-around button
    if (!has(id) || current < 0 || SEATS[current].id !== id) return;
    if (pending !== id) { prepare(id); void box.offsetWidth; }
    showing = id;
    ready.then(() => {
      if (showing !== id) return;
      hd.classList.add('in');
      requestAnimationFrame(() => box.classList.add('in'));
      // phones stop drawing the 3D behind the picture to save battery; computers keep
      // drawing, because stopping and restarting it makes the film skip for a moment
      clearTimeout(coverT); coverT = setTimeout(() => { covering = mobile && showing === id; }, 400);
      // only now get the neighbouring seats' photos ready: preparing a photo holds the
      // picture for a moment (about 0.1 s), which showed as a hitch while the camera moved
      clearTimeout(nextT); nextT = setTimeout(() => { if (showing === id) preloadNeighbours(current); }, 700);
    });
    btnReal.hidden = true; btn3d.hidden = true;
  }
  // leaving a seat: fade the photo out over the 3D (the camera starts moving under
  // it), instead of cutting to the 3D in one frame
  let hideT = 0, nextT = 0;
  function hide() {
    clearTimeout(nextT);
    showing = null; pending = null; covering = false; glowOn = false; clearTimeout(coverT); box.classList.remove('in'); dirty = true;
    clearTimeout(hideT); hideT = setTimeout(() => { if (!showing && !pending) box.hidden = true; }, 450);
    btn3d.hidden = true; btnReal.hidden = true;
  }
  function preloadNeighbours(i) {
    const s = SEATS[i];
    [-1, 1].forEach((d, n) => {
      const j = SEATS.findIndex((t) => t.row === s.row && t.number === s.number + d);
      if (j >= 0) setTimeout(() => load(SEATS[j].id), n * 250);
    });
  }
  // put the film exactly over the screen in the render: project the screen's
  // corners with the render's camera, then warp the video onto them
  function placeFilm(i) {
    if (!film || i < 0) return;
    if (film.video.parentNode !== stage) stage.appendChild(film.video);
    if (glow.nextSibling !== film.video) stage.insertBefore(glow, film.video);   // glow under the film, shade over it
    if (film.video.nextSibling !== shade) stage.appendChild(shade);
    // where the picture sits: the same frame the 3D flight ends on (seatFrame)
    const { uv, pw, ph, ox, oy } = seatFrame(i);
    for (const im of [lq, hd]) Object.assign(im.style, { left: ox + 'px', top: oy + 'px', width: pw + 'px', height: ph + 'px', right: 'auto', bottom: 'auto', objectFit: 'fill' });
    const proj = (c) => { const [a, b] = uv(c); return [ox + a * pw, oy + b * ph]; };
    // a touch larger than the screen, so the film covers the render's bright white screen edge
    const { y, z } = SCREEN, w = SCREEN.w * 1.012, h = SCREEN.h * 1.02;
    const dst = [[-w / 2, y + h / 2], [w / 2, y + h / 2], [w / 2, y - h / 2], [-w / 2, y - h / 2]].map(([x, yy]) => proj(new THREE.Vector3(x, yy, z)));
    const vw = 1000, vh = 1000 * h / w;
    film.video.style.width = vw + 'px'; film.video.style.height = vh + 'px';
    film.video.style.transform = homography([[0, 0], [vw, 0], [vw, vh], [0, vh]], dst);
    shade.style.width = vw + 'px'; shade.style.height = vh + 'px'; shade.style.transform = film.video.style.transform;
    // the glow: the film's colours, blurred, over an area a bit larger than the screen
    const gw = SCREEN.w * 1.3, gh = SCREEN.h * 1.6, gy = y - SCREEN.h * 0.1;
    const gdst = [[-gw / 2, gy + gh / 2], [gw / 2, gy + gh / 2], [gw / 2, gy - gh / 2], [-gw / 2, gy - gh / 2]].map(([x, yy]) => proj(new THREE.Vector3(x, yy, z)));
    glow.style.width = vw + 'px'; glow.style.height = vw * gh / gw + 'px';
    glow.style.transform = homography([[0, 0], [vw, 0], [vw, vw * gh / gw], [0, vw * gh / gw]], gdst);
    if (!glowOn) { glowOn = true; glowTick(); }
    film.video.play().catch(() => {});
  }
  addEventListener('resize', () => { if (showing) placeFilm(current); });
  btn3d.onclick = () => hide();
  btnReal.onclick = () => { if (current >= 0) show(SEATS[current].id); };
  // once the picture fully covers the page the 3D stops drawing (saves battery on phones)
  return { has, load, prepare, warm, show, hide, preloadNeighbours, get on() { return !!showing; }, get covering() { return covering; } };
})();
const RENDERED = Object.keys(REAL.VIEWS);
if (RENDERED.length) document.getElementById('hint').textContent = RENDERED.length >= SEATS.length
  ? 'Click any seat to see the screen from it'
  : 'Click any seat to see the screen from it · rendered views so far: ' + RENDERED.length + ' of ' + SEATS.length;

// ---------- UI ----------
const bar = document.getElementById('bar');
const tip = document.getElementById('tip');
const btnSelect = document.getElementById('btn-select');

function updateBar() {
  const s = SEATS[current];
  document.getElementById('bar-label').textContent = `Row ${s.row} · Seat ${s.number}`;
  const state = s.status === 'taken' ? 'Sold, view only' : picked.has(current) ? 'Selected' : 'Available';
  document.getElementById('bar-meta').textContent = `Standard · EGP ${PRICE} (sample) · ${state}` + (real.has(s.id) ? ' · Rendered view' : '');
  btnSelect.disabled = s.status === 'taken';
  btnSelect.textContent = picked.has(current) ? 'Selected ✓' : 'Select seat';
  btnSelect.classList.toggle('picked', picked.has(current));
  bar.hidden = false;
}

function updateBasket() {
  const el = document.getElementById('basket');
  el.hidden = picked.size === 0;
  const names = [...picked].map((i) => SEATS[i].id).join(', ');
  document.getElementById('basket-text').textContent = `${picked.size} seat${picked.size > 1 ? 's' : ''} · ${names} · EGP ${picked.size * PRICE}`;
}

btnSelect.onclick = () => {
  if (current < 0 || SEATS[current].status === 'taken') return;
  if (picked.has(current)) picked.delete(current);
  else if (picked.size < 10) picked.add(current);
  updateBar(); updateBasket(); paint();
};
document.getElementById('btn-back').onclick = () => showHall('hall');
document.getElementById('btn-hall').onclick = () => showHall('hall');
document.getElementById('btn-top').onclick = () => showHall('top');
document.getElementById('btn-best').onclick = () => showSeat(bestSeat());
document.getElementById('btn-continue').onclick = () => {
  const t = document.getElementById('basket-text');
  const keep = t.textContent;
  t.textContent = 'Demo: payment would continue in the cinema’s own booking page';
  setTimeout(() => { t.textContent = keep; }, 2600);
};
const step = (d) => {
  if (current < 0) return;
  const s = SEATS[current];
  const j = SEATS.findIndex((t) => t.row === s.row && t.number === s.number + d);
  if (j >= 0) showSeat(j);
};
document.getElementById('btn-prev').onclick = () => step(-1);
document.getElementById('btn-next').onclick = () => step(1);
addEventListener('keydown', (e) => {
  if (mode !== 'seat') return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
  if (e.key === 'Escape') showHall('hall');
});

// picking, hover and look-around
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let down = null;
function pick(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObject(bodies, false)[0];
  return hit ? hit.instanceId : -1;
}
canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, yaw: look.yaw, pitch: look.pitch }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => {
  if (down && mode === 'seat' && !anim) {
    // the render is a still picture: turning the head switches to the live 3D
    if (real.on && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) real.hide();
    look.yaw = THREE.MathUtils.clamp(down.yaw + (e.clientX - down.x) * 0.0042, -1.9, 1.9);
    look.pitch = THREE.MathUtils.clamp(down.pitch + (e.clientY - down.y) * 0.0035, -0.7, 0.8);
    return;
  }
  if (down || e.pointerType === 'touch') return;
  const i = pick(e);
  if (i !== hover) { hover = i; paint(); if (i >= 0) real.load(SEATS[i].id); }
  canvas.classList.toggle('pointer', i >= 0);
  if (i >= 0) {
    const s = SEATS[i];
    tip.innerHTML = `Row ${s.row} · Seat ${s.number} <small>${s.status === 'taken' ? 'Sold' : 'Available'}${real.has(s.id) ? ' · rendered view' : ''}</small>`;
    tip.style.left = `${e.clientX}px`; tip.style.top = `${e.clientY}px`;
    tip.hidden = false;
  } else tip.hidden = true;
});
canvas.addEventListener('pointerup', (e) => {
  const moved = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 99;
  down = null;
  if (moved > 6) return;
  const i = pick(e);
  if (i >= 0) { tip.hidden = true; showSeat(i); }
});
canvas.addEventListener('pointerleave', () => { tip.hidden = true; if (hover >= 0) { hover = -1; paint(); } });

// ---------- loop ----------
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.resolution.set(w / 2, h / 2);
  camera.aspect = w / h;
  // sitting in a seat: keep the 3D on the render's frame for the new window shape
  if (mode === 'seat' && current >= 0 && !anim) { const fr = seatFrame(current); camera.fov = fr.fov; shift.x = fr.shift.x; shift.y = fr.shift.y; }
  applyShift();
  camera.updateProjectionMatrix();
  dirty = true;
}
addEventListener('resize', resize);

// Watch how long frames take while things move; if the device can't keep up,
// step down a tier (fewer pixels, no ceiling lamps, then no glow). Uses the
// gap between drawn frames, which includes the GPU time the browser waits on.
const perf = { last: 0, gaps: [], slow: 0 };
function adapt(cpuMs, now) {
  if (!anim) { perf.last = 0; return; }               // only judge continuous motion
  const gap = perf.last ? now - perf.last : 0;
  perf.last = now;
  if (!gap || gap > 250) return;                       // a one-off hitch, not the device's speed
  perf.gaps.push(gap);
  if (perf.gaps.length < 9) return;
  const avg = perf.gaps.sort((a, b) => a - b)[4];      // median of 9
  perf.gaps = [];
  window.__perf = { tier: TIERS[tier].name, avgMs: Math.round(avg) };
  if (avg > 28 && tier < TIERS.length - 1) { if (++perf.slow >= 2) { perf.slow = 0; setTier(tier + 1); } }
  else perf.slow = 0;
}
function setTier(t) {
  tier = t;
  const q = TIERS[t];
  renderer.setPixelRatio(Math.min(devicePixelRatio, q.dpr));
  for (const rt of [composer.renderTarget1, composer.renderTarget2]) { if (rt.samples !== q.msaa) { rt.samples = q.msaa; rt.dispose(); } }
  bloom.enabled = q.bloom;
  LAMPS.forEach((l) => { l.intensity = q.lamps ? 0.9 : 0; });
  screenLight.intensity = q.noAreaLight ? 0 : 5.5;
  sky.intensity = q.noAreaLight ? 0.9 : 0.35;
  resize();
  console.info('quality tier:', q.name);
}
resize();

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const dir = new THREE.Vector3();
const sph = new THREE.Spherical();
const lastLook = { yaw: 0, pitch: 0 };
const fovV = new THREE.Vector3();
const turnQ = new THREE.Quaternion();

function frameLoop(now) {
  if (anim) {
    const k = THREE.MathUtils.clamp((now - anim.start) / anim.dur, 0, 1);
    if (anim.path) {
      const e = 0.5 - Math.cos(Math.PI * k) / 2;        // gentle start and end, no stops in between
      anim.path.P.getPoint(e, camera.position);
      anim.path.T.getPoint(e, target);
      camera.fov = anim.path.F.getPoint(e, fovV).x;
    } else {
      const e = ease(k);
      camera.position.lerpVectors(anim.p0, anim.p1, e);
      // arc a little upwards on long flights so the camera doesn't clip the rows
      if (anim.arc) camera.position.y += Math.sin(Math.PI * e) * Math.min(3, anim.p0.distanceTo(anim.p1) * 0.12);
      turnQ.identity().slerp(anim.turn, e);
      target.copy(camera.position).addScaledVector(dir.copy(anim.d0).applyQuaternion(turnQ), THREE.MathUtils.lerp(anim.r0, anim.r1, e));
      camera.fov = THREE.MathUtils.lerp(anim.f0, anim.f1, e);
      shift.x = THREE.MathUtils.lerp(anim.s0.x, anim.s1.x, e); shift.y = THREE.MathUtils.lerp(anim.s0.y, anim.s1.y, e);
      const b = anim.backs;
      if (b && b.r0 === b.r1) { if (b.r0 >= 0) rowLift[b.r0].want = THREE.MathUtils.lerp(b.h0, b.h1, e); }
      else if (b) {                     // to another row: the one in front changes on the way
        const { smoothstep: st, lerp } = THREE.MathUtils, back = b.b > b.a;
        rowLift.forEach((l, r) => {
          // the backs the camera passes over (a seat's own back is higher than the eyes) dip
          // out of its way: before it sets off when they are behind it, while standing up when in front
          const over = r >= Math.min(b.a, b.b) && r < Math.max(b.a, b.b);
          if (!over && r !== b.r0 && r !== b.r1) return;
          const h0 = r === b.r0 ? b.h0 : 0, h1 = r === b.r1 ? b.h1 : 0, mid = over ? -0.35 : 0;
          l.want = k < 0.52 ? lerp(h0, mid, over && back ? 1 : over ? st(k, 0.05, 0.45) : st(k, 0.3, 0.5))
            : over && !back ? (k < 1 ? mid : 0) : lerp(mid, h1, st(k, 0.55, 0.8));
        });
      }
      // sitting down: once the photo has come in over them, the backs sink out of the window
      if (b && k >= 1 && b.r1 >= 0 && b.h1 > 0) settle = { row: b.r1, from: b.h1, to: b.rest, start: now + 260 };
    }
    applyShift();
    if (anim.step) anim.step(k);
    camera.updateProjectionMatrix();
    camera.lookAt(target);
    if (k >= 1) { const d = anim.done; anim = null; if (d) d(); }
  } else if (mode === 'seat') {
    dir.subVectors(target, camera.position);
    sph.setFromVector3(dir);
    sph.theta += look.yaw;
    sph.phi = THREE.MathUtils.clamp(sph.phi - look.pitch, 0.3, Math.PI - 0.3);
    dir.setFromSpherical(sph);
    camera.lookAt(camera.position.clone().add(dir));
    if (look.yaw !== lastLook.yaw || look.pitch !== lastLook.pitch) { dirty = true; lastLook.yaw = look.yaw; lastLook.pitch = look.pitch; }
  } else {
    if (controls.update()) dirty = true;
    target.copy(controls.target);
  }
  const outside = camera.position.y > CEIL - 0.2 || camera.position.z > BACK - 0.1 || Math.abs(camera.position.x) > HALF_W;
  hide.ceiling.forEach((o) => { o.visible = !outside; });
  hide.back.forEach((o) => { o.visible = camera.position.z < BACK - 0.1; });
  liftRows(now);
  if (anim) dirty = true;
  if (dirty && (!real.covering || anim || settle)) {
    const t0 = performance.now();
    composer.render();
    adapt(performance.now() - t0, now);
    dirty = false;
  }
  requestAnimationFrame(frameLoop);
}

// intro: stand in the lobby facing the doors, the doors swing open, walk in,
// turn to the screen, then rise to the hall view. A click or key skips it.
const eyeY = DOOR.y + 1.65;
// a tall phone screen is too narrow to turn to the screen right inside the side
// door (it shows a cut-off piece of the screen from the side). Phones come in
// through the same doors, then walk to the middle of the aisle and face the
// screen square on before rising over the hall.
const TALL = camera.aspect < 0.8;
// (phones stand a little nearer the doors, with the lobby a little brighter, so the
// doors fill the narrow picture instead of a dark wall)
const START = { pos: new THREE.Vector3(-HALF_W - (TALL ? 2.6 : 3.4), eyeY, DOOR.z), target: new THREE.Vector3(-HALF_W, eyeY - 0.1, DOOR.z) };
camera.position.copy(START.pos); target.copy(START.target); camera.fov = TALL ? 62 : 55;
// the orbit controls run while the page loads: aim them at the doors too, or they
// swing the camera round to a dark corner of the lobby before the walk-in starts
controls.target.copy(START.target);
camera.updateProjectionMatrix();
camera.lookAt(target);
setDoors(0);
if (TALL && lobbyLight) lobbyLight.intensity = 3.2;
paint();
requestAnimationFrame(frameLoop);
let introDone = false;
function endIntro() {
  if (introDone) return;
  introDone = true;
  removeEventListener('pointerdown', endIntro); removeEventListener('keydown', endIntro);
  setDoors(1);
  hideLobby();
  showHall('hall');
}
addEventListener('pointerdown', endIntro); addEventListener('keydown', endIntro);

// Build every shader and upload every texture behind the loading screen, so
// nothing has to be prepared (and the picture freeze) when the hall first
// comes into view.
async function warmUp() {
  const hidden = [];
  scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
  try { await renderer.compileAsync(scene, camera); } catch (e) { /* older browsers: compiled on first draw */ }
  const p = camera.position.clone(), q = camera.quaternion.clone(), f = camera.fov;
  for (const v of [hallView('hall'), hallView('top')]) {
    camera.position.copy(v.pos); camera.fov = v.fov; camera.updateProjectionMatrix(); camera.lookAt(v.target);
    composer.render();
  }
  hidden.forEach((o) => { o.visible = false; });
  camera.position.copy(p); camera.quaternion.copy(q); camera.fov = f; camera.updateProjectionMatrix();
  composer.render();
  dirty = true;
  // the seat bar (frosted glass) and the in-seat styles: draw them once now too
  bar.hidden = false; document.body.classList.add('in-seat');
  await real.warm();
  bar.hidden = true; document.body.classList.remove('in-seat');
}

(async () => {
  const t0 = performance.now();
  await warmUp();
  await new Promise((r) => setTimeout(r, Math.max(0, 600 - (performance.now() - t0))));
  document.getElementById('loading').classList.add('done');
  if (introDone) return;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const hv = hallView('hall');
  // lobby -> through the doors -> turn to the screen -> rise over the hall, in one glide;
  // on phones: the same doors, then along the aisle to its middle, facing the screen, then over the hall
  const screenMid = V(0, SCREEN.y - 0.5, SCREEN.z);
  flyPath(TALL ? [
    { pos: START.pos, target: START.target, fov: 62 },
    { pos: V(-HALF_W - 1.2, eyeY, DOOR.z), target: V(-HALF_W + 2, eyeY - 0.2, DOOR.z), fov: 62 },
    { pos: V(-HALF_W + 1.8, eyeY, DOOR.z), target: V(HALF_W, eyeY - 0.3, DOOR.z), fov: 62 },
    { pos: V(-0.4, eyeY + 0.1, DOOR.z + 0.1), target: V(5.6, eyeY - 0.3, DOOR.z - 1.2), fov: 63 },
    { pos: V(0, eyeY + 1.3, DOOR.z + 2.4), target: screenMid, fov: 66 },
    { pos: hv.pos, target: hv.target, fov: hv.fov },
  ] : [
    { pos: START.pos, target: START.target, fov: 55 },
    { pos: V(-HALF_W - 1.2, eyeY, DOOR.z), target: V(-HALF_W + 2, eyeY - 0.2, DOOR.z), fov: 58 },
    { pos: V(-HALF_W + 2.2, eyeY, DOOR.z - 0.2), target: V(0, SCREEN.y - 0.5, SCREEN.z), fov: 62 },
    { pos: hv.pos, target: hv.target, fov: hv.fov },
  ], TALL ? 9.5 : 7.0, (k) => {
    setDoors(THREE.MathUtils.smoothstep(k, TALL ? 0.04 : 0.06, TALL ? 0.22 : 0.34));
    if (k > 0.66) hideLobby();
  }, () => {
    if (introDone) return;
    introDone = true;
    removeEventListener('pointerdown', endIntro); removeEventListener('keydown', endIntro);
    setDoors(1);
    enterHallMode('hall');
    controls.target.copy(hv.target); controls.enabled = true;
  });
})();

window.__cinema = { HALL, SEATS, showSeat, showHall, bestSeat, real, RENDERED, setTier, get tier() { return TIERS[tier].name; }, get mode() { return mode; }, get busy() { return !!anim; }, camera };

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
