const go = document.getElementById('go');
async function ask() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    document.getElementById('t').textContent = 'All set';
    document.getElementById('m').textContent = 'You can close this tab. Open Room Tune EQ from the toolbar and press Measure speakers.';
    go.hidden = true;
    setTimeout(() => window.close(), 2500);
  } catch {
    document.getElementById('m').textContent = 'The microphone was blocked. Click the icon at the right of the address bar to allow it, then press the button again.';
  }
}
go.addEventListener('click', ask);
ask();
