// Tab audio → preamp → 30 third-octave bands (correction × strength) → limiter → speakers
let vbst = null, guard, meter, timer, duck = 0, ctx, stream, pre, bands = [], lim, an, S = { correction: null, strength: 1, enabledEq: true, harmonics: 0, boostDb: 0, low: 120, protect: true, tame: true, voice: false, resonances: [] }, hpf = [], notches = [], vx = null, hp = {}, gains = new Array(30).fill(0);
async function start(streamId, settings) {
  await stopAll();
  stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: false });
  const rate = stream.getAudioTracks()[0]?.getSettings?.().sampleRate;
  // same sample rate as the captured tab (no resampling glitches) and a bigger buffer (no dropouts)
  try { ctx = new AudioContext({ latencyHint: 0.15, ...(rate ? { sampleRate: rate } : {}) }); }   // ~150 ms of slack against dropouts
  catch { ctx = new AudioContext({ latencyHint: 'playback' }); }
  const src = ctx.createMediaStreamSource(stream);
  pre = ctx.createGain();
  bands = BANDS.map(f => { const b = ctx.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = f; b.Q.value = BQ; b.gain.value = 0; return b; });
  lim = ctx.createGain();   // pass-through: Chrome's compressor adds hidden make-up gain and squashes loud masters

  an = ctx.createAnalyser(); an.fftSize = 4096; an.smoothingTimeConstant = 0.75;
  // protective low cut: 4th-order Butterworth (two stages, Q 0.54 and 1.31) = 24 dB/octave
  hpf = HP_Q.map(q => { const b = ctx.createBiquadFilter(); b.type = 'highpass'; b.frequency.value = 10; b.Q.value = q; return b; });
  notches = Array.from({ length: 5 }, () => { const b = ctx.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = 1000; b.gain.value = 0; return b; });
  // voice enhancer: speech EQ + leveler, neutral (all 0 dB / bypassed) until switched on
  const vf = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = 0; return b; };
  vx = { lowcut: vf('highpass', 10, 20 * Math.log10(0.7071)), mud: vf('peaking', 300, 1), presence: vf('peaking', 2500, 1.4), ess: vf('peaking', 7000, 2) };
  try { await ctx.audioWorklet.addModule('leveler.js'); vx.lev = new AudioWorkletNode(ctx, 'leveler', { outputChannelCount: [2] }); }
  catch { vx.lev = ctx.createGain(); }   // if the worklet can't load, voice EQ still works
  // the leveler sits on a side branch that is crossfaded in only while voice is on (voice off = straight to the limiter)
  vx.dry = ctx.createGain(); vx.wet = ctx.createGain(); vx.wet.gain.value = 0;
  src.connect(pre); [pre, ...hpf, ...notches, ...bands, vx.lowcut, vx.mud, vx.presence, vx.ess].reduce((a, b) => (a.connect(b), b));
  vx.ess.connect(vx.dry).connect(lim); vx.ess.connect(vx.wet); vx.lev.connect(lim); 
  // volume boost for weak (laptop) speakers: gain, then a soft clipper so peaks never hard-clip. Bypassed (bit-exact) at 0 dB.
  const vb = ctx.createGain(), vs = ctx.createWaveShaper(), vcurve = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) { const x = 4 * (i / 2047.5 - 1), a = Math.abs(x); vcurve[i] = Math.sign(x) * (a <= 0.5 ? a : 0.5 + 0.5 * Math.tanh((a - 0.5) / 0.5)); }
  vs.curve = vcurve; vs.oversample = '4x';
  vbst = { dry: ctx.createGain(), wet: ctx.createGain(), gain: vb }; vbst.wet.gain.value = 0;
  const out = ctx.createGain();
  lim.connect(vbst.dry).connect(out); lim.connect(vb).connect(vs).connect(vbst.wet).connect(out); out.connect(ctx.destination); out.connect(an);
  // Bass harmonics: take the bass the speaker can't play, generate its overtones (mostly the octave above),
  // and send only those overtones that land where the speaker can play. The brain hears the missing low note.
  const f = (type, fr, q = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = fr; b.Q.value = q; return b; };
  const shaper = ctx.createWaveShaper(); shaper.oversample = '4x';
  const curve = new Float32Array(2048);
  for (let i = 0; i < 2048; i++) { const x = i / 1023.5 - 1; curve[i] = Math.abs(x); }   // octave-up harmonic only: cleanest, least muddy
  shaper.curve = curve;
  hp = { lp1: f('lowpass', 120), lp2: f('lowpass', 120), hp1: f('highpass', 120), hp2: f('highpass', 120), top: f('lowpass', 300), top2: f('lowpass', 300), amt: ctx.createGain() };
  hp.amt.gain.value = 0;
  pre.connect(hp.lp1).connect(hp.lp2).connect(shaper).connect(hp.hp1).connect(hp.hp2).connect(hp.top).connect(hp.top2).connect(hp.amt).connect(lim);
  // no timer-driven gain changes: they cause audible level jumps in a background page
  apply(settings);
}
function apply(s) {
  S = { ...S, ...(s || {}) };
  if (!ctx) return;
  const small = isSmall(S.low);
  let want = S.correction && S.enabledEq ? S.correction.map((v, i) => Math.min(boostCap(i, null), v) * S.strength) : new Array(30).fill(0);
  if (small && S.correction && S.enabledEq) want = smallShape(want);
  gains = solveGains(want);
  const t = ctx.currentTime;
  bands.forEach((b, i) => b.gain.setTargetAtTime(gains[i], t, 0.05));
  // harmonics: source = bass below ~1.5× the speaker's low limit; output kept above it
  const on = S.correction && S.enabledEq;
  const hz = on && S.protect && S.low ? (small ? Math.round(protectFreq(S.low) * 0.7) : protectFreq(S.low)) : 10;
  hpf.forEach((b, i) => b.frequency.setTargetAtTime(small && i === 1 ? 10 : hz, t, 0.05));   // small speakers: one gentle 12 dB/oct stage
  notches.forEach((b, i) => {
    const r = on && S.tame ? (S.resonances || [])[i] : null;
    if (r) { b.frequency.setTargetAtTime(r.f, t, 0.05); b.Q.setTargetAtTime(r.q, t, 0.05); }
    b.gain.setTargetAtTime(r ? r.g * S.strength : 0, t, 0.05);
  });
  const low = Math.max(60, Math.min(small ? 300 : 200, S.low || 120));
  const hBoost = small ? 1.4 : 1;   // lean on harmonics for bass when the speaker can't play it
  if (hp.amt) {
    [hp.lp1, hp.lp2].forEach(b => b.frequency.setTargetAtTime(low * 1.5, t, 0.05));
    [hp.hp1, hp.hp2].forEach(b => b.frequency.setTargetAtTime(low * 1.2, t, 0.05));
    [hp.top, hp.top2].forEach(b => b.frequency.setTargetAtTime(low * 2.6, t, 0.05));   // keep them out of the vocal range
    hp.amt.gain.setTargetAtTime(S.voice || !on ? 0 : 0.45 * hBoost * (S.harmonics || 0), t, 0.05);   // harmonics don't help speech
  }
  const boost = Math.max(0, ...want) + (S.voice ? 3 : 0.8 * hBoost * (S.harmonics || 0));   // voice presence lift needs its own headroom   // a little headroom for the added harmonics   // the solved bands hit 'want' exactly, so this is the true maximum lift
  if (vx) {
    const v = !!S.voice;
    vx.lowcut.frequency.setTargetAtTime(v ? 100 : 10, t, 0.05);
    vx.mud.gain.setTargetAtTime(v ? -3 : 0, t, 0.05);
    vx.presence.gain.setTargetAtTime(v ? 3 : 0, t, 0.05);   // narrower and lower: stops short of the 's' range
    vx.ess.gain.setTargetAtTime(0, t, 0.05);              // the dynamic de-esser in leveler.js handles sibilance now
    vx.lev.parameters?.get('amount')?.setTargetAtTime(v ? 1 : 0, t, 0.2);
    vx.dry.gain.setTargetAtTime(v ? 0 : 1, t, 0.02); vx.wet.gain.setTargetAtTime(v ? 1 : 0, t, 0.02);   // short crossfade, no click
    clearTimeout(vx.tm);
    if (v && !vx.on) { vx.wet.connect(vx.lev); vx.on = true; }
    else if (!v && vx.on) vx.tm = setTimeout(() => { if (!S.voice && vx.on) { vx.wet.disconnect(vx.lev); vx.on = false; } }, 300);
  }
  if (vbst) {   // soft-clipped volume boost, crossfaded in/out to avoid clicks
    const db = Math.max(0, Math.min(9, +S.boostDb || 0));
    vbst.gain.gain.setTargetAtTime(Math.pow(10, db / 20) / 4, t, 0.05)   // shaper input spans ±4, so boosted peaks aren't clamped;
    vbst.wet.gain.setTargetAtTime(db > 0 ? 1 : 0, t, 0.05);
    vbst.dry.gain.setTargetAtTime(db > 0 ? 0 : 1, t, 0.05);
  }
  const eqBoost = Math.max(0, ...want);
  pre.gain.setTargetAtTime(Math.pow(10, -(boost + (eqBoost > 0 ? 0.5 : 0)) / 20), t, 0.05);   // headroom so boosts don't clip
}
async function stopAll() { clearInterval(timer); stream?.getTracks().forEach(t => t.stop()); if (ctx) await ctx.close(); ctx = null; }
const fq = new Float32Array(2048);
chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'start') { start(msg.streamId, msg.settings).then(() => send({ ok: true }), e => send({ ok: false, error: e.message })); return true; }
  if (msg.type === 'settings') { apply(msg.settings); send({ ok: true }); }
  if (msg.type === 'spectrum') {
    if (!ctx) return send(null);
    an.getFloatFrequencyData(fq);
    const hz = ctx.sampleRate / 4096;
    send({ bars: BANDS.map(f => { let p = 0; for (let k = Math.max(1, Math.floor(f / 1.1225 / hz)); k <= Math.min(2047, Math.ceil(f * 1.1225 / hz)); k++) p += Math.pow(10, fq[k] / 10); return 10 * Math.log10(p + 1e-12); }) });
  }
});
