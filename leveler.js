// Smooth voice leveler + de-esser (runs on the audio thread, so no timer jumps).
// Brings speech towards -20 dBFS: up to +15 dB for quiet voices, down to -8 dB for loud ones.
// Below -60 dBFS (silence, hiss) it holds its gain instead of pumping the noise up.
class Leveler extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'amount', defaultValue: 0, minValue: 0, maxValue: 1 }]; }
  constructor() {
    super();
    const c = t => Math.exp(-1 / (t * sampleRate));
    
    this.ms = 1e-4; this.gDb = 0; this.g = 1;
    this.atkK = 1 - c(0.0015); this.relK = 1 - c(0.08);
    const cb = t => Math.exp(-128 / (t * sampleRate));   // per-128-sample-block versions of the level smoothing
    this.rmsB = cb(0.3); this.upB = cb(1.0); this.downB = cb(0.4);
    this.lo = new Float64Array(2); this.hi = new Float64Array(2);
    // de-esser: split at 5 kHz with a 2nd-order low-pass; high = x - low, so low + high = x exactly
    const w0 = 2 * Math.PI * 5000 / sampleRate, al = Math.sin(w0) / (2 * Math.SQRT1_2), cs = Math.cos(w0), a0 = 1 + al;
    this.lp = { b0: (1 - cs) / 2 / a0, b1: (1 - cs) / a0, b2: (1 - cs) / 2 / a0, a1: -2 * cs / a0, a2: (1 - al) / a0 };
    this.z = [[0, 0], [0, 0]]; this.eHi = 1e-6; this.eAll = 1e-6; this.eC = c(0.005); this.dg = 1; this.dgC = c(0.01);
  }
  process([inp], [out], p) {
    if (!inp.length) return true;
    const amt = p.amount[0], n = inp[0].length, chs = inp.length, f = this.lp, lo = this.lo, hi = this.hi;
    // level / gain maths once per block (not per sample)
    let s = 0, pkIn = 0;
    for (let c = 0; c < chs; c++) { const x = inp[c]; for (let i = 0; i < n; i++) { const v = x[i]; s += v * v; const m = v < 0 ? -v : v; if (m > pkIn) pkIn = m; } }
    const blk = this.blockC(n);
    this.ms = blk * this.ms + (1 - blk) * (s / (chs * n));
    if (this.ms > 1e-12) {
      const lvl = 10 * Math.log10(this.ms);
      if (lvl > -60) {                                      // only react to actual speech
        const want = Math.max(-8, Math.min(15, -20 - lvl));
        const k = want > this.gDb ? this.upB : this.downB;  // rise slowly, fall faster
        this.gDb = k * this.gDb + (1 - k) * want;
      }
    }
    let target = Math.pow(10, (this.gDb * amt) / 20);
    if (amt > 0 && pkIn * target > 0.89) target = 0.89 / pkIn;   // keep peaks under -1 dBFS; the smoothing below ramps into it
    for (let i = 0; i < n; i++) {
      this.g += (target - this.g) * (target < this.g ? this.atkK : this.relK);   // ~1.5 ms attack, ~80 ms release: no jumps
      const g = this.g;
      let hiE = 0, allE = 0;
      for (let c = 0; c < chs; c++) {
        const x = inp[c][i] * g, z = this.z[c] || (this.z[c] = [0, 0]);
        const y = f.b0 * x + z[0]; z[0] = f.b1 * x - f.a1 * y + z[1]; z[1] = f.b2 * x - f.a2 * y;
        lo[c] = y; hi[c] = x - y; hiE += (x - y) * (x - y); allE += x * x;
      }
      this.eHi = this.eC * this.eHi + (1 - this.eC) * hiE; this.eAll = this.eC * this.eAll + (1 - this.eC) * allE;
      const ratio = this.eHi / (this.eAll + 1e-12);              // share of energy above 5 kHz
      const want = amt > 0 && ratio > 0.25 ? Math.max(0.35, Math.sqrt(0.25 / ratio)) : 1;   // up to -9 dB on sibilants
      this.dg = want < this.dg ? want : this.dgC * this.dg + (1 - this.dgC) * want;          // fast in, smooth out
      for (let c = 0; c < chs; c++) {
        let y = lo[c] + hi[c] * this.dg;
        if (amt > 0) { const m = y < 0 ? -y : y; if (m > 0.8) y = (y < 0 ? -1 : 1) * (0.8 + 0.15 * Math.tanh((m - 0.8) / 0.15)); }   // soft knee safety, tops out at 0.95
        out[c][i] = y;
      }
    }
    return true;
  }
  blockC(n) { return n === 128 ? this.rmsB : Math.exp(-n / (0.3 * sampleRate)); }
}
registerProcessor('leveler', Leveler);
