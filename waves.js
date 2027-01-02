// No { desynchronized: true }: on Android it puts the canvas on an overlay where the CSS glow filter can't apply, leaving the ASCII blank.
const canvas = document.getElementById('bg'), ctx = canvas.getContext('2d');
const plots = document.getElementById('plots'), pctx = plots.getContext('2d');
const RAMP = ' .,:-=+*#%@', FONT = '14px monospace', CH = 16;
let M = 48, small = false; // M: edge plot band width, slimmer on phones (small)
// Wave simulation: G px per cell, PAD absorbing cells beyond each window edge, Courant number 0.5, wavelength 105 px at red.
const G = 3, PAD = 30, S2 = 0.25, RED_CELLS = 35, STEPS_PER_SEC = 60, WARMUP = 600; // RED_CELLS: wavelength at red, in cells
const ABS_R = 12, ABS_MAX = 0.2; // heading absorber: loss ramps up over ABS_R cells to ABS_MAX inside the glyphs (tested: ~7% reflected vs 76% for a solid wall)
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
let W, H, simW = 0, simH = 0, CW, cols, rows, X0, Y0, last = 0, glowCss = '', h1Css = '';
let NX, NY, u, prev, glyph, edgeLoss, absProfile, absMult = 1, loss, phase = 0, stepAcc = 0, warm = 0, gain = 1e-6;
const MIRROR_R = 20; // px radius of the reflective disc under the pointer
const OFF = -1e4, cursor = { x: OFF, y: OFF }, target = { ...cursor }; // disc eases toward the pointer; parked off-screen until it appears
const a = { x: Math.random() * innerWidth, y: Math.random() * innerHeight }; // fixed source, random spot
const b = { x: Math.random() * innerWidth, y: Math.random() * innerHeight }; // random start, moved by clicks

function resize() {
  const d = devicePixelRatio || 1, da = Math.min(d, 2); // da: the ASCII is soft and glowing, so above 2x it only costs the phone work
  W = canvas.clientWidth; H = canvas.clientHeight; // the canvas's CSS size: the visible screen (100dvh)
  small = W < 600; M = small ? 28 : 48;
  canvas.width = W * da; canvas.height = H * da; plots.width = W * d; plots.height = H * d;
  ctx.setTransform(da, 0, 0, da, 0, 0); pctx.setTransform(d, 0, 0, d, 0, 0);
  ctx.font = FONT; ctx.textBaseline = 'top';
  CW = ctx.measureText('M').width;
  cols = Math.floor((W - 2 * M) / CW); rows = Math.floor((H - 2 * M) / CH);
  X0 = (W - cols * CW) / 2; Y0 = (H - rows * CH) / 2; // ASCII grid is centred, leaving a border band >= M for the plots
  // A phone's toolbars changing only the height keep the running waves: the grid is sized for the tallest the screen gets.
  if (!u || W !== simW || H > simH) initSim(); else buildWalls(); // !u: a page loaded at zero size still needs a grid
  stepAcc = 1; // resizing blanked the canvases, so the next frame must draw
}

// Tallest the visible screen gets (toolbars hidden), measured with a 100lvh probe; falls back to the current height.
function largestHeight() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;height:100lvh;visibility:hidden';
  document.body.appendChild(probe);
  const h = probe.clientHeight; probe.remove();
  return Math.max(H, h || 0);
}

function initSim() {
  simW = W; simH = largestHeight();
  NX = Math.ceil(simW / G) + 2 * PAD; NY = Math.ceil(simH / G) + 2 * PAD;
  u = new Float32Array(NX * NY); prev = new Float32Array(NX * NY); edgeLoss = new Float32Array(NX * NY);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const d = Math.min(i, j, NX - 1 - i, NY - 1 - j); // sponge layer, entirely outside the window, soaks up outgoing waves
    edgeLoss[j * NX + i] = d < PAD ? 0.3 * ((PAD - d) / PAD) ** 2 : 0;
  }
  buildWalls();
  phase = 0; warm = WARMUP;
}

