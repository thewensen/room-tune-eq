// Shared maths: 30 third-octave bands, Harman-style in-room target, correction and band-gain solver.
const BANDS = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
const BQ = 4.32;                                   // Q of a 1/3-octave band
const MAX_BOOST = 6, MAX_CUT = 12, BASS_BOOST = 3;   // small speakers crack when their bass is pushed

// Harman research on loudspeakers: listeners prefer a flat on-axis speaker, which in a room measures as a
// smooth downward tilt from bass to treble. Approximation: about -1 dB per octave above 1 kHz to 200 Hz,
// with a gentle extra lift in the bass.
function harmanTarget(f) {
  const tilt = -1.0 * Math.log2(f / 1000);
  const bass = 2 / (1 + Math.pow(f / 120, 2));      // +2 dB shelf-like lift below ~120 Hz
  return tilt + bass;
}
const TARGET = BANDS.map(harmanTarget);

// measured: band levels in dB (any offset). Returns { measured (normalised), correction, lowLimit, highLimit }
function computeCorrection(measuredRaw, reliable = BANDS.map(() => true)) {
  const mid = i => BANDS[i] >= 250 && BANDS[i] <= 4000;
  const idx = BANDS.map((_, i) => i);
  const meanM = avg(idx.filter(mid).map(i => measuredRaw[i]));
  const meanT = avg(idx.filter(mid).map(i => TARGET[i]));
  const m = measuredRaw.map(v => v - meanM);           // measured relative to its own midrange
  // where the speaker stops playing: below this, boosting only adds distortion
  let low = 0; while (low < BANDS.length - 1 && m[low] < -12) low++;
  let high = BANDS.length - 1; while (high > 0 && m[high] < -15) high--;
  high = Math.min(high, BANDS.indexOf(16000));
  let c = BANDS.map((f, i) => (TARGET[i] - meanT) - m[i]);
  c = c.map((v, i) => ((c[i - 1] ?? v) + 4 * v + (c[i + 1] ?? v)) / 6);   // light smoothing: rooms have fine ripples EQ shouldn't chase
  c = c.map((v, i) => {
    if (!reliable[i]) return 0;                                            // too close to background noise to trust
    if (i < low || i > high) return Math.min(0, Math.max(-MAX_CUT, v));   // outside range: cuts only
    return Math.max(-MAX_CUT, Math.min(boostCap(i, low), v));
  });
  return { measured: m, correction: c.map(v => Math.round(v * 10) / 10), lowLimit: BANDS[low], highLimit: BANDS[high] };
}
// boost limit per band: +3 dB below 300 Hz, and none in the first third of an octave above the speaker's low limit
function boostCap(i, lowIdx) {
  if (lowIdx != null && i <= lowIdx) return 0;
  return BANDS[i] < 300 ? BASS_BOOST : MAX_BOOST;
}
function avg(a) { return a.reduce((s, v) => s + v, 0) / a.length; }

