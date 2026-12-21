// Dot-matrix chart: series = [{ values[30], color, kind:'dot'|'bar' }], ±range dB
function drawChart(canvas, series, range = 15) {
  const r = canvas.getBoundingClientRect(), d = devicePixelRatio || 1;
  canvas.width = r.width * d; canvas.height = r.height * d;
  const x = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
  const top = 10 * d, bottom = 18 * d, ROWS = 31, gx = W / BANDS.length, gy = (H - top - bottom) / ROWS, rad = Math.min(gx, gy) * 0.34;
  const mid = (ROWS - 1) / 2, rowOf = v => Math.round(mid - Math.max(-range, Math.min(range, v)) * (mid / range));
  x.clearRect(0, 0, W, H);
  for (let c = 0; c < BANDS.length; c++) {
    for (let rr = 0; rr < ROWS; rr++) {
      let col = rr === mid ? '#ffffff30' : '#ffffff10';
      for (const s of series) if (s.values && rowOf(s.values[c]) === rr) col = s.color;
      x.fillStyle = col; x.beginPath(); x.arc((c + 0.5) * gx, top + (rr + 0.5) * gy, rad, 0, 7); x.fill();
    }
  }
  x.fillStyle = '#8a8a8a'; x.font = `${10 * d}px ui-monospace, Menlo, Consolas, monospace`; x.textAlign = 'center';
  [[3, '50'], [10, '250'], [16, '1k'], [22, '4k'], [26, '10k'], [29, '20k']].forEach(([c, t]) => x.fillText(t, (c + 0.5) * gx, H - 5 * d));
}
