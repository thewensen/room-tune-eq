// Speaker measurement used by the popup: quiet-room check, pink noise, mic vs reference spectra.
const Measure = (() => {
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
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function micAllowed() {
    try { return (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'; } catch { return false; }
  }
  // onStep(text, fraction0to1); returns { result } or { error }
  async function run(onStep) {
    let ctx, stream, noise;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
      ctx = new AudioContext();
      const mic = ctx.createMediaStreamSource(stream);
      const mk = () => { const a = ctx.createAnalyser(); a.fftSize = 16384; a.smoothingTimeConstant = 0; return a; };
      const micAn = mk(), refAn = mk(); mic.connect(micAn);
      const fd = new Float32Array(8192), hz = ctx.sampleRate / 16384, h3 = 1.1225, h12 = Math.pow(2, 1 / 24);
      const acc = (an, bands, width, out) => {
        an.getFloatFrequencyData(fd);
        bands.forEach((f, i) => { let p = 0; for (let k = Math.max(1, Math.floor(f / width / hz)); k <= Math.min(8191, Math.ceil(f * width / hz)); k++) p += Math.pow(10, fd[k] / 10); out[i] += p; });
      };
      const floor = new Float64Array(30), sig = new Float64Array(30), ref = new Float64Array(30);
      const fFloor = new Float64Array(FINE.length), fSig = new Float64Array(FINE.length), fRef = new Float64Array(FINE.length);
      onStep('Listening to the room — stay quiet', 0.02); await wait(400);
      for (let i = 0; i < 15; i++) { acc(micAn, BANDS, h3, floor); acc(micAn, FINE, h12, fFloor); onStep('Listening to the room — stay quiet', 0.02 + i / 15 * 0.1); await wait(100); }
      noise = ctx.createBufferSource(); noise.buffer = pinkBuffer(ctx); noise.loop = true;
      noise.connect(ctx.destination); noise.connect(refAn); noise.start();
      await wait(700);
      // level check on the first second of noise
      const td = new Float32Array(16384); micAn.getFloatTimeDomainData(td);
      let e = 0; for (const v of td) e += v * v; const lvl = 10 * Math.log10(e / td.length + 1e-12);
      if (lvl < -55) throw new Error('The mic barely hears the speakers — turn the volume up and try again');
      if (lvl > -8) throw new Error('Too loud for the mic — turn the volume down a little and try again');
      const N = 110;
      for (let i = 0; i < N; i++) {
        acc(micAn, BANDS, h3, sig); acc(refAn, BANDS, h3, ref); acc(micAn, FINE, h12, fSig); acc(refAn, FINE, h12, fRef);
        onStep('Measuring your speakers…', 0.15 + i / N * 0.85); await wait(100);
      }
      const db = (a, n) => Array.from(a, v => 10 * Math.log10(v / n + 1e-20));
      const s = db(sig, N), r = db(ref, N), fl = db(floor, 15), fs = db(fSig, N), fr = db(fRef, N), ff = db(fFloor, 15);
      const measured = s.map((v, i) => v - r[i]);
      const reliable = s.map((v, i) => window.__ignoreFloor || v - fl[i] > 10);
      const res = computeCorrection(measured, reliable);
      const resonances = findResonances(fs.map((v, i) => v - fr[i]), fs.map((v, i) => window.__ignoreFloor || v - ff[i] > 12));
      const usable = reliable.filter(Boolean).length;
      if (usable < 12) throw new Error('Too much background noise — try a quieter moment or a higher volume');
      return { result: { ...res, resonances, usable } };
    } catch (err) {
      const msg = err.name === 'NotAllowedError' ? 'Microphone blocked' : err.message;
      return { error: msg };
    } finally {
      try { noise?.stop(); } catch {}
      stream?.getTracks().forEach(t => t.stop());
      if (ctx) ctx.close().catch(() => {});
    }
  }
  return { run, micAllowed };
})();
