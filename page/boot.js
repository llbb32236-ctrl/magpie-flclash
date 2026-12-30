// Entry page: takes Magpie's sandboxed frame to the plugin's own local
// service, where the real UI (ui.html) runs same-origin with its API.
//
// In `magpie web` the viewer's 127.0.0.1 is not the server, so Magpie hands
// the page `magpie.service` — its reverse proxy to the service, under the
// page token. On the desktop window there is no service address and the page
// goes to 127.0.0.1:<port> directly.
(async () => {
  const DEFAULT_PORT = 3488;
  let port = DEFAULT_PORT;
  let service = '';

  try { await window.magpie?.ready; } catch {}
  try {
    const o = await window.magpie?.options?.get?.();
    const p = Number(o?.port);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) port = p;
  } catch {}
  try {
    const s = window.magpie?.service;
    if (typeof s === 'string' && /^https?:\/\//.test(s)) service = s;
  } catch {}

  const said = document.getElementById('said');
  const say = (text) => { if (said) said.textContent = text; };

  if (service) {
    location.replace(service);
    return;
  }

  const host = String(location.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === '' || host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host);
  const target = 'http://127.0.0.1:' + port + '/';
  if (!isLoopback) {
    say('当前 Magpie 没有为页面提供本地服务转发（magpie.service）。远程浏览器无法直接访问服务器上的 127.0.0.1:' + port + '，请更新 Magpie，或直接从运行 Magpie 的机器上打开。');
    return;
  }

  // The plugin host may still be binding the port (Magpie starts it when this
  // page is first served). Probe with a script tag, which the page policy
  // allows or blocks outright; if blocked, navigate at once as before.
  let probeBlocked = false;
  try {
    document.addEventListener('securitypolicyviolation', (event) => {
      const directive = String(event.violatedDirective || event.effectiveDirective || '');
      if (directive.startsWith('script-src') || String(event.blockedURI || '').includes('127.0.0.1:' + port)) probeBlocked = true;
    });
  } catch {}

  const probe = () => new Promise((resolve) => {
    const script = document.createElement('script');
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try { script.remove(); } catch {}
      resolve(ok);
    };
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    setTimeout(() => finish(false), 700);
    script.src = target + 'ping.js?' + Date.now();
    try { (document.head || document.documentElement).appendChild(script); } catch { finish(false); }
  });

  const deadline = Date.now() + 9000;
  while (!probeBlocked && Date.now() < deadline) {
    if (await probe()) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  location.replace(target);
})();