// Rasterises the heading (glyphs and underline) into the grid, then makes it an absorber: it blocks waves (shadow) without reflecting them.
function buildWalls() {
  const h1 = document.querySelector('h1'), cs = getComputedStyle(h1), range = document.createRange();
  range.selectNodeContents(h1);
  const r = range.getBoundingClientRect(), fs = parseFloat(cs.fontSize);
  const off = document.createElement('canvas'); off.width = NX; off.height = NY;
  const o = off.getContext('2d', { willReadFrequently: true });
  o.setTransform(1 / G, 0, 0, 1 / G, PAD, PAD);
  o.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const m = o.measureText(h1.textContent);
  const baseline = r.top + (r.height - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent;
  o.fillText(h1.textContent, r.left, baseline);
  o.fillRect(r.left, baseline + 0.12 * fs, r.width, Math.max(G, fs / 16)); // underline, matching text-underline-offset
  const px = o.getImageData(0, 0, NX, NY).data;
  glyph = new Uint8Array(NX * NY);
  for (let k = 0; k < glyph.length; k++) glyph[k] = px[4 * k + 3] > 100;
  applyAbsorber(ABS_R, ABS_MAX);
}

// A hard edge reflects even when lossy, so loss rises gradually from ABS_R cells outside the glyphs to `max` inside them.
function applyAbsorber(R, max) {
  const dist = new Float32Array(NX * NY).fill(Infinity);
  for (let k = 0; k < glyph.length; k++) {
    if (!glyph[k]) continue;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const d = Math.hypot(dx, dy), k2 = k + dy * NX + dx;
      if (d <= R && k2 >= 0 && k2 < dist.length && d < dist[k2]) dist[k2] = d;
    }
  }
  absProfile = new Float32Array(NX * NY);
  for (let k = 0; k < absProfile.length; k++) if (dist[k] <= R) absProfile[k] = max * (1 - dist[k] / (R + 1)) ** 2;
  setAbsorber(absMult);
}

// m = 1: the heading absorbs fully; m = 0: it is transparent (X-rays go straight through it).
function setAbsorber(m) {
  absMult = m;
  loss = new Float32Array(NX * NY);
  for (let k = 0; k < loss.length; k++) loss[k] = edgeLoss[k] + m * absProfile[k];
}

// Holds the field at zero on a disc around p: a hard (reflecting) obstacle that moves with the pointer.
function mirror(p) {
  const gx = p.x / G + PAD - 0.5, gy = p.y / G + PAD - 0.5, r = MIRROR_R / G;
  for (let j = Math.max(1, Math.ceil(gy - r)); j <= Math.min(NY - 2, gy + r); j++) {
    for (let i = Math.max(1, Math.ceil(gx - r)); i <= Math.min(NX - 2, gx + r); i++) {
      if ((i - gx) ** 2 + (j - gy) ** 2 <= r * r) u[j * NX + i] = prev[j * NX + i] = 0;
    }
  }
}

// Position on the spectrum, as log10(wavelength in nm): 0.01 nm (hard X-ray) to 10 m (radio). Starts at a random visible colour.
const LOG_MIN = -2, LOG_MAX = 10, LOG_VIOLET = Math.log10(400), LOG_RED = Math.log10(700);
let logNm = Math.log10(400 + Math.random() * 300), dir = 0, sp; // dir: -1 sweeping shorter, +1 longer, 0 still

// Band, colour and effect depth d (0 at the band's edge nearest visible, 1 at the far end) for the current wavelength.
// Visible maps 700 to 400 nm onto hue 0 to 270; the other bands continue the colour without jumps.
function spectrum() {
  const L = logNm, nm = 10 ** L;
  if (L < 1) { const d = (1 - L) / 3; return { nm, band: 'X-ray', d, h: 270 - 75 * d, s: 100 - 30 * d, l: 75 + 5 * d }; }
  if (L < LOG_VIOLET) { const d = (LOG_VIOLET - L) / (LOG_VIOLET - 1); return { nm, band: 'ultraviolet', d, h: 270, s: 100, l: 60 + 15 * d }; }
  if (L <= LOG_RED) return { nm, band: 'visible', d: 0, h: (700 - nm) / 300 * 270, s: 100, l: 60 };
  if (L < 6) { const d = (L - LOG_RED) / (6 - LOG_RED); return { nm, band: 'infrared', d, h: 0, s: 100, l: 60 - 15 * d }; }
  const d = (L - 6) / 4; return { nm, band: L < 9 ? 'microwave' : 'radio', d, h: 0, s: 100 * (1 - d), l: 45 + 25 * d };
}

// Simulated wavelength in cells: proportional to the real one across visible light (105 px at red, 60 px at violet),
// then compressed outside it so it stays resolvable on the grid (>= 30 px) and fits on screen (<= 450 px).
const simCells = nm => nm < 400 ? Math.max(10, 20 * (nm / 400) ** 0.25) : nm <= 700 ? RED_CELLS * nm / 700 : Math.min(150, RED_CELLS * (nm / 700) ** 0.2);

