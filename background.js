async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Equalise captured tab audio' });
}
async function stop() {
  if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  await chrome.storage.session.remove('activeTab');
}
async function settings() {
  const { profiles = [], activeProfile = null, strength = 0.65, enabledEq = true, harmonics = 0.5, protect = true, tame = true, voice = false, boostDb = 0 } = await chrome.storage.local.get(['profiles', 'activeProfile', 'strength', 'enabledEq', 'harmonics', 'protect', 'tame', 'voice', 'boostDb']);
  const p = profiles.find(x => x.id === activeProfile) || null;
  return { correction: p ? p.correction : null, strength, enabledEq, harmonics, low: p ? p.low : 120, protect, tame, voice, boostDb, resonances: p?.resonances || [] };
}
chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg.target !== 'bg') return;
  (async () => {
    if (msg.type === 'start') {
      await stop();
      await ensureOffscreen();
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId });
      const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId, settings: await settings() });
      if (!r?.ok) throw new Error(r?.error || 'could not start');
      await chrome.storage.session.set({ activeTab: msg.tabId });
    } else if (msg.type === 'stop') await stop();
    else if (msg.type === 'refresh') await chrome.runtime.sendMessage({ target: 'offscreen', type: 'settings', settings: await settings() }).catch(() => {});
    send({ ok: true });
  })().catch(e => send({ ok: false, error: e.message }));
  return true;
});
chrome.tabs.onRemoved.addListener(async id => {
  const { activeTab } = await chrome.storage.session.get('activeTab');
  if (activeTab === id) stop();
});
