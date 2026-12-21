{
const $ = id => document.getElementById(id);
let tab, active = false, profiles = [], activeProfile = null;
const bg = m => chrome.runtime.sendMessage({ target: 'bg', ...m });
async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const st = await chrome.storage.local.get(['profiles', 'activeProfile', 'strength', 'enabledEq', 'harmonics', 'protect', 'tame', 'voice', 'boostDb', 'defaultsV2']);
  if (!st.defaultsV2) {                    // new defaults: strength 65%, bass harmonics 50% (applied once)
    st.strength = 0.65; st.harmonics = 0.5;
    await chrome.storage.local.set({ strength: 0.65, harmonics: 0.5, defaultsV2: true }); bg({ type: 'refresh' });
  }
  profiles = st.profiles || []; activeProfile = st.activeProfile || null;
  $('strength').value = st.strength ?? 0.65; $('harmonics').value = st.harmonics ?? 0.5; $('boostDb').value = st.boostDb ?? 0;
  $('protect').checked = st.protect ?? true; $('tame').checked = st.tame ?? true; $('voice').checked = st.voice ?? false; $('enabledEq').checked = st.enabledEq ?? true;
  const { activeTab } = await chrome.storage.session.get('activeTab');
  active = activeTab === tab.id;
  $('profile').innerHTML = profiles.length ? profiles.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('') : '<option value="">No measurement yet</option>';
  if (activeProfile) $('profile').value = activeProfile;
  render(activeTab && !active ? 'On in another tab' : null);
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const prof = () => profiles.find(p => p.id === activeProfile) || null;
function render(note) {
  $('toggle').textContent = active ? 'Turn off' : 'Turn on for this tab';
  $('toggle').className = active ? 'btn' : 'btn primary';
  $('status').textContent = note || (active ? 'On' : 'Off');
  $('bv').textContent = +$('boostDb').value ? '+' + $('boostDb').value + ' dB' : 'Off';
  $('sv').textContent = Math.round($('strength').value * 100) + '%';
  $('harmonics').disabled = $('voice').checked;
  $('hv').textContent = $('voice').checked ? 'Paused for voice' : +$('harmonics').value ? Math.round($('harmonics').value * 100) + '%' : 'Off';
  const pr = prof();
  $('pv').textContent = pr?.low ? `below ${fmtHz(protectFreq(pr.low))} Hz` : '';
  $('tv').textContent = pr ? (pr.resonances ? (pr.resonances.length ? pr.resonances.map(r => fmtHz(r.f)).join(' · ') + ' Hz' : 'none found') : 're-measure to find') : '';
  $('del').disabled = !prof(); $('ren').disabled = !prof();
  const p = prof();
  $('hint').textContent = p ? `Measured ${new Date(p.date).toLocaleDateString()} · plays ${fmtHz(p.low)}–${fmtHz(p.high)} Hz${isSmall(p.low) ? ' · small speaker mode' : ''}` : 'Measure your speakers first: the correction is built from your own speakers and room.';
}
async function saveSettings() {
  activeProfile = $('profile').value || null;
  await chrome.storage.local.set({ activeProfile, strength: +$('strength').value, enabledEq: $('enabledEq').checked, harmonics: +$('harmonics').value, boostDb: +$('boostDb').value, protect: $('protect').checked, tame: $('tame').checked, voice: $('voice').checked });
  render(); bg({ type: 'refresh' });
}
['profile', 'boostDb', 'strength', 'enabledEq', 'harmonics', 'protect', 'tame', 'voice'].forEach(id => $(id).addEventListener('input', saveSettings));
$('toggle').addEventListener('click', async () => {
  const r = await bg({ type: active ? 'stop' : 'start', tabId: tab.id });
  if (r?.ok) { active = !active; render(); } else render('Error: ' + (r?.error || 'unknown'));
});
if (/^https:\/\//.test(SUPPORT_URL)) {          // only shown once a real https link is set in config.js
  $('support').hidden = false;
  $('support').addEventListener('click', () => chrome.tabs.create({ url: SUPPORT_URL }));
}
$('advanced').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('calibrate.html') }));
let measuring = false;
$('measure').addEventListener('click', async () => {
  if (measuring) return;
  if (!(await Measure.micAllowed())) {        // popups can't show the mic prompt: ask once in a tab
    $('mMsg').textContent = 'Allow the microphone in the tab that opens, then press Measure again.';
    chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
    return;
  }
  measuring = true; $('measure').disabled = true; $('mBarWrap').hidden = false; $('mMsg').className = 'msg';
  const { result, error } = await Measure.run((text, f) => { $('mMsg').textContent = text + ' (keep this popup open)'; $('mBar').style.width = Math.round(f * 100) + '%'; });
  measuring = false; $('measure').disabled = false;
  if (error) { $('mMsg').textContent = error; $('mMsg').className = 'msg warn'; $('mBarWrap').hidden = true; return; }
  const n = profiles.length + 1, d = new Date();
  const p = { id: 'p' + Date.now(), name: n === 1 ? 'My speakers' : `Speakers ${n} · ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`, date: d.toISOString(),
    measured: result.measured, correction: result.correction, low: result.lowLimit, high: result.highLimit, resonances: result.resonances };
  profiles.push(p); activeProfile = p.id;
  await chrome.storage.local.set({ profiles, activeProfile });
  $('mBar').style.width = '100%';
  $('mMsg').textContent = `Saved as "${p.name}" · plays ${fmtHz(p.low)}–${fmtHz(p.high)} Hz` + (p.resonances.length ? ` · ${p.resonances.length} resonance(s) tamed` : '');
  await load(); bg({ type: 'refresh' });
});
$('del').addEventListener('click', async () => {
  const p = prof(); if (!p) return;
  profiles = profiles.filter(x => x.id !== p.id);
  activeProfile = profiles[0]?.id || null;
  await chrome.storage.local.set({ profiles, activeProfile }); load(); bg({ type: 'refresh' });
});
function endRename(save) {
  const p = prof(), name = $('rname').value.trim();
  $('rname').hidden = true; $('profile').hidden = false;
  if (save && p && name && name !== p.name) { p.name = name; chrome.storage.local.set({ profiles }).then(load); }
}
$('ren').addEventListener('click', () => {
  const p = prof(); if (!p) return;
  if (!$('rname').hidden) return endRename(true);
  $('rname').value = p.name; $('profile').hidden = true; $('rname').hidden = false; $('rname').focus(); $('rname').select();
});
$('rname').addEventListener('keydown', e => { if (e.key === 'Enter') endRename(true); else if (e.key === 'Escape') endRename(false); });
$('rname').addEventListener('blur', e => { if (e.relatedTarget?.id !== 'ren') endRename(true); });
async function tick() {
  const p = prof(), on = $('enabledEq').checked, k = +$('strength').value;
  let bars = null;
  if (active) { try { const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'spectrum' }); bars = r?.bars; } catch {} }
  const series = [];
  if (bars) series.push({ values: bars.map(v => (v + 40) / 2), color: '#7a7a7a' });   // music level, roughly centred
  if (p && on) {
    const small = isSmall(p.low);
    const hq = small ? [HP_Q[0]] : HP_Q, hf = small ? Math.round(protectFreq(p.low) * 0.7) : protectFreq(p.low);
    const extra = respDb([...($('protect').checked && p.low ? hq.map(q => ['highpass', hf, 0, q]) : []),
                          ...($('tame').checked ? (p.resonances || []).map(r => ['peaking', r.f, r.g * k, r.q]) : [])]);
    let w = p.correction.map((v, i) => Math.min(boostCap(i, null), v) * k);
    if (small) w = smallShape(w);
    series.push({ values: w.map((v, i) => v + extra[i]), color: '#d71921' });
  }
  drawChart($('chart'), series);
  setTimeout(tick, 120);
}
load().then(tick);
}