// Wavelength with a sensible unit, 3 significant figures.
function formatWavelength(nm) {
  const [v, unit] = nm < 1 ? [nm * 1e3, 'pm'] : nm < 1e3 ? [nm, 'nm'] : nm < 1e6 ? [nm / 1e3, 'µm'] : nm < 1e9 ? [nm / 1e6, 'mm'] : [nm / 1e9, 'm'];
  return `${Number(v.toPrecision(3))} ${unit}`;
}

// A ripple from an element: a Gaussian bump as wide as it, released from rest, so a ring runs outward.
// Its height is `strength` times the display gain, so it reads the same whatever the waves are doing.
function pulse(el, strength) {
  const r = el.getBoundingClientRect(), gx = (r.left + r.width / 2) / G + PAD - 0.5, gy = (r.top + r.height / 2) / G + PAD - 0.5;
  const sx = Math.max(10, r.width / G / 2), sy = 10, A = strength * gain; // at least 30 px wide, or averaging over a character washes the ring out
  for (let j = Math.max(1, Math.floor(gy - 3 * sy)); j <= Math.min(NY - 2, gy + 3 * sy); j++) {
    for (let i = Math.max(1, Math.floor(gx - 3 * sx)); i <= Math.min(NX - 2, gx + 3 * sx); i++) {
      const v = A * Math.exp(-(((i - gx) / sx) ** 2 + ((j - gy) / sy) ** 2) / 2), k = j * NX + i;
      u[k] += v; prev[k] += v;
    }
  }
}

// Adds a source's drive to the grid, spread over the 4 nearest cells so a moving source glides instead of hopping.
function deposit(p, v) {
  const gx = p.x / G + PAD - 0.5, gy = p.y / G + PAD - 0.5, i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
  if (i < 1 || j < 1 || i > NX - 3 || j > NY - 3) return;
  const k = j * NX + i;
  u[k] += v * (1 - fx) * (1 - fy); u[k + 1] += v * fx * (1 - fy); u[k + NX] += v * (1 - fx) * fy; u[k + NX + 1] += v * fx * fy;
}

// One leapfrog step of the damped 2D wave equation u_tt + sigma u_t = c^2 laplacian(u); loss = sigma dt / 2 per cell.
// (Scaling the whole update instead would add a restoring force, and that reflects waves like a wall.)
function step() {
  const U = u, P = prev, L = loss, N = NX; // locals, and values carried along the row, make this hot loop about 25% faster
  for (let j = 1; j < NY - 1; j++) {
    let k = j * N + 1, left = U[k - 1], c = U[k];
    for (const end = j * N + N - 1; k < end; k++) {
      const right = U[k + 1], l = L[k], p = P[k];
      const next = c - p + S2 * (left + right + U[k - N] + U[k + N]); // 2c - 4 S2 c = c, as S2 = 1/4
      P[k] = l === 0 ? next : (next + l * p) / (1 + l);
      left = c; c = right;
    }
  }
  [u, prev] = [prev, u];
  mirror(cursor);
  const drive = Math.sin(phase);
  phase += 2 * Math.PI * 0.5 / simCells(10 ** logNm); // accumulated, so a wavelength change bends the phase instead of jumping it
  deposit(a, drive); deposit(b, drive);
}

// Rescales the display to the field's RMS over the window, so it reads well whatever the overall amplitude.
function updateGain() {
  let sum = 0, n = 0;
  for (let j = PAD; j < NY - PAD; j += 3) for (let k = j * NX + PAD, end = j * NX + NX - PAD; k < end; k += 3) { sum += u[k] * u[k]; n++; }
  gain += (1.5 * Math.sqrt(sum / (n || 1)) - gain) * 0.05;
  gain = Math.max(gain, 1e-6);
}

// Displayed brightness in [0, 1] from the live field, averaged over a character-sized box centred on (x, y) so nothing aliases:
// crests are bright, troughs dark, and still water (the heading, its shadow, nodal lines) a steady dim ','.
// It picks each ASCII character and is exactly what the edge plots draw.
function levelAt(x, y) {
  const i0 = Math.round((x - CW / 2) / G) + PAD, i1 = Math.round((x + CW / 2) / G) + PAD;
  const j0 = Math.round((y - CH / 2) / G) + PAD, j1 = Math.round((y + CH / 2) / G) + PAD;
  let sum = 0;
  for (let j = j0; j < j1; j++) for (let k = j * NX + i0, end = j * NX + i1; k < end; k++) sum += u[k];
  return ((Math.tanh(sum / ((i1 - i0) * (j1 - j0)) / gain) + 1) / 2) ** 2;
}

