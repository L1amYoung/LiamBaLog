// BA Inbox cloud data layer: same /api/... shapes as web/server.py, served from Supabase.
// Active only when config.js sets window.BA_CLOUD = {url, key} (project URL + anon/publishable key, both public).
// Security lives in the database: RLS rows per user + IP allowlist (cloud/schema.sql). No secret is ever in this file.
(() => {
  const C = window.BA_CLOUD;
  if (!C || !C.url || !C.key) return;
  const KS = 'baSession';
  let ses = JSON.parse(localStorage.getItem(KS) || 'null');
  const H = t => ({apikey: C.key, Authorization: 'Bearer ' + (t || C.key), 'Content-Type': 'application/json'});

  async function auth(grant, body) {
    const r = await fetch(`${C.url}/auth/v1/token?grant_type=${grant}`, {method: 'POST', headers: H(), body: JSON.stringify(body)});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { ses = null; localStorage.removeItem(KS); throw new Error(j.error_description || j.msg || 'Đăng nhập thất bại'); }
    ses = {at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in - 60) * 1000, email: j.user && j.user.email};
    localStorage.setItem(KS, JSON.stringify(ses));
  }
  async function token() {
    if (!ses) throw new Error('login');
    if (Date.now() > ses.exp) await auth('refresh_token', {refresh_token: ses.rt});
    return ses.at;
  }
  async function rest(path, opt = {}) {
    const r = await fetch(`${C.url}/rest/v1/${path}`, {...opt, cache: 'no-store', headers: {...H(await token()), ...(opt.headers || {})}});
    if (r.status === 401) { ses = null; localStorage.removeItem(KS); gate(); throw new Error('login'); }
    if (!r.ok) throw new Error(path.split('?')[0] + ' ' + r.status);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  }
  const iso = s => { const d = new Date(s), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

  // ---------- jobs: schedule from ba_config, state from ba_runs ----------
  const JOBS = [
    {job: 'daily', title: 'Morning Brief', desc: 'Plane + Slack + Docmost, mỗi sáng'},
    {job: 'teams', title: 'Teams update', desc: 'Tin Teams mới (đọc từ Chrome có đăng nhập Teams)'},
    {job: 'weekly', title: 'Weekly sync-check', desc: 'Spec Docmost so với Plane, mỗi tuần'},
    {job: 'kb', title: 'Teams KB import', desc: 'Gộp tin Teams mới vào Knowledge'}];
  const DAYS = {SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6};
  function nextRun(spec) {   // "10:00" (daily) or "FRI 15:00" (weekly)
    const m = String(spec || '').match(/^(?:([A-Z]{3})\s+)?(\d{1,2}):(\d{2})$/); if (!m) return '';
    const d = new Date(); d.setSeconds(0, 0); d.setHours(+m[2], +m[3]);
    if (m[1]) { while (d.getDay() !== DAYS[m[1]] || d < new Date()) d.setDate(d.getDate() + 1); }
    else if (d < new Date()) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  const RESULT = {ok: '0', failed: '1', running: '267009', queued: '267009'};
  async function tasks() {
    const [cfg, runs, msgs] = await Promise.all([
      rest('ba_config?select=data'), rest('ba_runs?select=job,period,status,runner,created_at,finished_at,log&order=created_at.desc&limit=200'),
      rest('ba_messages?select=job,period&order=created_at.desc&limit=60')]);
    const sch = ((cfg[0] || {}).data || {}).schedule || {};
    return {items: JOBS.map(j => {
      const mine = runs.filter(r => r.job === j.job), last = mine[0], spec = j.job === 'kb' ? '' : sch[j.job] || '';
      const wk = /^[A-Z]{3}\s/.test(spec);
      return {task: j.job, job: j.job, title: j.title, desc: j.desc,
        stype: j.job === 'kb' ? 'One Time Only' : wk ? 'Weekly' : 'Daily', days: wk ? spec.slice(0, 3) : '',
        start: spec.replace(/^[A-Z]{3}\s+/, ''), repeat: j.job === 'kb' ? `0 Hour(s), ${sch.kb_import_every_min || 30} Minute(s)` : '',
        next: j.job === 'kb' ? '' : nextRun(spec), last: last ? last.created_at : '', result: last ? RESULT[last.status] : '267011',
        status: last ? last.status : '', sent: (msgs.find(m => m.job === j.job) || {}).period || '',
        log: mine.slice(0, 40).map(r => ({at: iso(r.created_at).replace('T', ' '), result: r.status === 'ok' ? 'sent' : r.status === 'failed' ? 'failed' : 'waiting',
          why: (r.status === 'queued' ? 'chờ máy/cloud nhận việc' : (r.log || '')).slice(0, 200)}))};
    })};
  }

  const GET = {
    '/api/messages': async () => ({items: (await rest('ba_messages?select=job,period,body,created_at&order=created_at.desc&limit=300'))
      .map(m => ({job: m.job, period: m.period, text: m.body, mtime: iso(m.created_at)}))}),
    '/api/tasks': tasks,
    '/api/kb': async () => ({items: (await rest('ba_docs?select=name,title,kind,size,updated_at&order=kind.asc,name.asc'))
      .map(d => ({name: d.name, title: d.title, kind: d.kind, size: d.size, updated: iso(d.updated_at)}))}),
    '/api/done': async () => Object.fromEntries((await rest('ba_done?select=key,job,text,at')).map(d => [d.key, {at: d.at, job: d.job, text: d.text}])),
    '/api/kb/file': async q => { const r = await rest('ba_docs?select=name,body&name=eq.' + encodeURIComponent(q.get('name'))); return {name: q.get('name'), text: r[0] ? r[0].body : ''}; },
    '/api/search': async q => ({items: await rest('rpc/ba_search', {method: 'POST', body: JSON.stringify({q: q.get('q') || ''})})}),
  };

  window.BA_API = {
    async get(p) { const u = new URL(p, location.href), f = GET[u.pathname]; if (!f) throw new Error(p + ' 404'); return f(u.searchParams); },
    async done(key, on, job, text) {
      if (on) return rest('ba_done', {method: 'POST', headers: {Prefer: 'resolution=merge-duplicates'}, body: JSON.stringify({key, job, text: String(text).slice(0, 2000)})});
      return rest('ba_done?key=eq.' + encodeURIComponent(key), {method: 'DELETE'});
    },
    async run(job) { await rest('ba_runs', {method: 'POST', body: JSON.stringify({job, status: 'queued', runner: 'web'})}); return {ok: true}; },
    signOut() { ses = null; localStorage.removeItem(KS); location.reload(); },
    get email() { return ses && ses.email; },
  };

  // ---------- sign-in gate ----------
  function gate() {
    if (ses || document.getElementById('ba-login')) return;
    const css = document.createElement('style');
    css.textContent = `#ba-login{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:var(--paper);padding:20px}
#ba-login form{width:min(360px,100%);display:grid;gap:14px;background:var(--paper-2);border:1px solid var(--rule);border-radius:var(--r-card);padding:28px;box-shadow:var(--shadow)}
#ba-login h1{font:var(--h1w) 22px var(--font-head);margin:0;color:var(--ink)}
#ba-login p{margin:0;color:var(--muted);font-size:13px}
#ba-login label{display:grid;gap:6px;font:600 13px var(--font);color:var(--ink-2)}
#ba-login input{font:14px var(--font);color:var(--ink);background:var(--paper);border:1px solid var(--rule);border-radius:var(--r-ctl);padding:9px 11px;min-height:40px}
#ba-login input:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
#ba-login .err{color:var(--rose);min-height:1.2em}`;
    document.head.appendChild(css);
    const w = document.createElement('div'); w.id = 'ba-login';
    w.innerHTML = `<form><h1>BA Inbox</h1><p>Đăng nhập để xem bản tin của bạn.</p>
      <label>Email<input name="e" type="email" autocomplete="username" required></label>
      <label>Mật khẩu<input name="p" type="password" autocomplete="current-password" required></label>
      <button class="btn primary" type="submit">Đăng nhập</button><p class="err" role="alert"></p></form>`;
    document.body.appendChild(w);
    w.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault(); const f = e.target, err = f.querySelector('.err'); err.textContent = '';
      try { await auth('password', {email: f.e.value.trim(), password: f.p.value}); location.reload(); }
      catch (x) { err.textContent = x.message === 'Invalid login credentials' ? 'Sai email hoặc mật khẩu.' : x.message; }
    });
    w.querySelector('input').focus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', gate); else gate();
})();
