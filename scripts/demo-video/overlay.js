(() => {
  const BAR = 128;
  const css = `
  html,body{padding-bottom:${BAR}px !important;box-sizing:border-box;}
  .toasts{bottom:${BAR + 12}px !important;}
  #sb-cursor{position:fixed;width:22px;height:22px;border-radius:50%;background:rgba(255,200,40,.55);border:2px solid #fff;pointer-events:none;z-index:2147483647;transform:translate(-50%,-50%);left:-50px;top:-50px;box-shadow:0 0 8px rgba(0,0,0,.6);transition:transform .08s}
  #sb-cursor.down{transform:translate(-50%,-50%) scale(.7);background:rgba(255,80,80,.7)}
  #sb-cap{position:fixed;left:0;right:0;bottom:0;height:${BAR}px;max-width:none;background:#000;color:#fff;padding:14px 28px;font:600 18px/1.4 system-ui,sans-serif;z-index:2147483646;display:none;align-items:center;border-top:3px solid #f5b942;box-sizing:border-box}
  #sb-card{position:fixed;left:0;right:0;top:0;bottom:${BAR}px;background:radial-gradient(circle at 30% 20%,#1b1f3a,#07080f 70%);color:#fff;z-index:2147483645;display:none;flex-direction:column;align-items:center;justify-content:center;font-family:system-ui,sans-serif;text-align:center;padding:32px 40px 16px}
  #sb-card h1{font-size:72px;margin:0 0 10px;letter-spacing:-1px} #sb-card h1 span{color:#8b7bff}
  #sb-card h2{font-size:24px;font-weight:500;color:#c8cbe0;margin:0 0 28px}
  #sb-card .disc{background:#3b2a05;color:#ffd36a;border:2px solid #f5b942;padding:14px 24px;border-radius:12px;font-size:24px;font-weight:700;max-width:900px}
  #sb-card .small{margin-top:22px;color:#9aa0c0;font-size:17px;line-height:1.55}
  #sb-card table{border-collapse:collapse;font-size:18px;text-align:left;margin-top:8px} #sb-card td,#sb-card th{padding:7px 16px;border-bottom:1px solid #2b3050} #sb-card th{color:#8b7bff}
  #sb-card .ok{color:#35d49a;font-weight:700}`;
  const st = document.createElement('style'); st.textContent = css;
  const init = () => {
    if (document.getElementById('sb-cap')) return;
    document.head.appendChild(st);
    for (const id of ['sb-cursor','sb-cap','sb-card']) { const e = document.createElement('div'); e.id = id; document.body.appendChild(e); }
    document.addEventListener('mousemove', e => { const c = document.getElementById('sb-cursor'); c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    document.addEventListener('mousedown', () => document.getElementById('sb-cursor').classList.add('down'), true);
    document.addEventListener('mouseup', () => document.getElementById('sb-cursor').classList.remove('down'), true);
  };
  if (document.body) init(); else document.addEventListener('DOMContentLoaded', init);
  window.__cap = t => { init(); const c = document.getElementById('sb-cap'); c.textContent = t || ''; c.style.display = t ? 'flex' : 'none'; };
  window.__card = h => { init(); const c = document.getElementById('sb-card'); c.innerHTML = h || ''; c.style.display = h ? 'flex' : 'none'; };
})();