// Plots the brightness along one edge, matplotlib '-o' style: a marker at each character cell (every `step` px from `from`),
// showing exactly the value that cell displays, joined by straight segments. at(s) is the sampled point,
// place(s, v) where v in [-1, 1] is drawn (-1 = dark, inner side).
function edgePlot(from, to, step, at, place) {
  const path = new Path2D(), dots = new Path2D();
  for (let k = 0, n = Math.round((to - from) / step); k <= n; k++) {
    const s = from + k * step, [x, y] = at(s), [px, py] = place(s, 2 * levelAt(x, y) - 1);
    path[k ? 'lineTo' : 'moveTo'](px, py);
    const r = small ? 1.6 : 4; // markersize 6 pt = 8 px; smaller on phones
    dots.moveTo(px + r, py); dots.arc(px, py, r, 0, 2 * Math.PI);
  }
  pctx.strokeStyle = pctx.fillStyle = `hsl(${sp.h}, ${sp.s}%, ${sp.l + 5}%)`;
  pctx.lineWidth = small ? 0.8 : 2; pctx.lineJoin = 'round'; // linewidth 1.5 pt = 2 px
  pctx.stroke(path);
  pctx.fill(dots);
}

// Journal-style axes box around the ASCII area: thin frame, ticks pointing inward on all four sides,
// aligned with the plot markers (major every 10 characters, minor every 2).
function axesBox() {
  const x0 = X0, x1 = X0 + cols * CW, y0 = Y0, y1 = Y0 + rows * CH, box = new Path2D(), ticks = new Path2D();
  box.rect(x0, y0, x1 - x0, y1 - y0);
  for (let i = 0; i < cols; i += 2) {
    const x = X0 + (i + 0.5) * CW, len = (i % 10 ? 5 : 10) * (small ? 0.6 : 1);
    ticks.moveTo(x, y0); ticks.lineTo(x, y0 + len); ticks.moveTo(x, y1); ticks.lineTo(x, y1 - len);
  }
  for (let j = 0; j < rows; j += 2) {
    const y = Y0 + (j + 0.5) * CH, len = (j % 10 ? 5 : 10) * (small ? 0.6 : 1);
    ticks.moveTo(x0, y); ticks.lineTo(x0 + len, y); ticks.moveTo(x1, y); ticks.lineTo(x1 - len, y);
  }
  pctx.strokeStyle = '#ededed';
  pctx.lineWidth = small ? 0.75 : 2; pctx.stroke(ticks);
  pctx.lineWidth = small ? 1.25 : 4; pctx.lineJoin = 'miter'; pctx.stroke(box);
}