// Combined dB response of biquads at the band centres (uses an OfflineAudioContext only for maths)
let _oc;
function respDb(defs) {
  _oc = _oc || new OfflineAudioContext(1, 1, 48000);
  const FR = Float32Array.from(BANDS), db = new Float32Array(BANDS.length);
  defs.forEach(([type, f, g, q]) => {
    const b = _oc.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g;
    const m = new Float32Array(BANDS.length), ph = new Float32Array(BANDS.length);
    b.getFrequencyResponse(FR, m, ph); m.forEach((v, i) => db[i] += 20 * Math.log10(Math.max(v, 1e-6)));
  });
  return db;
}
// Neighbouring bands overlap: find band gains whose summed response hits the wanted curve
function solveGains(target) {
  let g = Float32Array.from(target);
  for (let k = 0; k < 14; k++) {
    const r = respDb(BANDS.map((f, i) => ['peaking', f, g[i], BQ]));
    g = g.map((v, i) => Math.max(-MAX_CUT - 4, Math.min(MAX_BOOST + 4, v + 0.6 * (target[i] - r[i]))));
  }
  return Array.from(g);
}
// Mic calibration file (REW/miniDSP style: "freq dB" per line) → correction in dB at each band
function parseMicCal(text) { return parseMicCalAt(text, BANDS); }
function parseMicCalAt(text, freqs) {
  const pts = text.split(/\r?\n/).map(l => l.trim().split(/[\s,;]+/).map(Number)).filter(p => p.length >= 2 && isFinite(p[0]) && isFinite(p[1]) && p[0] > 0).sort((a, b) => a[0] - b[0]);
  if (pts.length < 5) return null;
  return freqs.map(f => {
    if (f <= pts[0][0]) return pts[0][1];
    if (f >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
    let i = 1; while (pts[i][0] < f) i++;
    const [f0, d0] = pts[i - 1], [f1, d1] = pts[i], t = Math.log(f / f0) / Math.log(f1 / f0);
    return d0 + (d1 - d0) * t;
  });
}
// 1/12-octave bands from 150 Hz to 3 kHz, for finding narrow resonances (boxy / honky peaks)
const FINE = Array.from({ length: 53 }, (_, k) => 150 * Math.pow(2, k / 12));
function findResonances(fineDb, reliable = FINE.map(() => true)) {
  // trend = the speaker's broad shape (±1/3 octave average); resonances stick out above it
  const trend = fineDb.map((_, i) => { const w = fineDb.slice(Math.max(0, i - 4), i + 5); return avg(w); });
  const res = fineDb.map((v, i) => v - trend[i]);
  const peaks = [];
  for (let i = 1; i < res.length - 1; i++) {
    if (!reliable[i] || res[i] < 2.5 || res[i] < res[i - 1] || res[i] < res[i + 1]) continue;
    let l = i, r = i; const half = res[i] / 2;                       // width at half height → Q
    while (l > 0 && res[l - 1] > half) l--; while (r < res.length - 1 && res[r + 1] > half) r++;
    const bw = Math.max(1, r - l + 1) / 12, k = Math.pow(2, bw);
    // sub-bin peak position from a parabola through the three points
    const d = (res[i - 1] - res[i + 1]) / (2 * (res[i - 1] - 2 * res[i] + res[i + 1]));
    const f = 150 * Math.pow(2, (i + (isFinite(d) ? d : 0)) / 12);
    peaks.push({ f: Math.round(f), g: -Math.min(8, Math.round(res[i] * 1.2 * 10) / 10), q: Math.round(Math.max(2, Math.min(10, Math.sqrt(k) / (k - 1))) * 10) / 10, h: res[i] });
  }
  peaks.sort((a, b) => b.h - a.h);
  const out = [];
  for (const p of peaks) if (out.length < 5 && out.every(o => Math.abs(Math.log2(p.f / o.f)) > 1 / 6)) out.push(p);
  return out.map(({ f, g, q }) => ({ f, g, q })).sort((a, b) => a.f - b.f);
}
// Web Audio's high/low-pass Q is in dB, not the usual linear Q: Butterworth stages 0.5412 and 1.3066 → dB
const HP_Q = [20 * Math.log10(0.5412), 20 * Math.log10(1.3066)];
const protectFreq = low => Math.round(Math.max(30, Math.min(250, low * 0.8)));   // just below the speaker's lowest useful note
const fmtHz = f => f >= 1000 ? (f / 1000) + 'k' : String(f);

// Small-speaker mode (laptops, phones): the driver stops playing below ~150 Hz and has little headroom, so we
// cut peaks, only gently boost dips (a mic right next to a laptop reads chassis effects, not real dips),
// add a mild presence lift, and lean on bass harmonics instead of boosting or protecting the bass hard.
const SMALL_LOW = 150, SMALL_BOOST = 3;
const isSmall = low => !!low && low >= SMALL_LOW;
const PRESENCE = BANDS.map(f => f >= 2000 && f <= 4000 ? (f === 2500 || f === 3150 ? 1.5 : 1) : 0);
function smallShape(want) {
  return want.map((v, i) => v > 0 ? Math.min(SMALL_BOOST, v * 0.6 + PRESENCE[i]) : v + (v > -6 ? PRESENCE[i] * 0.5 : 0)).map(v => Math.min(SMALL_BOOST, v));
}
