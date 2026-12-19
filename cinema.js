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

function makeHall() {
  const rnd = mulberry32(19122026);
  const rows = [];
  'ABCDEFGHI'.split('').forEach((letter, i) => {
    const front = i < 3;
    const z = front ? 4.8 + i * 1.12 : 9.9 + (i - 3) * 1.15;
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
const SCREEN = { w: 12.2, h: 5.1, y: 4.75, z: 0.35 };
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
  wall: new THREE.MeshStandardMaterial({ color: '#0f1716', roughness: 0.72, metalness: 0.05, flatShading: true }),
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
  frame: new THREE.MeshStandardMaterial({ color: '#111114', roughness: 0.55, metalness: 0.2 }),
  gold: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.6, 0.22).multiplyScalar(3.2), toneMapped: false }),
  step: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.7, 0.35).multiplyScalar(2.2), toneMapped: false }),
  exit: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 1.0, 0.45).multiplyScalar(1.8), toneMapped: false }),
  screen: new THREE.MeshBasicMaterial({ map: REAL.SCREEN_IMAGE ? loadScreen(REAL.SCREEN_IMAGE) : screenTexture(), toneMapped: false, color: new THREE.Color(1.05, 1.05, 1.05) }),
};

const SEAT_COLOR = {
  free: new THREE.Color('#3b7690'),
  taken: new THREE.Color('#111113'),
  picked: new THREE.Color('#c99637'),
  hover: new THREE.Color('#7fc2dd'),
  current: new THREE.Color('#e6b85a'),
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
box(HALF_W * 2, 0.2, 4.25, M.carpet, 0, -0.1, 4.25 / 2);
HALL.rows.forEach((r) => {
  const d = r.front ? 1.12 : 1.15;
  const h = r.y + 0.2;
  box(HALF_W * 2, h, d, M.carpet, 0, r.y - h / 2, r.z + 0.02);
});
box(HALF_W * 2, 0.5, 1.95, M.carpet, 0, 0.05, 8.4);              // cross aisle, y 0.3
box(HALF_W * 2, LAST.y + 0.2, BACK - (LAST.z + 0.6), M.carpet, 0, (LAST.y - 0.2) / 2, (LAST.z + 0.6 + BACK) / 2);

// faceted acoustic side walls (dark green-black triangles, as in the hall photos)
function facetWall(len, height, seed) {
  const r = mulberry32(seed);
  const cols = Math.round(len / 1.1), rows = Math.round(height / 1.1);
  const pts = [];
  for (let j = 0; j <= rows; j++) {
    pts.push([]);
    for (let i = 0; i <= cols; i++) {
      const edge = i === 0 || j === 0 || i === cols || j === rows;
      pts[j].push(new THREE.Vector3(i / cols * len, j / rows * height, edge ? 0 : r() * 0.22));
    }
  }
  const pos = [];
  const tri = (a, b, c) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = pts[j][i], b = pts[j][i + 1], c = pts[j + 1][i], d = pts[j + 1][i + 1];
    if ((i + j) % 2) { tri(a, b, d); tri(a, d, c); } else { tri(a, b, c); tri(b, d, c); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
const wallH = CEIL + 0.3;
const left = new THREE.Mesh(facetWall(BACK, wallH, 41), M.wall);
left.rotation.y = Math.PI / 2;            // local x (length) → world -z … flip so it runs 0..BACK
left.position.set(-HALF_W, -0.3, BACK);
scene.add(left);
const right = new THREE.Mesh(facetWall(BACK, wallH, 77), M.wall);
right.rotation.y = -Math.PI / 2;
right.position.set(HALF_W, -0.3, 0);
scene.add(right);

// screen wall, masking, screen
box(HALF_W * 2, wallH, 0.2, M.black, 0, wallH / 2 - 0.3, -0.1);
const screen = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), M.screen);
screen.position.set(0, SCREEN.y, SCREEN.z);
scene.add(screen);
box(SCREEN.w + 0.8, 0.4, 0.3, M.black, 0, SCREEN.y + SCREEN.h / 2 + 0.2, SCREEN.z);
box(SCREEN.w + 0.8, 0.4, 0.3, M.black, 0, SCREEN.y - SCREEN.h / 2 - 0.2, SCREEN.z);

// back wall with the projection window
const back = box(HALF_W * 2, wallH, 0.2, M.black, 0, wallH / 2 - 0.3, BACK + 0.1);
hide.back.push(back);
const port = box(1.0, 0.5, 0.05, new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.6, 1.8), toneMapped: false }), 0, 7.3, BACK - 0.02);
hide.back.push(port);

