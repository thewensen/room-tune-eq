{
const $ = id => document.getElementById(id);
const store = window.chrome?.storage?.local;
let ctx, mic, micAn, refAn, noise, micCal = null, calText = '', result = null;

$('cal').addEventListener('change', async () => {
  const f = $('cal').files[0]; if (!f) return;
  calText = await f.text(); micCal = parseMicCal(calText);
  $('calMsg').textContent = micCal ? `Mic calibration loaded (${f.name})` : 'Could not read that file — expected lines of "frequency  dB"';
  $('calMsg').className = micCal ? 'msg' : 'msg warn';
});

// pink noise (Paul Kellet's filter), 10 s loop
function pinkBuffer(c) {
  const len = c.sampleRate * 10, buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
  }
  return buf;
}
async function setup() {
  if (ctx) return;
  ctx = new AudioContext();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  mic = ctx.createMediaStreamSource(stream);
  micAn = ctx.createAnalyser(); micAn.fftSize = 16384; micAn.smoothingTimeConstant = 0; mic.connect(micAn);
  refAn = ctx.createAnalyser(); refAn.fftSize = 16384; refAn.smoothingTimeConstant = 0;
}
function startNoise() {
  stopNoise();
  noise = ctx.createBufferSource(); noise.buffer = pinkBuffer(ctx); noise.loop = true;
  noise.connect(ctx.destination); noise.connect(refAn); noise.start();
}
function stopNoise() { if (noise) { try { noise.stop(); } catch {} noise.disconnect(); noise = null; } }

const td = new Float32Array(16384);
const rmsDb = () => { micAn.getFloatTimeDomainData(td); let s = 0; for (const v of td) s += v * v; return 10 * Math.log10(s / td.length + 1e-12); };
let lvlTimer = null;
$('level').addEventListener('click', async () => {
  try { await setup(); } catch (e) { $('lvlTxt').textContent = 'Microphone blocked — allow it in the address bar'; $('lvlTxt').className = 'warn'; return; }
  if (lvlTimer) { clearInterval(lvlTimer); lvlTimer = null; stopNoise(); $('level').textContent = 'Start test noise'; return; }
  startNoise(); $('level').textContent = 'Stop test noise'; $('measure').disabled = false; $('mMsg').textContent = 'Ready when the level is in the middle';
  lvlTimer = setInterval(() => {
    const db = rmsDb(), pct = Math.max(0, Math.min(100, (db + 60) / 50 * 100));
    $('lvlBar').style.width = pct + '%'; $('lvlBar').style.background = db > -15 ? '#d71921' : db < -45 ? '#8a8a8a' : '#f2f2f2';
    $('lvlTxt').textContent = `${db.toFixed(0)} dB · ` + (db > -15 ? 'too loud' : db < -45 ? 'too quiet' : 'good');
  }, 100);
});