function render() {
  sp = spectrum();
  updateGain();
  const { band, d } = sp, t = performance.now();
  if (band === 'X-ray' && Math.abs(1 - d - absMult) > 0.02) setAbsorber(1 - d); // X-rays pass through the heading
  else if (band !== 'X-ray' && absMult !== 1) setAbsorber(1);
  styleHeading(band, d);
  ctx.clearRect(0, 0, W, H); pctx.clearRect(0, 0, W, H);
  ctx.font = FONT; ctx.textBaseline = 'top';
  // Classic comma syntax throughout: some Android browsers ignore the newer space syntax in a canvas and draw black instead.
  const strong = `hsla(${sp.h}, ${sp.s}%, ${sp.l}%, 0.4)`, faint = `hsla(${sp.h}, ${sp.s}%, ${sp.l}%, 0.15)`;
  const glow = `drop-shadow(0 0 4px hsl(${sp.h}, ${sp.s}%, ${sp.l - 5}%))`;
  if (glow !== glowCss) { // neon glow as one GPU filter: per-glyph shadowBlur cost ~4 ms a frame
    canvas.style.filter = glowCss = glow;
    document.documentElement.style.setProperty('--glow', `hsl(${sp.h}, ${sp.s}%, ${sp.l}%)`); // the name's hover glow follows the wave colour
  }
  const noise = band === 'microwave' || band === 'radio' ? 0.35 * d : 0, sparks = band === 'X-ray' ? 0.03 * d : 0;
  for (let j = 0; j < rows; j++) {
    let line = '', dots = ''; // dot-like characters (. , :) go in their own, fainter string
    const y = Y0 + j * CH;
    for (let i = 0; i < cols; i++) {
      const I = levelAt(X0 + (i + 0.5) * CW, y + CH / 2); // sample at the cell centre
      // Visual-only effects (the plots stay exact): radio static, and single bright X-ray photon hits.
      const ch = Math.random() < noise ? RAMP[Math.floor(Math.random() * RAMP.length)]
        : Math.random() < sparks ? '@' : RAMP[Math.min(RAMP.length - 1, Math.floor(I * RAMP.length))];
      const dot = ch === '.' || ch === ',' || ch === ':';
      line += dot ? ' ' : ch; dots += dot ? ch : ' ';
    }
    const shimmer = band === 'infrared' ? 4 * d * Math.sin(t * 0.005 + j * 0.8) : 0; // heat haze
    ctx.fillStyle = strong; ctx.fillText(line, X0 + shimmer, y);
    ctx.fillStyle = faint; ctx.fillText(dots, X0 + shimmer, y);
  }
  // Each plot traces the brightness along the centre line of the outermost row or column it borders; bright points outward.
  const x1 = X0 + CW / 2, x2 = X0 + (cols - 0.5) * CW, y1 = Y0 + CH / 2, y2 = Y0 + (rows - 0.5) * CH;
  const amp = Math.min(X0, Y0) / 2 - (small ? 4 : 6);
  edgePlot(x1, x2, CW, s => [s, y1], (s, v) => [s, Y0 / 2 - v * amp]);
  edgePlot(x1, x2, CW, s => [s, y2], (s, v) => [s, H - Y0 / 2 + v * amp]);
  edgePlot(y1, y2, CH, s => [x1, s], (s, v) => [X0 / 2 - v * amp, s]);
  edgePlot(y1, y2, CH, s => [x2, s], (s, v) => [W - X0 / 2 + v * amp, s]);
  axesBox();
  // Typeset like a journal figure: italic λ, upright value and unit, in STIX Two (Times-like, has Greek; Saira has none).
  pctx.textBaseline = 'top'; pctx.fillStyle = '#ededed';
  const fs = small ? 12 : 16, inset = small ? 8 : 16;
  pctx.font = `italic ${fs}px "STIX Two Text", serif`; pctx.fillText('λ', X0 + inset, Y0 + inset - 2);
  const lw = pctx.measureText('λ').width;
  pctx.font = `${fs}px "STIX Two Text", serif`; pctx.fillText(` = ${formatWavelength(sp.nm)}`, X0 + inset + lw, Y0 + inset - 2);
}

// UV makes the heading fluoresce; X-rays fade it toward see-through.
function styleHeading(band, d) {
  const glow = band === 'ultraviolet' ? d : band === 'X-ray' ? 1 : 0;
  const css = glow ? `text-shadow: 0 0 ${2 + 6 * glow}px hsl(275, 100%, 80%), 0 0 ${4 + 16 * glow}px hsl(275, 100%, 65%);` +
    (band === 'X-ray' ? ` opacity: ${1 - 0.75 * d};` : '') : '';
  if (css !== h1Css) document.querySelector('h1').style.cssText = h1Css = css;
}

// Sound, created on the first press (browsers only allow audio after a user gesture).
let audio, staticGain, clickGain, clickBuf, muted = false;
function startAudio() {
  if (audio) return audio.resume();
  audio = new AudioContext();
  const sr = audio.sampleRate, noise = audio.createBuffer(1, 2 * sr, sr), n = noise.getChannelData(0);
  for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1;
  const src = audio.createBufferSource(), tune = audio.createBiquadFilter();
  src.buffer = noise; src.loop = true;
  tune.type = 'bandpass'; tune.frequency.value = 2000; tune.Q.value = 0.4; // AM-radio-ish hiss
  staticGain = audio.createGain(); staticGain.gain.value = 0;
  src.connect(tune).connect(staticGain).connect(audio.destination); src.start();
  clickBuf = audio.createBuffer(1, Math.round(0.004 * sr), sr); // 4 ms sharp tick
  const c = clickBuf.getChannelData(0);
  for (let i = 0; i < c.length; i++) c[i] = (Math.random() * 2 - 1) * Math.exp(-i / (c.length / 6));
  clickGain = audio.createGain(); clickGain.gain.value = 0.5; clickGain.connect(audio.destination);
}