// ceiling, stars, gold coves
const ceiling = box(HALF_W * 2, 0.2, BACK, M.ceiling, 0, CEIL + 0.1, BACK / 2);
hide.ceiling.push(ceiling);
{
  const r = mulberry32(9);
  const n = 700, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { p[i * 3] = (r() * 2 - 1) * (HALF_W - 0.4); p[i * 3 + 1] = CEIL - 0.02; p[i * 3 + 2] = 0.6 + r() * (BACK - 1.2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const stars = new THREE.Points(g, new THREE.PointsMaterial({ color: new THREE.Color(2.2, 2.2, 2.6), size: 0.045, toneMapped: false }));
  scene.add(stars); hide.ceiling.push(stars);
  for (const s of [-1, 1]) {
    hide.ceiling.push(box(0.06, 0.04, BACK - 0.6, M.gold, s * (HALF_W - 0.35), CEIL - 0.05, BACK / 2));
  }
  hide.ceiling.push(box(HALF_W * 2 - 0.7, 0.04, 0.06, M.gold, 0, CEIL - 0.05, 0.6));
}
// slanted gold lines on the side walls
for (const s of [-1, 1]) {
  for (let k = 0; k < 4; k++) {
    const z0 = 2.5 + k * 3.6;
    const len = 3.4;
    const strip = box(0.03, 0.035, len, M.gold, s * (HALF_W - 0.14), 0, 0);
    strip.position.set(s * (HALF_W - 0.14), 6.6 - k * 0.55, z0 + len / 2);
    strip.rotation.x = 0.33;
  }
  box(0.03, 0.035, BACK - 1, M.gold, s * (HALF_W - 0.14), 3.05, BACK / 2 + 0.3).rotation.x = -0.1;
  // exit signs
  box(0.5, 0.22, 0.05, M.exit, s * (HALF_W - 1.1), 2.7, 0.06);
  box(0.5, 0.22, 0.05, M.exit, s * (HALF_W - 1.1), LAST.y + 2.5, BACK - 0.03);
}
// step lights along the aisles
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
const sky = new THREE.HemisphereLight('#6a5a4e', '#0a0806', 0.35);
scene.add(sky);
const screenLight = new THREE.RectAreaLight('#f2a676', 5.5, SCREEN.w, SCREEN.h);
screenLight.position.set(0, SCREEN.y, SCREEN.z + 0.05);
screenLight.lookAt(0, SCREEN.y, 10);
scene.add(screenLight);
for (const s of [-1, 1]) for (const z of [3, 9, 15]) {
  const l = new THREE.PointLight('#ffae5c', 0.9, 8, 2);
  LAMPS.push(l);
  l.position.set(s * (HALF_W - 0.6), CEIL - 0.6, z);
  scene.add(l);
}
// soft reflections on the leather: a dark room with the screen's colour in front
{
  const env = new THREE.Scene();
  env.background = new THREE.Color('#050507');
  const p = new THREE.Mesh(new THREE.PlaneGeometry(16, 7), new THREE.MeshBasicMaterial({ color: new THREE.Color('#f0a070').multiplyScalar(1.6) }));
  p.position.set(0, 1, -8); env.add(p);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(env, 0.04).texture;
  scene.environmentIntensity = 0.55;
}

// ---------- seats ----------
const SEATS = [];
HALL.rows.forEach((r, ri) => r.seats.forEach((s) => {
  SEATS.push({ ...s, row: r.letter, rowIndex: ri, x: colX(s.col), y: r.y, z: r.z });
}));
document.getElementById('seat-total').textContent = SEATS.length;

const body = mergeGeometries([
  new RoundedBoxGeometry(0.54, 0.15, 0.52, 2, 0.06).translate(0, 0.47, -0.04),               // cushion
  new RoundedBoxGeometry(0.54, 0.78, 0.13, 2, 0.06).rotateX(-0.17).translate(0, 0.9, 0.25),   // backrest
]);
const frame = mergeGeometries([
  new RoundedBoxGeometry(0.07, 0.1, 0.56, 1, 0.03).translate(-0.31, 0.68, 0.02),
  new RoundedBoxGeometry(0.07, 0.1, 0.56, 1, 0.03).translate(0.31, 0.68, 0.02),
  new THREE.BoxGeometry(0.05, 0.62, 0.42).toNonIndexed().translate(-0.31, 0.33, 0.04),
  new THREE.BoxGeometry(0.05, 0.62, 0.42).toNonIndexed().translate(0.31, 0.33, 0.04),
]);
const bodies = new THREE.InstancedMesh(body, M.leather, SEATS.length);
const frames = new THREE.InstancedMesh(frame, M.frame, SEATS.length);
{
  const o = new THREE.Object3D();
  SEATS.forEach((s, i) => {
    o.position.set(s.x, s.y, s.z);
    o.rotation.set(0, Math.atan2(s.x, s.z) * 0.35, 0);
    o.updateMatrix();
    bodies.setMatrixAt(i, o.matrix);
    frames.setMatrixAt(i, o.matrix);
  });
}
scene.add(bodies, frames);

const picked = new Set();
let hover = -1, current = -1;
function paint() {
  SEATS.forEach((s, i) => {
    let c = s.status === 'taken' ? SEAT_COLOR.taken : SEAT_COLOR.free;
    if (picked.has(i)) c = SEAT_COLOR.picked;
    if (i === hover && s.status !== 'taken' && !picked.has(i)) c = SEAT_COLOR.hover;
    if (i === current && mode === 'seat') c = picked.has(i) ? SEAT_COLOR.picked : SEAT_COLOR.current;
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
const look = { yaw: 0, pitch: 0 };
const target = new THREE.Vector3();
const VIEWS = {
  hall: { pos: new THREE.Vector3(0, 13.5, 26), target: new THREE.Vector3(0, 1.2, 8.2), fov: 40 },
  top: { pos: new THREE.Vector3(0, 31, 8.7), target: new THREE.Vector3(0, 0, 8.6), fov: 40 },
};
let anim = null;
let dirty = true;                 // draw the next frame (set by anything that changes the picture)
const redraw = () => { dirty = true; };

function seatEye(i) {
  const s = SEATS[i];
  return new THREE.Vector3(s.x, s.y + EYE, s.z + 0.06);
}
function seatTarget(i) {
  const s = SEATS[i];
  const drop = REAL.CAMERA ? REAL.CAMERA.aimDrop : 0.15;
  return new THREE.Vector3(s.x * 0.12, SCREEN.y - drop, SCREEN.z);
}

function flyTo(pos, tgt, fov, dur = 1.6, done) {
  anim = { p0: camera.position.clone(), p1: pos.clone(), t0: target.clone(), t1: tgt.clone(), f0: camera.fov, f1: fov, start: performance.now(), dur: dur * 1000, done };
  controls.enabled = false;
}

function showHall(view = 'hall') {
  clearTimeout(showSeat.t);
  real.hide();
  mode = 'hall';
  current = -1;
  document.body.classList.remove('in-seat');
  bar.hidden = true;
  paint();
  const v = { ...VIEWS[view] };
  if (camera.aspect < 0.8) v.fov = view === 'top' ? 62 : 58;   // portrait phones: see the whole hall
  flyTo(v.pos, v.target, v.fov, 1.6, () => { controls.target.copy(v.target); controls.enabled = true; });
  setViewButtons(view);
}

function showSeat(i) {
  if (i < 0) return;
  mode = 'seat';
  current = i;
  look.yaw = 0; look.pitch = 0;
  document.body.classList.add('in-seat');
  updateBar();
  paint();
  const eye = seatEye(i);
  const far = camera.position.distanceTo(eye) > 6;
  // same width of view as the renders (about 69° across) on any screen shape,
  // so the render lines up with the 3D when it fades in
  const across = REAL.CAMERA ? REAL.CAMERA.hfov / 2 : 32;
  const fit = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(across)) / camera.aspect));
  real.hide();
  const id = SEATS[i].id;
  real.load(id);
  // transition: the camera flies in, and for the last part of the flight the
  // render fades in over it and settles with a slight zoom, so the flight and
  // the real view read as one move
  const dur = far ? 2.0 : 0.9;
  flyTo(eye, seatTarget(i), THREE.MathUtils.clamp(fit, 40, 118), dur);
  clearTimeout(showSeat.t);
  showSeat.t = setTimeout(() => real.show(id), dur * 1000 * (far ? 0.7 : 0.45));
  real.preloadNeighbours(i);
  setViewButtons(null);
}

function bestSeat() {
  const row = HALL.rows[5];
  const mid = (HALL.width + 1) / 2;
  let best = -1, d = 1e9;
  SEATS.forEach((s, i) => { const k = Math.abs(s.col - mid) + (s.status === 'taken' ? 100 : 0) + Math.abs(s.rowIndex - 5) * 1.5; if (k < d) { d = k; best = i; } });
  return best;
}

function setViewButtons(view) {
  document.getElementById('btn-hall').classList.toggle('on', view === 'hall');
  document.getElementById('btn-top').classList.toggle('on', view === 'top');
}

// ---------- rendered views ----------
// The 3D flies to the seat at once; the render's tiny preview (inlined) shows the
// moment the flight ends and the sharp WebP fades in over it as soon as it has loaded,
// usually during the flight. Neighbouring seats and hovered seats preload.
const real = (() => {
  const box = document.getElementById('real');
  const lq = box.querySelector('.real-lq'), hd = box.querySelector('.real-hd'), bg = box.querySelector('.real-bg');
  const btn3d = document.getElementById('btn-3d'), btnReal = document.getElementById('btn-real');
  const cache = new Map();
  let showing = null, covering = false, coverT = 0;
  const has = (id) => !!REAL.VIEWS[id];
  const width = () => (innerWidth * Math.min(devicePixelRatio, 2) > 1400 ? 1920 : 1280);
  const url = (id) => `views/${id}-${width()}.webp`;
  function load(id) {
    if (!has(id) || cache.has(id)) return cache.get(id);
    const img = new Image();
    img.decoding = 'async';
    const p = new Promise((ok) => { img.onload = () => img.decode().catch(() => {}).then(ok); img.onerror = ok; });
    img.src = url(id);
    cache.set(id, p);
    return p;
  }
  function show(id) {
    btnReal.hidden = !has(id); btn3d.hidden = true;
    if (!has(id) || current < 0 || SEATS[current].id !== id) return;
    showing = id;
    lq.src = bg.src = REAL.VIEWS[id].lq;
    hd.classList.remove('in'); hd.removeAttribute('src');
    box.hidden = false;
    requestAnimationFrame(() => box.classList.add('in'));
    clearTimeout(coverT); coverT = setTimeout(() => { covering = showing === id; }, 900);
    btnReal.hidden = true; btn3d.hidden = false;
    const t0 = performance.now();
    load(id).then(() => {
      if (showing !== id) return;
      hd.src = url(id);
      hd.classList.add('in');
      window.__realTiming = { id, ms: Math.round(performance.now() - t0) };
    });
  }
  function hide() {
    showing = null; covering = false; clearTimeout(coverT); box.classList.remove('in'); box.hidden = true; dirty = true;
    btn3d.hidden = true; btnReal.hidden = !(current >= 0 && has(SEATS[current].id));
  }
  function preloadNeighbours(i) {
    const s = SEATS[i];
    for (const d of [-1, 1]) {
      const j = SEATS.findIndex((t) => t.row === s.row && t.number === s.number + d);
      if (j >= 0) setTimeout(() => load(SEATS[j].id), 400);
    }
  }
  btn3d.onclick = () => hide();
  btnReal.onclick = () => { if (current >= 0) show(SEATS[current].id); };
  // once the picture fully covers the page the 3D stops drawing (saves battery on phones)
  return { has, load, show, hide, preloadNeighbours, get on() { return !!showing; }, get covering() { return covering; } };
})();
const RENDERED = Object.keys(REAL.VIEWS);
if (RENDERED.length) document.getElementById('hint').textContent = 'Click any seat to see the screen from it · rendered views so far: ' + RENDERED.join(', ');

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
  camera.updateProjectionMatrix();
  dirty = true;
}
addEventListener('resize', resize);

// Watch how long frames take while things move; if the device can't keep up,
// step down a tier (fewer pixels, no ceiling lamps, then no glow). Uses the
// gap between drawn frames, which includes the GPU time the browser waits on.
const perf = { last: 0, gaps: [] };
function adapt(cpuMs, now) {
  if (!anim) { perf.last = 0; return; }               // only judge continuous motion
  const gap = perf.last ? now - perf.last : 0;
  perf.last = now;
  if (!gap) return;
  perf.gaps.push(gap);
  if (perf.gaps.length < 9) return;
  const avg = perf.gaps.sort((a, b) => a - b)[4];      // median of 9
  perf.gaps = [];
  window.__perf = { tier: TIERS[tier].name, avgMs: Math.round(avg) };
  if (avg > 28 && tier < TIERS.length - 1) setTier(tier + 1);
}function setTier(t) {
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

function frameLoop(now) {
  if (anim) {
    const k = Math.min(1, (now - anim.start) / anim.dur);
    const e = ease(k);
    camera.position.lerpVectors(anim.p0, anim.p1, e);
    // arc a little upwards on long flights so the camera doesn't clip the rows
    camera.position.y += Math.sin(Math.PI * e) * Math.min(3, anim.p0.distanceTo(anim.p1) * 0.12);
    target.lerpVectors(anim.t0, anim.t1, e);
    camera.fov = THREE.MathUtils.lerp(anim.f0, anim.f1, e);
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
  if (anim) dirty = true;
  if (dirty && (!real.covering || anim)) {
    const t0 = performance.now();
    composer.render();
    adapt(performance.now() - t0, now);
    dirty = false;
  }
  requestAnimationFrame(frameLoop);
}

// start above the hall, then glide down to the hall view
camera.position.copy(VIEWS.top.pos);
target.copy(VIEWS.top.target);
camera.lookAt(target);
paint();
requestAnimationFrame(frameLoop);
setTimeout(() => {
  document.getElementById('loading').classList.add('done');
  showHall('hall');
}, 350);

window.__cinema = { HALL, SEATS, showSeat, showHall, bestSeat, real, RENDERED, setTier, get tier() { return TIERS[tier].name; }, get mode() { return mode; }, get busy() { return !!anim; }, camera };

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