// band power (linear) from an analyser's dB spectrum
const fd = new Float32Array(8192);
function bandPower(an, acc) {
  an.getFloatFrequencyData(fd);
  const hz = ctx.sampleRate / an.fftSize;
  BANDS.forEach((f, i) => {
    const a = Math.max(1, Math.floor(f / 1.1225 / hz)), b = Math.min(fd.length - 1, Math.ceil(f * 1.1225 / hz));
    let p = 0; for (let k = a; k <= b; k++) p += Math.pow(10, fd[k] / 10);
    acc[i] += p;
  });
}
function finePower(an, acc) {
  an.getFloatFrequencyData(fd);
  const hz = ctx.sampleRate / an.fftSize, h = Math.pow(2, 1 / 24);
  FINE.forEach((f, i) => {
    const a = Math.max(1, Math.floor(f / h / hz)), b = Math.min(fd.length - 1, Math.ceil(f * h / hz));
    let p = 0; for (let k = a; k <= b; k++) p += Math.pow(10, fd[k] / 10);
    acc[i] += p;
  });
}
const wait = ms => new Promise(r => setTimeout(r, ms));
$('measure').addEventListener('click', async () => {
  await setup();
  if (lvlTimer) { clearInterval(lvlTimer); lvlTimer = null; $('level').textContent = 'Start test noise'; }
  $('measure').disabled = true; $('level').disabled = true; $('result').hidden = true;
  const floor = new Float64Array(30), sig = new Float64Array(30), ref = new Float64Array(30);
  const fFloor = new Float64Array(FINE.length), fSig = new Float64Array(FINE.length), fRef = new Float64Array(FINE.length);
  stopNoise(); $('mMsg').textContent = 'Listening to the room (stay quiet)…';
  await wait(400);
  for (let i = 0; i < 15; i++) { bandPower(micAn, floor); finePower(micAn, fFloor); $('mBar').style.width = (i / 15 * 15) + '%'; await wait(100); }
  startNoise(); $('mMsg').textContent = 'Measuring…'; await wait(600);
  const N = 120;
  for (let i = 0; i < N; i++) { bandPower(micAn, sig); bandPower(refAn, ref); finePower(micAn, fSig); finePower(refAn, fRef); $('mBar').style.width = (15 + i / N * 85) + '%'; await wait(100); }
  stopNoise();
  const fl = Array.from(floor, v => 10 * Math.log10(v / 15 + 1e-20));
  const s = Array.from(sig, v => 10 * Math.log10(v / N + 1e-20)), r = Array.from(ref, v => 10 * Math.log10(v / N + 1e-20));
  let measured = s.map((v, i) => v - r[i]);                    // speaker + room + mic, relative to the noise that was sent
  if (micCal) measured = measured.map((v, i) => v - micCal[i]);
  const reliable = s.map((v, i) => window.__ignoreFloor || v - fl[i] > 10);   // at least 10 dB above the room's background
  const toDb = (a, n) => Array.from(a, v => 10 * Math.log10(v / n + 1e-20));
  const fs = toDb(fSig, N), fr = toDb(fRef, N), ff = toDb(fFloor, 15);
  let fine = fs.map((v, i) => v - fr[i]);
  if (micCal) { const fcal = parseMicCalAt(calText, FINE); if (fcal) fine = fine.map((v, i) => v - fcal[i]); }
  const resonances = findResonances(fine, fs.map((v, i) => window.__ignoreFloor || v - ff[i] > 12));
  result = { ...computeCorrection(measured, reliable), reliable, resonances, fine };
  showResult();
  $('measure').disabled = false; $('level').disabled = false; $('mMsg').textContent = 'Done'; $('mBar').style.width = '100%';
});
function showResult() {
  $('result').hidden = false;
  const tgt = TARGET.map(v => v - avg(TARGET.filter((_, i) => BANDS[i] >= 250 && BANDS[i] <= 4000)));
  drawChart($('chart'), [{ values: tgt, color: '#555' }, { values: result.measured, color: '#f2f2f2' }, { values: result.correction, color: '#d71921' }]);
  const unreliable = result.reliable.filter(r => !r).length;
  const maxBoost = Math.max(...result.correction), maxCut = Math.min(...result.correction);
  $('summary').textContent = `Your speakers play usefully from about ${fmtHz(result.lowLimit)} Hz to ${fmtHz(result.highLimit)} Hz. ` +
    `Correction: up to +${maxBoost.toFixed(1)} dB and ${maxCut.toFixed(1)} dB. Boosts are capped at +${MAX_BOOST} dB and never applied outside that range.` +
    (result.resonances.length ? ` Found ${result.resonances.length} resonance(s): ${result.resonances.map(r => fmtHz(r.f) + ' Hz').join(', ')} — these get narrow notches.` : ' No strong resonances found.') +
    (unreliable ? ` ${unreliable} band(s) were too close to the room's background noise and are left uncorrected — a louder level or quieter room helps.` : '');
}
$('again').addEventListener('click', () => $('measure').click());
$('save').addEventListener('click', async () => {
  if (!result) return;
  const p = { id: 'p' + Date.now(), name: $('name').value.trim() || 'My speakers', date: new Date().toISOString(),
    measured: result.measured, correction: result.correction, low: result.lowLimit, high: result.highLimit, resonances: result.resonances };
  if (store) {
    const { profiles = [] } = await store.get('profiles');
    profiles.push(p);
    await store.set({ profiles, activeProfile: p.id });
  }
  window.__lastProfile = p;
  $('saved').textContent = `Saved as "${p.name}" and selected. Open Room Tune EQ's popup on any tab to turn it on.`;
});
window.addEventListener('resize', () => result && showResult());
window.__cal = { get result() { return result; } };
}