// Static rises through microwave and radio; X-rays make Geiger-counter clicks at random (Poisson) times, faster when harder.
function updateAudio(band, d, dt) {
  if (!audio) return;
  const radio = !muted && (band === 'microwave' || band === 'radio');
  staticGain.gain.setTargetAtTime(radio ? 0.06 + 0.14 * d : 0, audio.currentTime, 0.05);
  if (muted || band !== 'X-ray') return;
  const rate = 3 + 60 * d; // clicks per second
  for (let t = -Math.log(Math.random()) / rate; t < dt / 1000; t -= Math.log(Math.random()) / rate) {
    const tick = audio.createBufferSource();
    tick.buffer = clickBuf; tick.connect(clickGain); tick.start(audio.currentTime + 0.02 + t);
  }
}

function frame(t) {
  const dt = Math.min(t - last, 100); last = t;
  if (dir) { // slow through visible light (about 7 s red to violet), fast through the much wider invisible bands
    const visible = logNm >= LOG_VIOLET && logNm <= LOG_RED;
    logNm = Math.min(LOG_MAX, Math.max(LOG_MIN, logNm + dir * (visible ? 0.036 : 0.6) * dt / 1000));
  }
  const ease = 1 - Math.exp(-dt / 35); // 35 ms time constant: smooth, but still close behind the cursor
  cursor.x += (target.x - cursor.x) * ease; cursor.y += (target.y - cursor.y) * ease;
  stepAcc += dt * STEPS_PER_SEC / 1000;
  let n = Math.round(stepAcc); stepAcc -= n; // rounding keeps a 60 Hz screen at one step a frame instead of an uneven 0 or 2
  if (warm > 0) { const extra = Math.min(warm, 40); warm -= extra; n += extra; } // fast-forward so waves fill the page on load
  if (n > 0) { while (n-- > 0) step(); render(); } // no step, nothing new to draw: 120 Hz screens do half the work
  updateAudio(sp.band, sp.d, dt);
  requestAnimationFrame(frame);
}

// Reduced motion: no animation; settle the field and show one still frame, redone after a click moves the second source.
function settle() { while (warm-- > 0) step(); for (let i = 0; i < 40; i++) updateGain(); render(); }

addEventListener('resize', () => { // phones fire resize while scrolling; skip it when the canvas size didn't change
  if (canvas.clientWidth === W && canvas.clientHeight === H) return;
  resize(); if (still) settle();
});
addEventListener('pointermove', e => {
  if (cursor.x === OFF) { cursor.x = e.clientX; cursor.y = e.clientY; } // appear in place rather than sweep in from off-screen
  target.x = e.clientX; target.y = e.clientY;
});
const park = () => { cursor.x = cursor.y = target.x = target.y = OFF; };
document.documentElement.addEventListener('pointerleave', park);
const pointers = new Set();
addEventListener('contextmenu', e => e.preventDefault()); // the right button is the "longer wavelength" control
addEventListener('pointerdown', e => {
  startAudio();
  pointers.add(e.pointerId);
  dir = e.button === 2 || pointers.size > 1 ? 1 : -1;
  if (e.button === 0 && pointers.size === 1) { b.x = e.clientX; b.y = e.clientY; if (still) { warm = WARMUP; settle(); } }
});
// Any element with data-ripple="N" sends a ripple of strength N when the pointer reaches it.
if (!still) for (const el of document.querySelectorAll('[data-ripple]')) el.addEventListener('pointerenter', () => pulse(el, +el.dataset.ripple));
for (const el of document.querySelectorAll('a, button')) el.addEventListener('pointerdown', e => e.stopPropagation()); // pressing a control is not a press on the waves
addEventListener('scrollend', buildWalls); // walls are in viewport coordinates, so follow the heading after a scroll
const muteButton = document.getElementById('mute');
muteButton.addEventListener('click', () => {
  muted = !muted; muteButton.setAttribute('aria-pressed', muted); muteButton.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
  if (audio) updateAudio(sp.band, sp.d, 0);
});
document.addEventListener('visibilitychange', () => audio && (document.hidden ? audio.suspend() : audio.resume())); // no static from a background tab
const release = e => { pointers.delete(e.pointerId); if (!pointers.size) dir = 0; };
addEventListener('pointerup', e => { release(e); if (e.pointerType !== 'mouse') park(); }); // a finger lifted leaves no mirror behind
addEventListener('pointercancel', release);
resize();
document.fonts.load('italic 16px "STIX Two Text"'); document.fonts.load('16px "STIX Two Text"'); // canvas text alone doesn't trigger a web-font download
document.fonts.ready.then(() => { buildWalls(); if (still) render(); }); // heading size changes once Saira loads
still ? settle() : requestAnimationFrame(frame);
