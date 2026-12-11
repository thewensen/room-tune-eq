const assert = require('assert');
global.sampleRate = 48000;
global.AudioWorkletProcessor = class {};
let Cls; global.registerProcessor = (n, c) => { Cls = c; };
require('../leveler.js');
function run(amount, fn, blocks = 400) {
  const l = new Cls(), out = [], inp = [];
  for (let b = 0; b < blocks; b++) {
    const i = new Float32Array(128), o = new Float32Array(128);
    for (let k = 0; k < 128; k++) i[k] = fn(b * 128 + k);
    l.process([[i]], [[o]], { amount: [amount] }); out.push(...o); inp.push(...i);
  }
  return { out, inp, l };
}
const sine = t => 0.97 * Math.sin(2 * Math.PI * 440 * t / 48000);
let r = run(0, sine);
let d = Math.max(...r.out.map((v, i) => Math.abs(v - r.inp[i])));
console.log('amount=0 max diff', d); assert(d < 1e-6);
r = run(1, sine);
const mx = Math.max(...r.out.map(Math.abs)), step = Math.max(...r.out.slice(1).map((v, i) => Math.abs(v - r.out[i])));
console.log('amount=1 peak', mx, 'max step', step); assert(mx <= 0.95);
assert(step < 0.1, 'discontinuity');   // unprocessed 440 Hz sine at 0.97 has max step ~0.0558
const l = new Cls(), i = new Float32Array(128).map((_, k) => sine(k)), o = new Float32Array(128), p = { amount: [1] };
for (let k = 0; k < 2000; k++) l.process([[i, i]], [[o, o]], p);
global.gc && global.gc(); const h0 = process.memoryUsage().heapUsed, t0 = process.hrtime.bigint(), N = 20000;
for (let k = 0; k < N; k++) l.process([[i, i]], [[o, o]], p);
const us = Number(process.hrtime.bigint() - t0) / 1e3 / N, dh = process.memoryUsage().heapUsed - h0;
console.log('us/block', us.toFixed(2), 'heap delta bytes', dh); assert(us < 1000 && dh < 1e6);
console.log('PASS');
