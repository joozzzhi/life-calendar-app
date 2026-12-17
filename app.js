// Календарь жизни — клиент. 100 лет → четверти → пятилетки → годы → год → месяц → день.
// Шкалы растут снизу вверх; время и «сегодня» — по часам телефона. Запись (квесты, шкалы, итог) — на экране дня,
// цели (v3) — только закрыть / вернуть из карточки цели; создаёт их жиши в чате.
// v8: «Кодекс» — лор и механика игры из GAME.md (/api/lore, текст не хранится здесь), бафф 🎼 Когерентность и триггеры срывов на экране дня.
(function () {
  'use strict';
  const tg = (window.Telegram && window.Telegram.WebApp) || null;
  const Heat = window.Heat;
  const stage = document.getElementById('stage');
  const $title = document.getElementById('title');
  const $sub = document.getElementById('sub');
  const $back = document.getElementById('back');
  const $bar = document.getElementById('bar');

  // ---------- высота экрана: иконка на «Домой» в iOS ----------
  // В standalone iOS (статус-бар black-translucent, viewport-fit=cover) 100vh/100dvh бывают короче экрана на высоту
  // статус-бара (iPhone 11: 848 вместо 896) — внизу оставалась пустая полоса. Приложение с иконки на iPhone всегда
  // во весь экран, поэтому высота — высота экрана. В Telegram и в обычном Safari ничего не меняется (там 100dvh верен).
  const startedWithLogin = /[#?&]login=/.test(location.href);
  const inTelegram = !!(tg && tg.platform && tg.platform !== 'unknown');
  const standalone = !inTelegram && (navigator.standalone === true
    || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches && /iP(hone|ad|od)/.test(navigator.userAgent)));
  function fitScreen() {
    if (!standalone) return;
    const portrait = innerHeight >= innerWidth;
    const a = Math.min(screen.width, screen.height), b = Math.max(screen.width, screen.height);
    const sw = portrait ? a : b, sh = portrait ? b : a;
    // iPad в Split View / Stage Manager: окно уже экрана — тогда верим innerHeight
    const hgt = Math.abs(innerWidth - sw) <= 2 ? Math.max(sh, innerHeight) : innerHeight;
    document.documentElement.style.setProperty('--app-h', hgt + 'px');
    document.documentElement.classList.add('standalone');
  }
  fitScreen();

  const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
  const WD_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
  const DAY = 864e5;
  const EASE = 'cubic-bezier(.3, .7, .2, 1)';

  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const utc = (y, m, d) => Date.UTC(y, m, d);
  const plural = (n, f) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? f[0] : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? f[1] : f[2]; };
  const dm = s => s.slice(8, 10) + '.' + s.slice(5, 7);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const pct = f => (clamp(f, 0, 1) * 100).toFixed(2) + '%';
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // ---------- время (часы телефона) ----------
  // T: сегодняшняя дата телефона; ms — её полночь в UTC-счёте (для арифметики дат), frac — доля прошедших суток.
  function readClock() {
    const n = new Date();
    const t = { y: n.getFullYear(), m: n.getMonth(), d: n.getDate() };
    t.ms = utc(t.y, t.m, t.d);
    t.iso = iso(t.y, t.m, t.d);
    const a = new Date(t.y, t.m, t.d).getTime(), b = new Date(t.y, t.m, t.d + 1).getTime();
    t.frac = clamp((n.getTime() - a) / (b - a), 0, 1);
    return t;
  }
  let T = readClock();
  // доля суток date, на которую приходится момент at (в поясе телефона); вне суток — <0 или ≥1
  function dayFrac(date, at) {
    const [y, m, d] = date.split('-').map(Number);
    const a = new Date(y, m - 1, d).getTime(), b = new Date(y, m - 1, d + 1).getTime();
    return (new Date(at).getTime() - a) / (b - a);
  }
  const hhmm = at => { const x = new Date(at); return pad(x.getHours()) + ':' + pad(x.getMinutes()); };
  const localIso = at => { const x = new Date(at); return iso(x.getFullYear(), x.getMonth(), x.getDate()); };
  function dateWords(s) {
    const [y, m, d] = s.split('-').map(Number);
    return `${d} ${MONTHS_GEN[m - 1]}${y !== T.y ? ' ' + y : ''}, ${WD[(new Date(utc(y, m - 1, d)).getUTCDay() + 6) % 7]}`;
  }

  // ---------- возраст ----------
  // День рождения из ТЗ; сервер может прислать другой через /api/me, тогда он запоминается на телефоне.
  const BIRTH_DEFAULT = '2000-01-01';
  const BIRTH_KEY = 'lc.birth';
  let birthIso = BIRTH_DEFAULT;
  let B = null; // { y, m, d } день рождения
  let L = null; // { k: индекс идущего года жизни, frac: доля этого года (с точностью до минут), days, sinceBday }
  function storedBirth() {
    try { const s = localStorage.getItem(BIRTH_KEY); if (/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s; } catch (_) {}
    return BIRTH_DEFAULT;
  }

  const bdayMs = y => utc(y, B.m, B.d);
  function lifeIndex(ms, y) { return y - B.y - (ms < bdayMs(y) ? 1 : 0); }
  function initLife(birth) {
    birthIso = birth;
    const [y, m, d] = birth.split('-').map(Number);
    B = { y, m: m - 1, d };
    const k = lifeIndex(T.ms, T.y);
    const a = bdayMs(B.y + k), b = bdayMs(B.y + k + 1);
    L = { k, frac: (T.ms + T.frac * DAY - a) / (b - a), days: Math.round((T.ms - utc(B.y, B.m, B.d)) / DAY), sinceBday: Math.round((T.ms - a) / DAY) };
  }
  // доля прожитого в отрезке лет жизни [from, from+len)
  const fill = (from, len) => clamp((L.k + L.frac - from) / len, 0, 1);
  const stateOf = (from, len) => L.k >= from + len ? 'lived' : L.k < from ? 'future' : 'cur';

  // ---------- API ----------
  // Слои 1–6 считаются на клиенте; сервер нужен для квестов, шкал, итогов и цвета клеток.
  // Доступ: в Telegram — подпись initData; в браузере (Safari, иконка на экране «Домой») — токен входа
  // из одноразовой ссылки, которую бот присылает в личку (хранится в localStorage этого телефона).
  const API_TIMEOUT = 12000;
  const SESSION_KEY = 'lc.session';
  const OPEN_API = new Set(['/api/login', '/api/login/request']); // без входа
  const store = {
    get: k => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (_) {} },
  };
  const tgInit = () => (tg && tg.initData) || '';
  // Адрес API. Обычно свой (страница пришла с того же адреса). В копии на GitHub Pages основной адрес зашит —
  // постоянный (Tailscale Funnel, window.LC_API_PRIMARY), с него страница начинает без лишних запросов.
  // Запасной — url.json (window.LC_API_DISCOVERY): если постоянный лежит дольше пары минут, tunnel.sh поднимает
  // временный туннель и публикует его адрес туда (CDN Pages обновляется за ~30 с). Поэтому адрес перечитывается:
  // при каждой ошибке связи, при возврате в приложение и не реже раза в минуту перед запросом.
  const DISCOVERY = window.LC_API_DISCOVERY || '';
  const PRIMARY = /^https:\/\/[\w.-]+$/.test(window.LC_API_PRIMARY || '') ? window.LC_API_PRIMARY : '';
  const BASE_TTL = 60000;
  let apiBase = PRIMARY, baseAt = PRIMARY ? Date.now() : 0, baseReq = null;
  function findBase(fresh) {
    if (!DISCOVERY) return Promise.resolve('');
    if (apiBase && !fresh && Date.now() - baseAt < BASE_TTL) return Promise.resolve(apiBase);
    if (baseReq) return baseReq;
    const ctl = window.AbortController ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), 8000);
    baseReq = (async () => {
      try {
        const j = await (await fetch(DISCOVERY + '?t=' + Date.now(), { cache: 'no-store', signal: ctl ? ctl.signal : undefined })).json();
        if (/^https:\/\/[\w.-]+$/.test(j.url || '')) { apiBase = j.url; baseAt = Date.now(); store.set('lc.api', apiBase); }
      } catch (_) {}
      return apiBase || (apiBase = PRIMARY || store.get('lc.api'));
    })().finally(() => { if (timer) clearTimeout(timer); baseReq = null; });
    return baseReq;
  }
  let staleShown = false;
  async function request(path, body, again) {
    const headers = {};
    if (tgInit()) headers['X-Tg-Init-Data'] = tgInit();
    else if (store.get(SESSION_KEY)) headers.Authorization = 'Bearer ' + store.get(SESSION_KEY);
    else if (!OPEN_API.has(path)) { const e = new Error('no login'); e.kind = 'login'; throw e; }
    const base = await findBase();
    const ctl = window.AbortController ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), API_TIMEOUT);
    const opt = { headers, signal: ctl ? ctl.signal : undefined, cache: 'no-store' };
    if (body) { opt.method = 'POST'; headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let r;
    try {
      if (DISCOVERY && !base) throw new Error('no base');
      r = await fetch(base + path, opt);
    } catch (err) {
      // копия на Pages: туннель мог смениться — перечитать адрес и повторить один раз (и после таймаута:
      // мёртвый туннель иногда не отвечает вовсе)
      if (DISCOVERY && !again && (await findBase(true)) !== base) return request(path, body, true);
      const e = new Error('network');
      e.kind = ctl && ctl.signal.aborted ? 'timeout' : navigator.onLine === false ? 'offline' : 'network';
      if (!OPEN_API.has(path)) healSoon();
      throw e;
    } finally { if (timer) clearTimeout(timer); }
    if (DISCOVERY && !again && r.status >= 500 && (await findBase(true)) !== base) return request(path, body, true);
    // service worker не достучался и отдал сохранённый ответ — возможно, туннель уже на новом адресе
    if (DISCOVERY && !again && r.headers.get('X-LC-Cached') && (await findBase(true)) !== base) return request(path, body, true);
    let data = null;
    try { data = await r.json(); } catch (_) {}
    if (!r.ok) {
      if (r.status >= 500 && !OPEN_API.has(path)) healSoon();
      const e = new Error('http ' + r.status);
      e.status = r.status; e.kind = r.status === 401 && !OPEN_API.has(path) ? 'auth' : 'http'; e.msg = data && data.message;
      // вход из браузера больше не действует — забыть его и попросить войти заново
      if (r.status === 401 && headers.Authorization && !OPEN_API.has(path)) { store.set(SESSION_KEY, ''); e.kind = 'login'; }
      throw e;
    }
    if (!data) { const e = new Error('bad json'); e.kind = 'http'; e.status = r.status; throw e; }
    if (r.headers.get('X-LC-Cached')) {
      if (!staleShown) { staleShown = true; setTimeout(() => netBanner('Нет связи с сервером — показаны сохранённые данные.'), 0); }
      healSoon();
    } else if (staleShown || healTries) setTimeout(healed, 0);
    return data;
  }
  const api = path => request(path);
  const post = (path, body) => request(path, body);
  const loadRange = (from, to) => api(`/api/range?from=${from}&to=${to}&today=${T.iso}`).then(r => r.days || {});

  // понятное сообщение на русском для любой ошибки чтения
  function errText(err, what) {
    const k = err && err.kind;
    if (k === 'login') return `Нужен вход — ${what} не загрузились.`;
    if (k === 'auth') return `Telegram-подпись не принята или устарела — ${what} не загрузились. Закрой календарь и открой заново из чата.`;
    if (k === 'offline') return `Нет интернета — ${what} не загрузились.`;
    if (k === 'timeout') return `Сервер не ответил за ${API_TIMEOUT / 1000} секунд — ${what} не загрузились.`;
    if (k === 'network') return `Нет связи с сервером календаря — ${what} не загрузились.`;
    if (err && err.status >= 500) return `Сервер не смог прочитать данные (ошибка ${err.status}) — ${what} не загрузились.`;
    return `${what[0].toUpperCase() + what.slice(1)} не загрузились${err && err.status ? ' (ошибка ' + err.status + ')' : ''}.`;
  }
  // и для ошибки записи
  function writeErr(err) {
    const k = err && err.kind;
    if (k === 'login') return 'Чтобы записывать, нужен вход.';
    if (k === 'auth') return tgInit() ? 'Telegram-подпись не принята или устарела — не сохранилось. Закрой календарь и открой заново.' : 'Вход не принят — не сохранилось.';
    if (err && err.msg) return err.msg;
    if (k === 'offline') return 'Нет интернета — не сохранилось.';
    if (k === 'timeout') return 'Сервер не ответил — не сохранилось. Попробуй ещё раз.';
    if (k === 'network') return 'Нет связи с сервером — не сохранилось.';
    return 'Не сохранилось' + (err && err.status ? ` (ошибка ${err.status})` : '') + '.';
  }
  function retryLine(text, again, label) {
    const p = h('div', 'empty err', text + ' ');
    if (again) { const a = h('span', 'link', label || 'Повторить'); a.onclick = again; p.append(a); }
    return p;
  }

  // ---------- всплывашки: подсказка, лист снизу, подтверждение ----------
  let toastTimer = 0;
  function toast(text, ms) {
    let el = document.getElementById('toast');
    if (!el) { el = h('div', 'toast'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); }
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), ms || 2800);
  }
  function haptic(kind) {
    if (!(tg && tg.HapticFeedback && tg.isVersionAtLeast && tg.isVersionAtLeast('6.1'))) return;
    try { kind === 'light' ? tg.HapticFeedback.impactOccurred('light') : tg.HapticFeedback.notificationOccurred(kind); } catch (_) {}
  }
  // «+10 Стратегия» взлетает от элемента
  function floatText(el, text, minus) {
    const r = el.getBoundingClientRect();
    const f = h('div', 'xpfloat' + (minus ? ' minus' : ''), text);
    f.style.left = r.left + r.width / 2 + 'px';
    f.style.top = r.top + Math.min(r.height / 2, 40) + 'px';
    document.body.append(f);
    setTimeout(() => f.remove(), 1900);
  }

  let sheet = null; // открытый лист снизу: { el, onClose }
  function openSheet(title, build, onClose) {
    closeSheet();
    const t = document.getElementById('toast');
    if (t) t.classList.remove('on'); // старая подсказка не должна лечь на кнопки листа
    const ov = h('div', 'overlay'), box = h('div', 'sheet'), body = h('div', 'sh-body');
    if (title) box.append(h('div', 'sh-title', title));
    box.append(body);
    build(body);
    ov.append(box);
    ov.addEventListener('click', ev => { if (ev.target === ov) closeSheet(); });
    document.body.append(ov);
    sheet = { el: ov, onClose };
    chrome(false);
    requestAnimationFrame(() => ov.classList.add('on'));
  }
  function closeSheet() {
    if (!sheet) return false;
    const s = sheet;
    sheet = null;
    s.el.remove();
    chrome(false);
    if (s.onClose) s.onClose();
    return true;
  }
  // подтверждение своим листом (одинаково в Telegram и в браузере); true — согласились
  function ask(text, okText) {
    return new Promise(resolve => {
      let yes = false;
      openSheet(null, body => {
        body.append(h('div', 'ask', text));
        const row = h('div', 'btns');
        const bNo = h('button', 'btn', 'Не надо'), bYes = h('button', 'btn main', okText);
        bNo.onclick = () => closeSheet();
        bYes.onclick = () => { yes = true; closeSheet(); };
        row.append(bNo, bYes);
        body.append(row);
      }, () => resolve(yes));
    });
  }
  // летопись: итоги дней отрезка, тап — в день
  function chronicle(title, days) {
    const list = Object.entries(days).filter(([, x]) => x.sum).sort((a, b) => (a[0] < b[0] ? 1 : -1));
    openSheet(title, body => {
      if (!list.length) body.append(h('div', 'empty', 'Итогов пока нет.'));
      list.forEach(([d, x]) => {
        const it = h('div', 'chr');
        it.append(h('div', 'cd', dateWords(d)), h('div', 'ct', x.sum));
        it.onclick = () => { closeSheet(); goTo(pathTo(d)); };
        body.append(it);
      });
    });
  }
  function chronicleButton(cls) {
    const b = h('button', cls, 'Летопись');
    b.hidden = true;
    b.set = (title, days) => {
      const n = Object.values(days).filter(x => x.sum).length;
      b.textContent = `Летопись · ${n}`;
      b.hidden = !n;
      b.onclick = () => chronicle(title, days);
    };
    return b;
  }

  // ---------- слои ----------
  const keyOf = e => ({ quarters: 'scale', pentads: 'q' + e.q, years: 'p' + e.p, year: 'y' + e.k, month: 'm' + e.m, day: 'd' + e.date, codex: 'codex' }[e.t]);
  const same = (a, b) => a.t === b.t && keyOf(a) === keyOf(b) && a.y === b.y;

  function tappable(el, entry) { el.classList.add('tap'); el._go = entry; el.dataset.k = keyOf(entry); return el; }

  // маркер «сейчас»: светящаяся точка (на делении 100 лет) или линия (в клетке / полосе) на доле f по горизонтали
  function nowMark(cls, f) { const i = h('i', cls); i.style.left = pct(f); return i; }

  function head(e) {
    const age = `${L.k} ${plural(L.k, ['год', 'года', 'лет'])} ${L.sinceBday} ${plural(L.sinceBday, ['день', 'дня', 'дней'])}`;
    if (e.t === 'century') return ['100 лет', `прожито ${age} · ${(fill(0, 100) * 100).toFixed(1).replace('.', ',')}%`];
    if (e.t === 'quarters') return ['Четверти', `ты в ${Math.floor(L.k / 25) + 1}-й из четырёх`];
    if (e.t === 'pentads') return [`${e.q * 25}–${e.q * 25 + 25} лет`, `${B.y + e.q * 25}–${B.y + e.q * 25 + 25} · пять пятилеток`];
    if (e.t === 'years') return [`${e.p * 5}–${e.p * 5 + 5} лет`, `${B.y + e.p * 5}–${B.y + e.p * 5 + 5} · пять лет жизни`];
    if (e.t === 'year') return [String(e.y), `${e.k + 1}-й год жизни · ДР ${B.d} ${MONTHS_GEN[B.m]}`];
    if (e.t === 'month') return [`${MONTHS[e.m]} ${e.y}`, e.y === T.y && e.m === T.m ? `сегодня ${T.d} ${MONTHS_GEN[T.m]}` : ''];
    if (e.t === 'day') {
      const [y, m, d] = e.date.split('-').map(Number);
      const ms = utc(y, m - 1, d);
      const n = Math.round((ms - utc(B.y, B.m, B.d)) / DAY) + 1;
      const wd = WD_FULL[(new Date(ms).getUTCDay() + 6) % 7];
      return [`${d} ${MONTHS_GEN[m - 1]} ${y}`, `${wd} · ${n}-й день жизни${e.date === T.iso ? ' · сегодня' : ''}`];
    }
    if (e.t === 'codex') return ['Кодекс', 'лор и механика игры «Жизнь»'];
    return ['', ''];
  }

  // 100 лет: 0 внизу, 100 наверху; прожитое заливается снизу вверх
  function vCentury() {
    const v = h('div', 'view');
    const c = h('div', 'century');
    const ages = h('div', 'ages'), years = h('div', 'years');
    for (let i = 4; i >= 0; i--) { ages.append(h('span', '', String(i * 25))); years.append(h('span', '', String(B.y + i * 25))); }
    const scale = tappable(h('div', 'scale'), { t: 'quarters' });
    for (let q = 3; q >= 0; q--) {
      const band = h('div', 'band');
      for (let i = q * 25 + 24; i >= q * 25; i--) {
        const t = h('div', 'tick' + (i < L.k ? ' lived' : i === L.k ? ' now' : ''));
        if (i === L.k) {
          t.style.setProperty('--f', pct(L.frac));
          t.dataset.here = 'ты здесь';
          t.append(nowMark('nowdot', L.frac));
        }
        band.append(t);
      }
      scale.append(band);
    }
    c.append(ages, scale, years);
    v.append(c, h('div', 'hint', `идёт ${L.k + 1}-й год · тап, чтобы приблизить`));
    v._tick = () => {
      const t = v.querySelector('.tick.now');
      if (t) { t.style.setProperty('--f', pct(L.frac)); t.querySelector('.nowdot').style.left = pct(L.frac); }
    };
    return v;
  }

  function card(entry, big, small, st, right) {
    const c = tappable(h('div', 'card ' + st), entry);
    const row = h('div', 'row');
    row.append(h('div', 'big', big), h('div', 'small', right));
    c.append(row, h('div', 'small', small));
    return c;
  }
  const stWord = { lived: 'прожито', cur: 'ты здесь', future: 'впереди' };

  function cells(from, count, group) {
    const box = h('div', 'cells');
    let grp = null;
    for (let i = 0; i < count; i++) {
      if (i % group === 0) { grp = h('div', 'grp'); box.append(grp); }
      const k = from + i;
      const c = h('div', 'cell' + (k < L.k ? ' lived' : k === L.k ? ' now' : ''));
      c.dataset.age = k; // год жизни клетки — по нему ставится флажок срока цели
      if (k === L.k) { c.style.setProperty('--f', pct(L.frac)); c.append(nowMark('nowline', L.frac)); }
      grp.append(c);
    }
    return box;
  }

  // четверти, пятилетки, годы: карточки стопкой, прошлое внизу, будущее наверху
  function vQuarters() {
    const v = h('div', 'view'), s = h('div', 'stack');
    for (let q = 3; q >= 0; q--) {
      const st = stateOf(q * 25, 25);
      const c = card({ t: 'pentads', q }, `${q * 25}–${q * 25 + 25}`, `${B.y + q * 25}–${B.y + q * 25 + 25}`, st, stWord[st]);
      c.append(cells(q * 25, 25, 5));
      s.append(c);
    }
    v.append(s);
    return v;
  }

  function vPentads(e) {
    const v = h('div', 'view'), s = h('div', 'stack');
    for (let i = 4; i >= 0; i--) {
      const p = e.q * 5 + i, st = stateOf(p * 5, 5);
      const c = card({ t: 'years', p }, `${p * 5}–${p * 5 + 5}`, `${B.y + p * 5}–${B.y + p * 5 + 5}`, st, stWord[st]);
      c.append(cells(p * 5, 5, 5));
      s.append(c);
    }
    v.append(s);
    return v;
  }

  function vYears(e) {
    const v = h('div', 'view'), s = h('div', 'stack');
    for (let i = 4; i >= 0; i--) {
      const k = e.p * 5 + i, st = stateOf(k, 1);
      const y = k === L.k ? T.y : B.y + k;
      const c = card({ t: 'year', k, y }, `${k + 1}-й год`,
        `${pad(B.d)}.${pad(B.m + 1)}.${B.y + k} – ${B.y + k + 1}`, st,
        st === 'cur' ? `${Math.round(L.frac * 100)}%` : stWord[st]);
      const bar = h('div', 'bar'), f = h('i');
      f.style.width = pct(fill(k, 1));
      bar.append(f);
      if (st === 'cur') bar.append(nowMark('nowline', L.frac));
      c.append(bar);
      s.append(c);
    }
    v.append(s);
    return v;
  }

  // год 4×3: кварталы снизу вверх (I внизу, IV наверху), дни окрашены тепловой картой
  function vYear(e) {
    const v = h('div', 'view');
    // год жизни лежит на двух календарных годах — переключатель
    const chips = h('div', 'chips');
    [B.y + e.k, B.y + e.k + 1].forEach(y => {
      const c = h('button', 'chip' + (y === e.y ? ' on' : ''), String(y));
      c.onclick = () => { if (y !== e.y) swap({ t: 'year', k: e.k, y }); };
      chips.append(c);
    });
    const chr = chronicleButton('chip chron');
    chips.append(chr);
    const g = h('div', 'yeargrid');
    const birthMs = utc(B.y, B.m, B.d), lifeA = bdayMs(B.y + e.k), lifeB = bdayMs(B.y + e.k + 1);
    const dotBy = {}, monBy = {};
    for (let q = 3; q >= 0; q--) {
      g.append(h('div', 'qlabel', ['I', 'II', 'III', 'IV'][q]));
      for (let j = 0; j < 3; j++) {
        const m = q * 3 + j;
        const first = utc(e.y, m, 1), n = new Date(utc(e.y, m + 1, 0)).getUTCDate();
        const isCur = e.y === T.y && m === T.m;
        const mon = tappable(h('div', 'mon' + (isCur ? ' cur' : first > T.ms ? ' future' : '')), { t: 'month', y: e.y, m });
        monBy[m] = mon;
        mon.append(h('div', 'name', MONTHS[m]));
        const dots = h('div', 'dots');
        const off = (new Date(first).getUTCDay() + 6) % 7;
        for (let i = 0; i < off; i++) dots.append(h('i', 'x'));
        for (let d = 1; d <= n; d++) {
          const ms = utc(e.y, m, d);
          const c = [ms < birthMs ? 'pre' : ms < T.ms ? 'past' : ms === T.ms ? 'today' : ''];
          if (m === B.m && d === B.d && ms >= birthMs) c.push('bday');
          if (ms < lifeA || ms >= lifeB) c.push('out');
          const dot = h('i', c.join(' '));
          if (ms <= T.ms && ms >= birthMs) dotBy[iso(e.y, m, d)] = dot;
          dots.append(dot);
        }
        mon.append(dots);
        g.append(mon);
      }
    }
    const lg = h('div', 'legend');
    const l1 = h('span'); l1.append(h('b', 'bd'), 'день рождения');
    const l2 = h('span'); l2.append(h('b', 'td'), 'сегодня');
    const l3 = h('span', '', `ярко — ${e.k + 1}-й год жизни · цвет — квесты и настроение`);
    lg.append(l1, l2, l3);
    const note = h('div', 'legend err');
    note.hidden = true;
    v.append(chips, g, lg, note);
    // месяц со сменами — тонкая метка внизу клетки (без деталей)
    loadShifts(`${e.y}-01-01`, `${e.y}-12-31`).then(list => {
      const months = new Set();
      list.forEach(s => {
        for (let d = shIso(s.a); d <= shIso(s.b - 1); d = isoMs(msOf(d) + DAY)) if (d.slice(0, 4) === String(e.y)) months.add(Number(d.slice(5, 7)) - 1);
      });
      months.forEach(m => {
        const t = h('i', 'shm');
        t.title = 'есть смены';
        monBy[m].append(t);
        monBy[m].setAttribute('aria-label', `${MONTHS[m]}: есть смены`);
      });
      if (months.size) { const l4 = h('span'); l4.append(h('b', 'shm'), 'есть смены'); lg.append(l4); }
    }).catch(() => {});
    loadRange(`${e.y}-01-01`, `${e.y}-12-31`).then(days => {
      Object.entries(days).forEach(([d, x]) => {
        const col = dotBy[d] && Heat.color(x);
        if (col) { dotBy[d].style.background = col; dotBy[d].classList.add('heat'); }
      });
      chr.set(`Летопись ${e.y}`, days);
    }).catch(err => { if (err.kind !== 'login') { note.textContent = errText(err, 'цвета дней'); note.hidden = false; } });
    return v;
  }

  // ---------- смены и дорога (v4) ----------
  // Смена — полоса на шкале суток ровно по своим часам: низ = начало / 24, верх = конец / 24. Сутки режутся по Екатеринбургу
  // (UTC+5, перехода на летнее время там нет), а не по поясу телефона: смены вносятся по местному времени Karma.
  // Ночная 20–08 — верхняя шестая клетки первой даты и нижняя треть следующей.
  const SH_OFF = 5 * 3600e3;
  const SH_KIND = { day: { word: 'день', icon: '☀' }, night: { word: 'ночь', icon: '☾' }, travel: { word: 'дорога', icon: '⇢' } };
  const shStart = date => Date.parse(date + 'T00:00:00Z') - SH_OFF; // начало суток date по UTC+5
  const shIso = ms => new Date(ms + SH_OFF).toISOString().slice(0, 10);
  const shHm = ms => new Date(ms + SH_OFF).toISOString().slice(11, 16);
  const loadShifts = (from, to) => api(`/api/shifts?from=${from}&to=${to}`).then(r => (r.shifts || [])
    .map(x => ({ ...x, a: Date.parse(x.startsAt), b: Date.parse(x.endsAt) })).filter(x => x.b > x.a));
  // куски смен в сутках date: f0…f1 — доли суток снизу; cont — смена началась раньше, more — кончится позже
  function shiftPieces(list, date) {
    const d0 = shStart(date), d1 = d0 + DAY;
    return list.filter(s => s.a < d1 && s.b > d0)
      .map(s => ({ s, f0: (Math.max(s.a, d0) - d0) / DAY, f1: (Math.min(s.b, d1) - d0) / DAY, cont: s.a < d0, more: s.b > d1 }));
  }
  const shLive = s => { const t = Date.now(); return t >= s.a && t < s.b; };
  // «Смена 20:00–08:00 (ночь, продолжение с 23.12)», «Дорога Нягань → Екб 15:00–07:30 (до 20.12)»;
  // варианты от полного к короткому — для подписи на шкале суток, где места мало
  function shiftLabels(p) {
    const s = p.s, k = SH_KIND[s.kind] || { word: s.kind, icon: '•' };
    const name = s.title || (s.kind === 'travel' ? 'Дорога' : 'Смена');
    const time = `${shHm(s.a)}–${shHm(s.b)}`;
    const note = [];
    if (s.kind !== 'travel' && !name.toLowerCase().includes(k.word)) note.push(k.word);
    if (p.cont) note.push('продолжение с ' + dm(shIso(s.a)));
    if (p.more && !p.cont) note.push('до ' + dm(shIso(s.b - 1)));
    const full = `${name} ${time}${note.length ? ` (${note.join(', ')})` : ''}`;
    return [full, `${name} ${time}`, `${k.icon} ${time}`, k.icon];
  }
  // полоса куска смены: в клетке месяца и на шкале суток одна и та же
  function shiftBar(p, cls) {
    const b = h('i', `${cls} k-${SH_KIND[p.s.kind] ? p.s.kind : 'other'}${p.cont ? ' cont' : ''}${p.more ? ' more' : ''}`);
    b.style.bottom = pct(p.f0);
    b.style.height = pct(p.f1 - p.f0);
    b._sh = p.s;
    b.classList.toggle('live', shLive(p.s));
    return b;
  }
  // «сейчас внутри смены» — раз в минуту
  const shiftTick = root => root.querySelectorAll('.shift, .dsh, .shrow').forEach(b => b.classList.toggle('live', !!b._sh && shLive(b._sh)));
  function shiftLegend() {
    const lg = h('div', 'legend shleg');
    [['day', '☀ день'], ['night', '☾ ночь'], ['travel', 'дорога']].forEach(([k, t]) => {
      const x = h('span'); x.append(h('b', 'sh k-' + k), t); lg.append(x);
    });
    return lg;
  }

  // месяц: каждая клетка — мини-шкала дня (прошедшие залиты, сегодня — на долю суток), цвет — тепловая карта
  function vMonth(e) {
    const v = h('div', 'view');
    const wd = h('div', 'wd');
    WD.forEach(w => wd.append(h('span', '', w)));
    const days = h('div', 'days');
    const first = utc(e.y, e.m, 1), n = new Date(utc(e.y, e.m + 1, 0)).getUTCDate();
    const off = (new Date(first).getUTCDay() + 6) % 7;
    // текущая неделя: рамка на всю строку под днями (абсолютная, в ячейках сетки не участвует)
    if (e.y === T.y && e.m === T.m) {
      const wk = h('div', 'week');
      wk.style.gridRow = (Math.floor((off + T.d - 1) / 7) + 1) + ' / span 1';
      days.append(wk);
    }
    for (let i = 0; i < off; i++) days.append(h('span'));
    const byDate = {};
    for (let d = 1; d <= n; d++) {
      const ms = utc(e.y, e.m, d), date = iso(e.y, e.m, d);
      const kind = ms === T.ms ? 'today' : ms < T.ms ? 'past' : 'future';
      const wk = e.y === T.y && e.m === T.m && Math.floor((off + d - 1) / 7) === Math.floor((off + T.d - 1) / 7);
      const c = tappable(h('div', 'day ' + kind + (wk ? ' wk' : '') + (e.m === B.m && d === B.d ? ' bday' : '')), { t: 'day', date });
      const f = h('i', 'fill');
      if (kind !== 'future') f.style.height = kind === 'past' ? '100%' : pct(T.frac);
      c.append(f, h('span', 'dn', String(d)), h('div', 'm'));
      byDate[date] = c;
      days.append(c);
    }
    const legend = h('div', 'legend');
    const l1 = h('span'); l1.append(h('b', 'q'), 'квесты');
    const l2 = h('span'); l2.append(h('b', 's'), 'замеры');
    const l3 = h('span'); l3.append(h('b', 'n'), 'итог');
    const l4 = h('span'); l4.append(h('b', 'c'), 'когерентность'); // v8: только если в месяце был бафф
    l4.hidden = true;
    const chr = chronicleButton('chip chron');
    legend.append(l1, l2, l3, l4, chr);
    // v7: образец шкалы фиолета (--heat-legend) — от «ничего не закрыто» к «всё закрыто»
    const legend2 = h('div', 'legend lheat');
    const lh = h('span'); lh.append(h('b', 'hs'), 'заливка — доля закрытых квестов, яркость — настроение');
    legend2.append(lh);
    const note = h('div', 'legend err');
    note.hidden = true;
    v.append(wd, days, legend, legend2, note);
    // смены: полосы поверх заливки; легенда — только если в месяце есть смены
    loadShifts(iso(e.y, e.m, 1), iso(e.y, e.m, n)).then(list => {
      let any = false;
      Object.entries(byDate).forEach(([d, c]) => {
        const ps = shiftPieces(list, d);
        if (!ps.length) return;
        any = true;
        c.classList.add('hassh');
        ps.forEach(p => c.insertBefore(shiftBar(p, 'shift'), c.children[1]));
        c.setAttribute('aria-label', `${Number(d.slice(8))}: ${ps.map(p => shiftLabels(p)[0]).join('; ')}`);
      });
      if (any) legend.before(shiftLegend());
    }).catch(() => {}); // нет смен — месяц как раньше
    loadRange(iso(e.y, e.m, 1), iso(e.y, e.m, n)).then(r => {
      Object.entries(r).forEach(([d, x]) => {
        const c = byDate[d];
        if (!c) return;
        const box = c.querySelector('.m');
        if (x.q) box.append(h('b', 'q'));
        if (x.n) box.append(h('b', 's'));
        if (x.sum) box.append(h('b', 'n'));
        if (x.coh) { box.append(h('b', 'c')); l4.hidden = false; c.classList.add('coh'); }
        const col = d <= T.iso && Heat.color(x);
        if (col) { c.style.setProperty('--heat', col); c.classList.add('heat'); }
      });
      chr.set(`Летопись · ${MONTHS[e.m].toLowerCase()} ${e.y}`, r);
    }).catch(err => { note.textContent = errText(err, 'отметки и цвета дней'); note.hidden = false; });
    // сегодняшняя клетка растёт раз в минуту
    v._tick = () => { const c = byDate[T.iso]; if (c && c.classList.contains('today')) c.firstChild.style.height = pct(T.frac); shiftTick(v); };
    return v;
  }

  // ---------- день ----------
  const ST = { open: 'открыт', closed: 'закрыт', burned: 'сгорел' };

  function questBox(q, date) {
    const box = h('div', 'quest'), qh = h('div', 'qh');
    const st = ST[q.status] ? q.status : 'burned';
    const when = q.statusDate && q.statusDate !== date ? ' ' + dm(q.statusDate) : '';
    const by = st === 'closed' && q.closedBy ? (q.closedBy.source === 'chat' ? ' · в чате' : ' · тапом') : '';
    qh.append(h('div', 'qn', q.name), h('div', 'st ' + st, ST[st] + when + by));
    box.append(qh);
    // квест привязан к цели: 🔗 — цепочка «день → месяц → год → … → 100 лет»
    if (q.goal) {
      const l = h('button', 'qlink s-' + q.goal.sphere, '🔗 ' + q.goal.title);
      l.setAttribute('aria-label', 'Цепочка целей квеста');
      l.onclick = ev => { ev.stopPropagation(); openChain(q, date); };
      box.append(l);
    }
    if (q.text) box.append(h('div', 'qt', q.text));
    const p = h('div', 'qp');
    p.append(h('b', '', 'Закрыто, если '), q.passport || 'паспорт не записан');
    box.append(p);
    const meta = [];
    if (q.sphere) meta.push(q.sphere);
    if (q.minutes) meta.push(q.minutes + ' мин');
    if (q.window) meta.push(q.window);
    if (q.reward && q.reward.length) meta.push(q.reward.join(', '));
    if (q.carried) meta.push(q.issued ? 'выдан ' + dm(q.issued) : 'перенесён с прошлых дней');
    if (q.implicit) meta.push('не закрыт в срок');
    if (meta.length) box.append(h('div', 'qm', meta.join(' · ')));
    return box;
  }

  // шкала суток: 00 внизу, 24 наверху; залита до «сейчас»; точки — события дня
  function dayScale(date) {
    const el = h('div', 'dscale noswipe'), lab = h('div', 'dlab'), tr = h('div', 'dtrack');
    const fl = h('i', 'dfill'), dots = h('div', 'ddots'), now = h('i', 'dnow');
    ['24', '18', '12', '06', '00'].forEach(x => lab.append(h('span', '', x)));
    tr.append(fl, dots, now);
    el.append(lab, tr);
    const tick = () => {
      fl.style.height = date < T.iso ? '100%' : date > T.iso ? '0%' : pct(T.frac);
      now.hidden = date !== T.iso;
      now.style.bottom = pct(T.frac);
    };
    tick();
    // смены: полоса на треке и подписанный блок рядом (подпись — самая полная, что влезает)
    const col = h('div', 'dshifts');
    let blocks = [];
    function fit() {
      blocks.forEach(b => {
        for (const t of b._labels) { b.firstChild.textContent = t; if (b.scrollHeight <= b.clientHeight + 1) break; }
      });
    }
    if (window.ResizeObserver) new ResizeObserver(fit).observe(tr);
    return {
      el, tick,
      shifts(pieces) {
        tr.querySelectorAll('.shift').forEach(x => x.remove());
        blocks = pieces.map(p => {
          tr.insertBefore(shiftBar(p, 'shift'), dots);
          const b = shiftBar(p, 'dsh');
          b._labels = shiftLabels(p);
          b.append(h('span'));
          b.setAttribute('aria-label', b._labels[0]);
          b.onclick = ev => { ev.stopPropagation(); toast(b._labels[0], 3600); };
          return b;
        });
        col.replaceChildren(...blocks);
        el.classList.toggle('wsh', pieces.length > 0);
        if (pieces.length && !col.parentNode) el.append(col);
        requestAnimationFrame(fit);
      },
      set(list) {
        dots.replaceChildren(...list.map(x => {
          const d = h('i', 'dd ' + x.kind);
          d.style.bottom = pct(x.f);
          d.title = hhmm(x.at) + ' · ' + x.text;
          d.onclick = ev => { ev.stopPropagation(); toast(hhmm(x.at) + ' · ' + x.text); };
          return d;
        }));
      },
    };
  }

  const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); return e; };

  // мини-график шкалы за день: x — время суток, y — значение 1–10
  function miniChart(el, rows, date) {
    const box = h('div', 'mi');
    el.replaceChildren(box);
    if (date === T.iso) box.append(nowMark('mnow', T.frac));
    if (!rows.length) return;
    const pts = rows.map(r => ({ x: clamp(dayFrac(date, r.created_at), 0, 1), y: (r.value - 1) / 9 }));
    if (pts.length > 1) {
      const svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
      svg.append(svgEl('polyline', { points: pts.map(p => `${(p.x * 100).toFixed(2)},${(100 - p.y * 100).toFixed(2)}`).join(' '), 'vector-effect': 'non-scaling-stroke' }));
      box.append(svg);
    }
    pts.forEach((p, i) => {
      const d = h('i', 'pt' + (i === pts.length - 1 ? ' last' : ''));
      d.style.left = pct(p.x); d.style.bottom = pct(p.y);
      box.append(d);
    });
  }

  function vDay(e) {
    const v = h('div', 'view dayview');
    const grid = h('div', 'daygrid'), col = h('div', 'dcol');
    const ds = dayScale(e.date);
    const sq = h('div', 'sec'), ss = h('div', 'sec'), sm = h('div', 'sec');
    const sb = h('div', 'sec buffs'), sr = h('div', 'sec relapses'); // v8: баффы (над квестами) и срывы с триггерами
    sb.hidden = sr.hidden = true;
    const hq = h('h3', '', 'Квесты'), hs = h('h3', '', 'Состояние'), hm = h('h3', '', 'Итог дня');
    const shl = h('div', 'shlist');
    shl.hidden = true;
    col.append(shl, sb, sq, sr, ss, sm);
    grid.append(ds.el, col);
    v.append(grid);
    // смены этого дня (сутки по UTC+5): блоки на шкале и строки над квестами; не загрузились — день без них
    loadShifts(e.date, e.date).then(list => {
      const ps = shiftPieces(list, e.date);
      ds.shifts(ps);
      grid.classList.toggle('wsh', ps.length > 0);
      shl.replaceChildren(...ps.map(p => {
        const r = shiftBar(p, 'shrow');
        r.style.bottom = r.style.height = '';
        r.textContent = `${(SH_KIND[p.s.kind] || { icon: '•' }).icon} ${shiftLabels(p)[0]}`;
        if (p.s.note) r.append(h('span', 'shnote', ' · ' + p.s.note));
        return r;
      }));
      shl.hidden = !ps.length;
    }).catch(() => {});
    const future = e.date > T.iso;
    let data = null, pending = false;
    v._tick = () => { ds.tick(); shiftTick(v); v.querySelectorAll('.mini .mnow').forEach(x => { x.style.left = pct(T.frac); }); if (data) fillBuffs(); };

    const scaleName = slug => ((data.scales || []).find(s => s.slug === slug) || { name: slug }).name;

    // точки на шкале суток
    function marks() {
      const list = [];
      (data.events || []).forEach(x => {
        const f = dayFrac(e.date, x.ts);
        if (f >= 0 && f < 1) list.push({ f, at: x.ts, kind: 'q', text: `закрыт квест «${x.name || '?'}»${x.source === 'chat' ? ' (в чате)' : ''}` });
      });
      (data.states || []).forEach(x => {
        const f = dayFrac(e.date, x.created_at);
        if (f < 0 || f >= 1) return;
        list.push(x.scale === 'summary'
          ? { f, at: x.created_at, kind: 'n', text: 'записан итог дня' }
          : { f, at: x.created_at, kind: 's', text: `${scaleName(x.scale)}: ${x.value}` });
      });
      ds.set(list);
    }

    const load = silent => {
      if (!silent) {
        sq.replaceChildren(hq, h('div', 'skel'), h('div', 'skel'));
        ss.replaceChildren(hs, h('div', 'skel'), h('div', 'skel'));
        sm.replaceChildren(hm, h('div', 'skel'));
      }
      return api(`/api/day?date=${e.date}&today=${T.iso}`).then(r => {
        const keepStates = silent && data;
        data = r;
        if (keepStates) data.states = keepStates.states; // замеры и итог правятся на месте, их не перерисовываем
        fillQuests();
        fillBuffs();
        fillRelapses();
        if (!silent) { fillStates(); fillSummary(); }
        marks();
      }, err => {
        if (silent) { toast(errText(err, 'квесты')); return; }
        sq.replaceChildren(hq, err.kind === 'login' ? retryLine(errText(err, 'квесты и шкалы'), loginSheet, 'Войти')
          : retryLine(errText(err, 'квесты и шкалы'), () => load()));
        ss.replaceChildren(hs, h('div', 'empty', 'Шкалы появятся, когда сервер ответит.'));
        sm.replaceChildren(hm, h('div', 'empty', 'Итог появится, когда сервер ответит.'));
      });
    };

    // ---- квесты: тап по открытому — закрыть, по закрытому — отменить закрытие ----
    function fillQuests() {
      sq.replaceChildren(hq);
      const quests = data.quests || [];
      if (!quests.length) {
        sq.append(h('div', 'empty', 'Квестов нет.'));
        if (data.lastQuestDate) {
          const p = h('div', 'note', 'Последние перед этим днём — ');
          const a = h('span', 'link', dm(data.lastQuestDate));
          a.onclick = () => goTo(pathTo(data.lastQuestDate));
          p.append(a);
          sq.append(p);
        }
      }
      let any = false;
      quests.forEach(q => {
        const b = questBox(q, e.date);
        const act = questAction(q, b);
        if (act) { any = true; b.classList.add('qtap'); b.onclick = act; }
        sq.append(b);
      });
      if (any) sq.append(h('div', 'note', 'Тап по квесту: открытый — закрыть, закрытый — отменить закрытие.'));
    }

    function questAction(q, b) {
      if (q.status === 'open' && !q.close) return () => toast(q.closeError || 'Этот квест тапом не закрыть — закрой словом в чате.', 4200);
      if (q.status === 'open' && !future) return () => closeQuest(q, b);
      if (q.status === 'closed' && q.closedBy) return () => voidQuest(q, b);
      return null;
    }

    async function closeQuest(q, b) {
      if (pending) return;
      const c = q.close;
      const coh = cohActive();
      const extra = coh ? `\n${coh.emoji} ${coh.name} активна: +${withBonus(c.xp, coh.bonus)} вместо +${c.xp} (+${Math.round(coh.bonus * 100)}%), бафф израсходуется.` : '';
      if (!await ask(`Закрыть квест «${q.name}»?\n+${c.xp} ${c.statName} — запишется в журнал игры.${extra}`, 'Закрыть квест')) return;
      pending = true; b.classList.add('busy');
      try {
        const r = await post('/api/quest/close', { date: e.date, name: q.name, today: T.iso });
        if (r.already) toast('Квест уже закрыт — второй раз опыт не начисляется.');
        else if (r.bonus) {
          floatText(b, `+${r.bonus.xp} ${r.statName} 🎼`); haptic('success');
          toast(`🎼 Когерентность израсходована: +${r.bonus.xp} вместо +${r.xp}.`, 3600);
        } else { floatText(b, `+${r.xp} ${r.statName}`); haptic('success'); }
        await load(true);
        if (q.goal) await loadGoals().catch(() => {}); // прогресс цели квеста изменился
      } catch (err) { haptic('error'); toast(writeErr(err), 4200); }
      finally { pending = false; b.classList.remove('busy'); }
    }

    async function voidQuest(q, b) {
      if (pending) return;
      const by = q.closedBy;
      const where = by.source === 'chat' ? `Его закрыли в чате${by.ts ? ' в ' + hhmm(by.ts) : ''}.\n` : '';
      if (!await ask(`Отменить закрытие «${q.name}»?\n${where}В журнал игры запишется отмена, сама запись закрытия останется.`, 'Отменить закрытие')) return;
      pending = true; b.classList.add('busy');
      try {
        const r = await post('/api/quest/void', { id: by.id });
        if (r.already) toast('Это закрытие уже отменено.');
        else { if (q.close) floatText(b, `−${q.close.xp} ${q.close.statName}`, true); toast('Закрытие отменено.'); haptic('warning'); }
        await load(true);
        if (q.goal) await loadGoals().catch(() => {});
      } catch (err) { haptic('error'); toast(writeErr(err), 4200); }
      finally { pending = false; b.classList.remove('busy'); }
    }

    // ---- v8: баффы дня. Сегодня — 🎼 Когерентность: кнопка «включить» или «активна, осталось …»; прошлые дни — история ----
    const cohActive = () => {
      const c = data && data.buffs && data.buffs.coherence;
      return c && c.active && Date.parse(c.active.expiresAt) > Date.now() ? { ...c.active, name: c.name, emoji: c.emoji, bonus: c.bonus } : null;
    };
    let cohBusy = false;
    function fillBuffs() {
      const B = data.buffs, coh = B && B.coherence;
      const today = e.date === T.iso;
      const hist = coh ? (coh.history || []).filter(x => !(today && coh.active && x.id === coh.active.id)) : [];
      sb.hidden = !coh || (!today && !hist.length);
      if (sb.hidden) return;
      sb.replaceChildren(h('h3', '', 'Баффы'));
      const pctB = Math.round(coh.bonus * 100);
      if (today) {
        const act = cohActive();
        if (act) {
          const left = Math.max(0, Date.parse(act.expiresAt) - Date.now());
          const row = h('div', 'buff on');
          row.dataset.buff = 'coherence';
          const body = h('div', 'bb');
          body.append(h('div', 'bn', `${coh.emoji} ${coh.name} · активна`),
            h('div', 'bt', `осталось ${durWords(left)} · до ${hhmm(act.expiresAt)}`),
            h('div', 'bt', `следующий закрытый квест +${pctB}% опыта`));
          const bar = h('div', 'bp'), i = h('i');
          i.style.width = pct(left / (coh.hours * 3600e3));
          bar.append(i);
          row.append(body, bar);
          sb.append(row);
        } else {
          const full = B.activeCount >= B.max;
          const btn = h('button', 'btn buffbtn', `${coh.emoji} ${coh.name}`);
          btn.dataset.buff = 'coherence';
          btn.disabled = full || cohBusy;
          btn.onclick = () => enableCoherence();
          const info = h('div', 'bt', full ? `Уже ${B.activeCount} активных баффа из ${B.max} — больше нельзя.`
            : `включить на ${coh.hours} ч · следующий закрытый квест +${pctB}% опыта`);
          sb.append(btn, info);
        }
        const others = (B.active || []).filter(x => x.effect !== 'coherence');
        if (others.length) sb.append(h('div', 'note', 'Ещё активны: ' + others.map(x => `${x.emoji} ${x.name} до ${hhmm(x.expiresAt)}`).join(', ')
          + ` · баффов ${B.activeCount} из ${B.max}`));
      }
      hist.forEach(x => {
        const end = x.state === 'used' ? `израсходована ${hhmm(x.used.at)} на «${x.used.quest || 'квест'}» (+${Math.round((x.used.bonus || coh.bonus) * 100)}%)`
          : x.state === 'expired' ? `истекла ${hhmm(x.expiresAt)}` : `активна до ${hhmm(x.expiresAt)}`;
        const line = h('div', 'bh ' + x.state, `${coh.emoji} ${coh.name}: с ${localIso(x.startedAt) === e.date ? hhmm(x.startedAt) : dm(localIso(x.startedAt)) + ' ' + hhmm(x.startedAt)} · ${end}`);
        line.dataset.state = x.state;
        sb.append(line);
      });
    }
    async function enableCoherence() {
      const coh = data.buffs.coherence;
      // правило — текстом из GAME.md (data.buffs.coherence.rule), без разметки
      const rule = coh.rule ? '\n\n' + coh.rule.replace(/\*\*/g, '') : '';
      if (cohBusy || !await ask(`Включить ${coh.emoji} ${coh.name} на ${coh.hours} ч?\nСледующий закрытый квест даст +${Math.round(coh.bonus * 100)}% опыта.${rule}`, 'Включить')) return;
      cohBusy = true; fillBuffs();
      try {
        const r = await post('/api/buff/coherence', { today: T.iso });
        if (r.already) toast('Когерентность уже активна.');
        else { toast(`${coh.emoji} ${coh.name} включена до ${hhmm(r.expiresAt)}.`); haptic('success'); }
        await load(true);
      } catch (err) { haptic('error'); toast(writeErr(err), 4200); }
      finally { cohBusy = false; fillBuffs(); }
    }

    // ---- v8: срывы дня и их триггеры (журнал скриптов). Отмечает Karma сам — только если знает, что запустило скрипт ----
    function fillRelapses() {
      const list = data.relapses || [];
      sr.hidden = !list.length;
      if (!list.length) return;
      sr.replaceChildren(h('h3', '', 'Срывы'));
      list.forEach(r => {
        const row = h('div', 'rel qtap');
        row.dataset.id = r.id;
        const t = r.trigger ? (r.trigger === 'other' ? r.note : r.triggerLabel) : 'триггер не отмечен';
        const top = h('div', 'rh');
        top.append(h('span', 'rn', `${r.emoji || ''} ${r.name || r.boss}`.trim()), h('span', 'rt' + (r.trigger ? ' on' : ''), t));
        row.append(top);
        if (r.trigger && r.trigger !== 'other' && r.note) row.append(h('div', 'rnote', r.note));
        row.onclick = () => triggerSheet(r);
        sr.append(row);
      });
      sr.append(h('div', 'note', 'Тап — отметить, что запустило скрипт: усталость, скука, компания… Только если сам знаешь.'));
    }
    function triggerSheet(r) {
      const list = data.triggers || [];
      let pick = r.trigger || null;
      openSheet(`Что запустило скрипт? ${r.emoji || ''} ${r.name || r.boss}`.trim(), body => {
        body.classList.add('trig');
        const chips = h('div', 'tchips');
        const inp = h('input', 'tnote');
        Object.assign(inp, { type: 'text', maxLength: 200, value: r.note || '', autocomplete: 'off' });
        const msg = h('div', 'login-msg');
        const paint = () => {
          chips.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.t === pick));
          inp.placeholder = pick === 'other' ? 'что именно (обязательно)' : 'пояснение своими словами (необязательно)';
          save.disabled = !pick || (pick === 'other' && !inp.value.trim());
        };
        list.forEach(t => {
          const c = h('button', 'chip', t.label);
          c.dataset.t = t.slug;
          c.onclick = () => { pick = pick === t.slug ? null : t.slug; msg.textContent = ''; paint(); };
          chips.append(c);
        });
        const row = h('div', 'btns');
        const clear = h('button', 'btn', 'Снять отметку'), save = h('button', 'btn main', 'Записать');
        clear.hidden = !r.trigger;
        const send = async trigger => {
          save.disabled = clear.disabled = true; msg.textContent = '';
          try {
            await post('/api/relapse/trigger', { id: r.id, trigger, note: trigger ? inp.value.trim() || null : null });
            closeSheet();
            toast(trigger ? 'Записано в журнал скриптов.' : 'Отметка снята.');
            haptic('light');
            await load(true);
          } catch (err) { haptic('error'); msg.textContent = writeErr(err); save.disabled = false; clear.disabled = false; paint(); }
        };
        save.onclick = () => send(pick);
        clear.onclick = () => send(null);
        inp.addEventListener('input', paint);
        row.append(clear, save);
        body.append(chips, inp, msg, row);
        paint();
      });
    }

    // ---- шкалы: ползунок 1–10, каждое отпускание — новая строка; под ним точки за день ----
    function fillStates() {
      ss.replaceChildren(hs);
      const scales = (data.scales || []).slice().sort((a, b) => a.order - b.order);
      scales.forEach(s => ss.append(slider(s)));
      ss.append(h('div', 'note', future
        ? 'День ещё не наступил — замеры ставятся в свой день.'
        : 'Отпустил ползунок — записан новый замер. Точки под ним — замеры за день по времени.'));
    }

    function slider(s) {
      const rows = () => data.states.filter(x => x.scale === s.slug);
      // строка: имя и число замеров | ползунок | значение; под ползунком — график за день
      const box = h('div', 'sl noswipe'), nm = h('div', 'slname');
      const val = h('span', 'sv'), cnt = h('span', 'sc');
      nm.append(h('span', 'sn', s.name), cnt);
      const inp = h('input');
      inp.type = 'range'; inp.min = '1'; inp.max = '10'; inp.step = '1';
      inp.disabled = future;
      inp.setAttribute('aria-label', s.name);
      const chart = h('div', 'mini');
      box.append(nm, inp, val, chart);
      const paint = () => inp.style.setProperty('--p', pct((Number(inp.value) - 1) / 9));
      const draw = () => {
        const rs = rows(), last = rs[rs.length - 1];
        val.textContent = last ? String(last.value) : '—';
        cnt.textContent = rs.length ? `${rs.length} ${plural(rs.length, ['замер', 'замера', 'замеров'])}` : 'нет замеров';
        inp.value = last ? String(last.value) : '5';
        box.classList.toggle('unset', !last);
        paint();
        miniChart(chart, rs, e.date);
      };
      inp.addEventListener('input', () => { val.textContent = inp.value; box.classList.remove('unset'); paint(); });
      // Каждое отпускание — замер. change приходит только если значение сдвинулось за жест; тап по ползунку на 5
      // у пустой шкалы (или увёл и вернул на прежнее) change не даёт — такой жест пишем по отпусканию.
      // g — текущий жест: значение в начале и записан ли уже. change и отпускание одного жеста — одна запись.
      let g = null;
      const KEYS = /^(Arrow|Page|Home$|End$|Enter$| $)/;
      const start = () => { g = { v: inp.value, done: false }; };
      const release = () => {
        // value сдвинулось — change ещё придёт (или уже пришёл и записал); не сдвинулось — change не будет, пишем сами
        if (g && !g.done && inp.value === g.v) commit();
        g = null;
      };
      inp.addEventListener('pointerdown', start);
      inp.addEventListener('touchstart', start, { passive: true });
      inp.addEventListener('keydown', ev => { if (KEYS.test(ev.key)) start(); });
      inp.addEventListener('pointerup', release);
      inp.addEventListener('touchend', release);
      inp.addEventListener('keyup', ev => { if (KEYS.test(ev.key)) release(); });
      // палец ушёл в прокрутку страницы (touch-action: pan-y) — это не отпускание ползунка
      inp.addEventListener('pointercancel', () => { g = null; });
      inp.addEventListener('touchcancel', () => { g = null; });
      inp.addEventListener('change', () => commit());
      async function commit() {
        if (future) return;
        if (g) g.done = true;
        const value = Number(inp.value), rs = rows(), last = rs[rs.length - 1];
        // замер уже есть и значение то же — не дублировать; у пустой шкалы пишется любое значение, и 5 тоже
        if (last && last.value === value) return draw();
        box.classList.add('saving');
        try {
          const r = await post('/api/state', { date: e.date, scale: s.slug, value });
          data.states.push(r.row);
          haptic('light');
          marks();
        } catch (err) { haptic('error'); toast(writeErr(err), 4200); }
        finally { box.classList.remove('saving'); draw(); }
      }
      draw();
      return box;
    }

    // ---- итог дня: одно поле, каждое сохранение — новая строка, актуальна последняя ----
    function fillSummary() {
      sm.replaceChildren(hm);
      const rows = data.states.filter(x => x.scale === 'summary');
      let last = rows[rows.length - 1] || null;
      const ta = h('textarea', 'sum noswipe');
      ta.maxLength = 500; ta.rows = 2;
      ta.placeholder = future ? 'День ещё не наступил.' : 'Одной строкой: каким был этот день';
      ta.value = last ? last.note : '';
      ta.disabled = future;
      const foot = h('div', 'sumfoot'), info = h('span', 'sinfo'), btn = h('button', 'btn main sm', 'Сохранить');
      foot.append(info, btn);
      const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 150) + 'px'; };
      const upd = () => {
        const n = [...ta.value].length;
        const saved = last ? `сохранено ${localIso(last.created_at) === e.date ? '' : dateWords(localIso(last.created_at)) + ' '}${hhmm(last.created_at)}` : 'не записан';
        info.textContent = `${saved} · ${n}/500`;
        btn.disabled = future || ta.value.trim() === (last ? last.note : '');
      };
      ta.addEventListener('input', () => { upd(); fit(); });
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const r = await post('/api/summary', { date: e.date, note: ta.value });
          data.states.push(r.row);
          last = r.row;
          ta.value = r.row.note;
          toast('Итог дня сохранён.');
          haptic('light');
          marks();
        } catch (err) { haptic('error'); toast(writeErr(err), 4200); }
        upd(); fit();
      };
      sm.append(ta, foot);
      upd();
      requestAnimationFrame(fit);
    }

    load();
    return v;
  }

  // ---------- v8: Кодекс ----------
  // Лор — с сервера (/api/lore: GAME.md из базы, разобранный в карточки); здесь только раскладка. Порядок экрана:
  // схема мира (тап по узлу — карточка) → «Предел физики» → механики (раскрываются) → журнал скриптов → бестиарий.
  const withBonus = (xp, bonus) => Math.ceil(xp * (100 + Math.round(bonus * 100)) / 100);
  function durWords(ms) {
    const m = Math.max(0, Math.round(ms / 60000)), hh = Math.floor(m / 60), mm = m % 60;
    return hh ? `${hh} ч ${pad(mm)} мин` : `${mm} мин`;
  }
  // **жирное** из разметки GAME.md — жирным, остальное — текстом (без innerHTML)
  function mdInline(el, text) {
    String(text || '').split(/\*\*(.+?)\*\*/).forEach((part, i) => { if (part) el.append(i % 2 ? h('b', '', part) : document.createTextNode(part)); });
    return el;
  }
  const mdDiv = (cls, text) => mdInline(h('div', cls), text);
  let loreData = null;
  function loadLore() { return api('/api/lore').then(r => { loreData = r; return r; }); }

  function vCodex() {
    const v = h('div', 'view codex');
    const box = h('div', 'cx');
    box.append(h('div', 'skel'), h('div', 'skel'), h('div', 'skel'));
    v.append(box);
    const draw = (L, S) => {
      box.replaceChildren();
      (L.intro || []).forEach(t => box.append(mdDiv('cxintro', t)));
      if (L.world && L.world.nodes.length) box.append(worldSec(L.world));
      if (L.limit) box.append(limitSec(L.limit));
      if (L.mechanics && L.mechanics.length) box.append(mechSec(L.mechanics));
      box.append(scriptsSec(L, S));
      if (L.bestiary) box.append(bestSec(L.bestiary, S));
      box.append(h('div', 'note cxsrc', `Источник — GAME.md, раздел «${L.source || '1.1'}» и разделы 2–3 · версия ${L.version}`));
    };
    const go = () => Promise.all([loadLore(), api('/api/scripts?days=30').catch(() => null)])
      .then(([L, S]) => draw(L, S), err => box.replaceChildren(err.kind === 'login' ? retryLine(errText(err, 'лор и правила'), loginSheet, 'Войти')
        : retryLine(errText(err, 'лор и правила'), () => { box.replaceChildren(h('div', 'skel')); go(); })));
    go();
    return v;
  }
  function sec(title, cls) { const s = h('section', 'sec cxs' + (cls ? ' ' + cls : '')); if (title) s.append(h('h3', '', title)); return s; }
  // схема мира: вертикальная цепочка Сервер → Оператор → Антенна → Терминал → Аватар; тап по узлу — карточка
  function worldSec(W) {
    const s = sec('Архитектура мира', 'world');
    const chain = h('div', 'wchain noswipe');
    W.nodes.forEach((n, i) => {
      if (i) { const l = h('div', 'wlink'); l.append(h('i'), h('b', '', '▼')); chain.append(l); }
      const b = h('button', `wnode w${i}`);
      b.dataset.node = n.name;
      b.append(h('span', 'wn', n.name));
      if (n.sub) b.append(h('span', 'ws', n.sub));
      b.onclick = () => openSheet(n.name, body => {
        body.classList.add('lsheet');
        if (n.sub) body.append(h('div', 'lsub', n.sub));
        body.append(mdDiv('ltext', n.text));
        const nav = h('div', 'btns');
        if (i > 0) { const up = h('button', 'btn', '↑ ' + W.nodes[i - 1].name); up.onclick = () => chain.querySelectorAll('.wnode')[i - 1].click(); nav.append(up); }
        if (i < W.nodes.length - 1) { const dn = h('button', 'btn', '↓ ' + W.nodes[i + 1].name); dn.onclick = () => chain.querySelectorAll('.wnode')[i + 1].click(); nav.append(dn); }
        body.append(nav);
      });
      chain.append(b);
    });
    s.append(chain, h('div', 'note', 'Сверху вниз: сигнал Сервера доходит до Аватара. Тап по узлу — описание.'));
    (W.notes || []).forEach(t => s.append(mdDiv('lnote', t)));
    return s;
  }
  function limitSec(Lm) {
    const s = sec(null, 'limit');
    const hd = h('h3', '', '⚠ ' + Lm.title);
    s.append(hd);
    if (Lm.sub) s.append(h('div', 'lsub', Lm.sub));
    const ul = h('ul', 'llist');
    Lm.items.forEach(t => ul.append(mdInline(h('li'), t)));
    s.append(ul);
    return s;
  }
  function mechCard(it) {
    const c = h('div', 'lcard');
    c.dataset.term = it.name;
    const hd = h('div', 'lh');
    hd.append(h('span', 'ln', it.name));
    if (it.sub) hd.append(h('span', 'lsub', it.sub));
    c.append(hd, mdDiv('ltext', it.text));
    return c;
  }
  function mechSec(G) {
    const s = sec('Механики', 'mech');
    G.forEach(g => {
      const d = h('details', 'lgrp');
      d.dataset.group = g.title;
      const sm = h('summary');
      const st = h('div', 'lst');
      st.append(h('span', 'lt', g.title));
      if (g.sub) st.append(h('span', 'lsub', g.sub));
      sm.append(st);
      if (g.items.length) sm.append(h('div', 'lterms', g.items.map(x => x.name).join(' · ')));
      d.append(sm);
      g.items.forEach(it => d.append(mechCard(it)));
      (g.notes || []).forEach(t => d.append(mdDiv('lnote', t)));
      s.append(d);
    });
    s.append(h('div', 'note', 'Тап по разделу — раскрыть.'));
    return s;
  }
  // журнал скриптов: что чаще всего запускает срыв (30 дней). Нет отметок — так и пишем, без догадок.
  function scriptsSec(L, S) {
    const s = sec('Журнал скриптов', 'scripts');
    const rule = findTerm(L, 'Журнал скрипта');
    if (rule) s.append(mdDiv('note lrule', rule.text));
    if (!S) { s.append(h('div', 'empty', 'Сводка не загрузилась.')); return s; }
    const sum = h('div', 'ssum');
    sum.dataset.marked = S.marked;
    if (S.marked) {
      sum.append(h('div', 'sst', `Чаще всего скрипт запускает (${S.days} дней):`));
      const chips = h('div', 'tchips');
      S.top.forEach(t => { const c = h('span', 'tchip'); c.dataset.t = t.trigger; c.append(h('b', '', t.label), ' · ' + t.n); chips.append(c); });
      sum.append(chips);
      S.byBoss.filter(b => b.top.length).forEach(b => sum.append(h('div', 'sboss', `${b.emoji || ''} ${b.name || b.boss}: ${b.top.map(t => `${t.label} ${t.n}`).join(', ')}`)));
    }
    sum.append(h('div', 'note', S.relapses
      ? `За ${S.days} дней срывов: ${S.relapses}, с отмеченным триггером: ${S.marked}. Отметить — на экране дня со срывом.`
      : `За ${S.days} дней срывов нет.`));
    s.append(sum);
    return s;
  }
  function findTerm(L, name) {
    for (const g of L.mechanics || []) for (const it of g.items) if (it.name === name) return it;
    return null;
  }
  function bestSec(B, S) {
    const s = sec('Бестиарий', 'best');
    if (B.boss) {
      const c = h('div', 'bboss');
      c.append(h('div', 'bbn', `${B.boss.emoji || ''} ${B.boss.name}`), mdDiv('ltext', B.boss.text));
      s.append(c);
    }
    if (B.hierarchy) s.append(h('div', 'bhier', B.hierarchy));
    (B.hierarchyNotes || []).forEach(t => s.append(mdDiv('lnote', t)));
    if (B.generals && B.generals.list.length) {
      s.append(h('div', 'bsub', B.generals.title + (B.generals.sub ? ' · ' + B.generals.sub : '')));
      const grid = h('div', 'bgens');
      B.generals.list.forEach(g => {
        const t = h('button', 'bgen');
        t.dataset.general = g.name;
        t.append(h('span', 'be', g.emoji || ''), h('span', 'bn', g.name), h('span', 'bs', g.state || ''));
        t.onclick = () => openGeneral(g, B, S);
        grid.append(t);
      });
      s.append(grid);
      if (B.generals.shield) s.append(mdDiv('lnote', B.generals.shield));
    }
    if (B.demons && B.demons.spheres.length) {
      s.append(h('div', 'bsub', B.demons.title + (B.demons.sub ? ' · ' + B.demons.sub : '')));
      B.demons.spheres.forEach(sp => {
        if (sp.title) s.append(h('div', 'bsph', sp.title));
        sp.list.forEach(d => {
          const r = h('div', 'bdemon');
          r.append(h('span', 'be', d.emoji || ''), h('span', 'bn', d.name), h('span', 'bt', d.text || ''));
          s.append(r);
        });
      });
    }
    if (B.mobs && B.mobs.list.length) {
      s.append(h('div', 'bsub', B.mobs.title));
      s.append(h('div', 'bmobs', B.mobs.list.map(m => `${m.emoji || ''} ${m.name}${m.text ? ' — ' + m.text : ''}`).join(' · ')));
    }
    if (B.howto && B.howto.items.length) {
      const d = h('details', 'lgrp');
      const sm = h('summary');
      sm.append(h('div', 'lst', B.howto.title));
      d.append(sm);
      B.howto.items.forEach(it => d.append(it.title ? mechCard({ name: it.title, text: it.text }) : mdDiv('lnote', it.text)));
      s.append(d);
    }
    return s;
  }
  // генерал: что питает, куда бьёт, тень — из GAME.md; журнал скриптов по нему — из базы (30 дней)
  function openGeneral(g, B, S) {
    openSheet(`${g.emoji || ''} ${g.name}`.trim(), body => {
      body.classList.add('lsheet');
      const kv = (k, v) => { if (!v) return; const r = h('div', 'lkv'); r.append(h('span', 'lk', k), h('span', 'lv', v)); body.append(r); };
      kv('Состояние', g.state);
      kv('Питают', g.demons.join(', '));
      kv('Бьёт', g.hits.join(', '));
      kv('Тень после победы', g.shadow);
      if (g.note) body.append(mdDiv('ltext', g.note));
      const sb = S && (S.byBoss || []).find(x => (x.name || '').toLowerCase() === g.name.toLowerCase());
      const line = h('div', 'lscript');
      if (!S) line.textContent = 'Журнал скриптов не загрузился.';
      else if (sb && sb.top.length) line.textContent = `Чаще всего скрипт запускает: ${sb.top.map(t => `${t.label} (${t.n})`).join(', ')} — за ${S.days} дней.`;
      else line.textContent = sb ? `Срывов за ${S.days} дней: ${sb.relapses}, триггеры не отмечены.` : `Срывов за ${S.days} дней нет.`;
      body.append(line);
    });
  }

  const RENDER = { century: vCentury, quarters: vQuarters, pentads: vPentads, years: vYears, year: vYear, month: vMonth, day: vDay, codex: vCodex };
  // слой + цели поверх него (если цели уже загружены)
  function build(e) { const v = RENDER[e.t](e); decorate(v, e); return v; }

  // ---------- цели (v3) ----------
  // Цели читаются с сервера (/api/goals). Без сети слои рисуются как раньше, просто без целей.
  // Каждый слой показывает цели своего масштаба и масштаба на ступень мельче (сверху — карточки с прогрессом),
  // клетка, где лежит срок цели, отмечена флажком. 100 лет: главная цель сбоку, ветки по сферам — нити по шкале.
  const SPHERE = { body: 'Тело', mind: 'Разум', soul: 'Душа' };
  const GSCALES = ['life100', 'q25', 'y5', 'year', 'month', 'week'];
  const GSCALE_NAME = { life100: '100 лет', q25: '25 лет', y5: '5 лет', year: 'год', month: 'месяц', week: 'неделя' };
  const GSTATUS = { open: 'в работе', done: 'достигнута', dropped: 'снята' };
  let G = null; // { list, by: id → цель }; null — ещё не загрузились

  const dmy = s => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
  const isoMs = ms => { const t = new Date(ms); return iso(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()); };
  const msOf = s => { const [y, m, d] = s.split('-').map(Number); return utc(y, m - 1, d); };
  const lifeOf = s => lifeIndex(msOf(s), Number(s.slice(0, 4)));
  const lifeStart = k => isoMs(bdayMs(B.y + k));
  // возраст в годах жизни (дробный) на начало дня s
  function ageAt(s) {
    const ms = msOf(s), k = lifeIndex(ms, Number(s.slice(0, 4)));
    const a = bdayMs(B.y + k), b = bdayMs(B.y + k + 1);
    return k + (ms - a) / (b - a);
  }
  const ageEnd = g => ageAt(isoMs(msOf(g.end) + DAY)); // срок включительно — конец дня period_end
  const live = g => g.status !== 'dropped';
  const kidsOf = g => g.children.map(id => G.by[id]).filter(Boolean);
  // нет плана ниже: ни дочерних целей, ни квестов, а масштаб не самый мелкий
  const noPlan = g => g.scale !== 'week' && !kidsOf(g).some(live) && !g.quests.length;
  const byScale = (a, b) => GSCALES.indexOf(a.scale) - GSCALES.indexOf(b.scale) || Object.keys(SPHERE).indexOf(a.sphere) - Object.keys(SPHERE).indexOf(b.sphere) || a.id - b.id;
  // цели масштабов scales, чей срок пересекает отрезок дат [from, toEx)
  const goalsIn = (from, toEx, scales) => G.list.filter(g => live(g) && scales.includes(g.scale) && g.start < toEx && g.end >= from).sort(byScale);
  const till = s => 'до ' + (s.slice(0, 4) === String(T.y) ? dm(s) : dmy(s));

  function progressBar(g) {
    const b = h('div', 'gp'), i = h('i');
    i.style.width = pct(g.done / g.total);
    b.append(i);
    return b;
  }
  function goalChip(g) {
    const c = h('div', `gchip s-${g.sphere}${g.status === 'done' ? ' done' : ''}`);
    c.dataset.goal = g.id;
    c.append(h('div', 'gt', (g.status === 'done' ? '✓ ' : '') + g.title),
      h('div', 'gm', `${GSCALE_NAME[g.scale]} · ${till(g.end)} · ${g.done}/${g.total}`), progressBar(g));
    if (noPlan(g)) c.append(h('div', 'gw', 'нет плана ниже'));
    return c;
  }

  // 100 лет: позиция возраста x (0…100) снизу шкалы — те же 4 полосы с зазором 9px и 25 делений с зазором 1,5px, что в .scale.
  // end — x это конец срока: ровно 25 лет — верх 25-го деления (под зазором), а не низ следующей полосы.
  function ageBottom(x, end) {
    x = clamp(x, 0, 100);
    const y = end && x > 0 ? x - 1e-9 : x;
    const q = Math.min(3, Math.floor(y / 25)), i = Math.min(24, Math.floor(y - q * 25)), f = Math.min(1, x - q * 25 - i);
    const band = '((100% - 27px) / 4)', t = `((${band} - 36px) / 25)`;
    return `calc(${q} * (${band} + 9px) + ${i} * (${t} + 1.5px) + ${f.toFixed(4)} * ${t})`;
  }

  function decorateCentury(v) {
    const c = v.querySelector('.century');
    const mains = G.list.filter(g => live(g) && g.scale === 'life100').sort(byScale);
    const branch = {}; // сфера → цели ниже 100 лет
    G.list.forEach(g => { if (live(g) && g.scale !== 'life100') (branch[g.sphere] = branch[g.sphere] || []).push(g); });
    const spheres = Object.keys(SPHERE).filter(s => branch[s]);
    if (!mains.length && !spheres.length) return;
    c.classList.add('wg');
    c.style.setProperty('--nth', spheres.length);
    // главная цель — вертикальной подписью сбоку от шкалы
    const side = h('div', 'gside gdec');
    mains.forEach(g => {
      const m = h('div', `gmain s-${g.sphere}${g.status === 'done' ? ' done' : ''}`);
      m.dataset.goal = g.id;
      m.append(h('span', '', `${g.status === 'done' ? '✓ ' : ''}${g.title} · ${Math.round(g.done / g.total * 100)}%`));
      side.append(m);
    });
    // ветка сферы — нить от начала самой ранней цели до самого дальнего срока; узлы — сроки целей 25 и 5 лет
    const th = h('div', 'gthreads gdec');
    spheres.forEach((s, i) => {
      const list = branch[s].slice().sort(byScale);
      const from = Math.min(...list.map(g => ageAt(g.start))), to = Math.max(...list.map(ageEnd));
      const line = h('div', 'gthread s-' + s);
      line.dataset.goal = list[0].id; // тап по нити — самая крупная цель ветки
      line.style.left = i * 7 + 'px';
      line.style.bottom = ageBottom(from);
      line.style.top = `calc(100% - ${ageBottom(to, true)})`;
      th.append(line);
      list.filter(g => g.scale === 'q25' || g.scale === 'y5').forEach(g => {
        const k = h('i', `gknot s-${s}${g.status === 'done' ? ' done' : ''}`);
        k.dataset.goal = g.id;
        k.dataset.flag = g.id;
        k.style.left = i * 7 + 2.5 + 'px';
        k.style.bottom = ageBottom(ageEnd(g), true);
        th.append(k);
      });
    });
    c.insertBefore(side, c.children[1]);
    c.insertBefore(th, side.nextSibling);
  }

  // цели и счётчики поверх слоя; повторный вызов сначала снимает старые
  function decorate(v, e) {
    if (!v) return;
    v.querySelectorAll('.gdec').forEach(x => x.remove());
    v.querySelectorAll('.flagged').forEach(x => x.classList.remove('flagged', 's-body', 's-mind', 's-soul'));
    const cen = v.querySelector('.century');
    if (cen) cen.classList.remove('wg');
    decorateGoals(v, e);
    // счётчики генералов (v6) — только на месяце; с v6.2 — панелью сразу под сеткой дней (сверху первой видна сетка)
    if (e.t === 'month' && C && C.length) {
      const days = v.querySelector(':scope > .days');
      if (days) days.after(counterRow()); else v.append(counterRow());
    }
  }
  function decorateGoals(v, e) {
    if (!G || !G.list.length || e.t === 'day') return;
    if (e.t === 'century') return decorateCentury(v);
    const flagAt = (g, el) => {
      if (!el) return;
      el.classList.add('flagged', 's-' + g.sphere);
      const f = h('i', 'gflag gdec s-' + g.sphere);
      f.dataset.flag = g.id;
      el.append(f);
    };
    let list = [], cell = () => null;
    if (e.t === 'quarters') {
      list = goalsIn('0000-01-01', '9999-12-31', ['q25']);
      cell = g => v.querySelector(`.cell[data-age="${lifeOf(g.end)}"]`);
    } else if (e.t === 'pentads') {
      list = goalsIn(lifeStart(e.q * 25), lifeStart(e.q * 25 + 25), ['q25', 'y5']);
      cell = g => v.querySelector(`.cell[data-age="${lifeOf(g.end)}"]`);
    } else if (e.t === 'years') {
      list = goalsIn(lifeStart(e.p * 5), lifeStart(e.p * 5 + 5), ['y5', 'year']);
      cell = g => v.querySelector(`.card[data-k="y${lifeOf(g.end)}"]`);
    } else if (e.t === 'year') {
      list = goalsIn(`${e.y}-01-01`, `${e.y + 1}-01-01`, ['year', 'month']);
      cell = g => (g.end.slice(0, 4) === String(e.y) ? v.querySelector(`.mon[data-k="m${Number(g.end.slice(5, 7)) - 1}"]`) : null);
    } else if (e.t === 'month') {
      list = goalsIn(iso(e.y, e.m, 1), isoMs(utc(e.y, e.m + 1, 1)), ['month', 'week']);
      cell = g => v.querySelector(`.day[data-k="d${g.end}"]`);
    }
    if (!list.length) return;
    const strip = h('div', 'goals gdec noswipe');
    list.forEach(g => { strip.append(goalChip(g)); flagAt(g, cell(g)); });
    v.prepend(strip);
  }

  let goalsAt = 0;
  function loadGoals() {
    return api(`/api/goals?today=${T.iso}`).then(r => {
      const list = (r.goals || []).map(g => ({ ...g, id: String(g.id) }));
      G = { list, by: Object.fromEntries(list.map(g => [g.id, g])) };
      goalsAt = Date.now();
      redecorate();
      return G;
    });
  }
  function redecorate() {
    if (busy) { setTimeout(redecorate, 150); return; }
    if (view) decorate(view, stack[stack.length - 1]);
  }

  // ---------- счётчики генералов (v6) ----------
  // «Сколько дней держусь» — на экране месяца, панелью под сеткой дней. Считается само: сегодня (UTC+5) − дата последнего
  // неотменённого срыва; срывов нет — от start_date босса; нет и её — «—». Даты срывов приходят с /api/counters,
  // поэтому в полночь UTC+5 день прибавляется на месте, без запроса. Рекорд — max(текущая серия, самый длинный
  // прошлый промежуток), промежуток = чистые дни между соседними срывами (разница дат − 1); прошлые серии,
  // начавшиеся раньше c.trusted (табак, сахар — молчание не было чистым днём), не считаются. Серия ≥ рекорда (> 0) — золотая кромка.
  const MILES = [7, 14, 30, 60, 90, 180, 365];
  let C = null, countersAt = 0; // C — список с сервера; null — ещё не загрузились
  const today5 = () => isoMs(Date.now() + 5 * 3600e3);
  const dayNo = s => Math.round(msOf(s) / DAY);
  function streakOf(c, today) {
    const ds = (c.relapses || []).filter(d => d <= today);
    const from = ds.length ? ds[ds.length - 1] : (c.start && c.start <= today ? c.start : null);
    if (!from) return { days: null };
    const days = dayNo(today) - dayNo(from);
    const pts = c.start && (!ds.length || c.start < ds[0]) ? [c.start, ...ds] : ds;
    let record = days;
    for (let i = 1; i < pts.length; i++)
      if (!c.trusted || dayNo(pts[i - 1]) + 1 >= dayNo(c.trusted)) record = Math.max(record, dayNo(pts[i]) - dayNo(pts[i - 1]) - 1);
    const at = MILES.find(m => m > days);
    const prev = MILES.filter(m => m <= days).pop() || 0;
    return { from, days, record, isRecord: days > 0 && days >= record, next: at ? { at, left: at - days, prev } : null };
  }
  const DAYS_W = ['день', 'дня', 'дней'];
  function counterRow() {
    const today = today5();
    const row = h('div', 'ctrs gdec noswipe');
    row.dataset.today = today;
    C.forEach(c => {
      const s = streakOf(c, today);
      const t = h('div', 'ctr' + (s.days == null ? ' none' : '') + (s.isRecord ? ' rec' : ''));
      t.dataset.slug = c.slug;
      t.dataset.days = s.days == null ? '' : s.days;
      const top = h('div', 'ch');
      top.append(h('span', 'ce', c.emoji || ''), h('span', 'cl', c.label));
      t.append(top, h('div', 'cn', s.days == null ? '—' : String(s.days)));
      let say;
      if (s.days == null) {
        t.append(h('div', 'cr', 'нет данных'));
        say = `${c.name}: срывов не записано и нет даты старта.`;
      } else {
        t.append(h('div', 'cr', s.isRecord ? '★ рекорд' : `рек. ${s.record}`));
        const bar = h('div', 'cp'), i = h('i');
        i.style.width = s.next ? pct((s.days - s.next.prev) / (s.next.at - s.next.prev)) : '100%';
        bar.append(i);
        t.append(bar, h('div', 'cm', s.next ? `до ${s.next.at} — ${s.next.left}` : 'год+'));
        say = `${c.name}: ${s.days} ${plural(s.days, DAYS_W)} без срыва (${s.from === c.start && !(c.relapses || []).includes(s.from) ? 'старт' : 'последний срыв'} ${dmy(s.from)}). `
          + (s.isRecord ? 'Это рекорд.' : `Рекорд — ${s.record} ${plural(s.record, DAYS_W)}.`)
          + (s.next ? ` До ${s.next.at} — ${s.next.left} ${plural(s.next.left, DAYS_W)}.` : '');
      }
      t.setAttribute('aria-label', say);
      t.addEventListener('click', ev => { ev.stopPropagation(); toast(say, 4200); });
      row.append(t);
    });
    return row;
  }
  function loadCounters() {
    return api('/api/counters').then(r => {
      C = Array.isArray(r.counters) ? r.counters : [];
      countersAt = Date.now();
      redecorate();
      return C;
    });
  }
  // полночь UTC+5 наступила, а экран не перестраивался (у телефона другой пояс) — пересчитать строку
  function countersTick() {
    const row = view && view.querySelector('.ctrs');
    if (row && row.dataset.today !== today5()) redecorate();
  }
  // свежие числа раз в 5 минут, пока приложение на экране (срыв мог записаться в чате)
  setInterval(() => {
    if (!document.hidden && (tgInit() || store.get(SESSION_KEY)) && Date.now() - countersAt > 4 * 60000) loadCounters().catch(() => {});
  }, 5 * 60000);

  // срок по масштабу: «0–100 лет», «25–50 лет», «23-й год жизни», «декабрь 2026 – январь 2027»
  function spanWords(g) {
    if (['life100', 'q25', 'y5'].includes(g.scale)) return `${lifeOf(g.start)}–${lifeOf(g.end) + 1} лет`;
    if (g.scale === 'year') return `${lifeOf(g.start) + 1}-й год жизни`;
    if (g.scale === 'month') {
      const a = `${MONTHS[Number(g.start.slice(5, 7)) - 1].toLowerCase()} ${g.start.slice(0, 4)}`;
      const b = `${MONTHS[Number(g.end.slice(5, 7)) - 1].toLowerCase()} ${g.end.slice(0, 4)}`;
      return a === b ? a : `${a} – ${b}`;
    }
    return 'неделя';
  }

  // карточка цели: паспорт, срок, прогресс, дети, родитель; перейти к сроку; закрыть / вернуть
  function openGoal(id) {
    const g = G && G.by[id];
    if (!g) { toast('Такой цели нет — возможно, её уже изменили.'); return; }
    openSheet(g.title, body => {
      body.classList.add('gcard');
      const top = h('div', 'gline');
      top.append(h('span', 'gsph s-' + g.sphere, SPHERE[g.sphere] || g.sphere), h('span', '', `масштаб: ${GSCALE_NAME[g.scale]}`),
        h('span', 'gst ' + g.status, GSTATUS[g.status] + (g.status === 'done' && g.doneAt ? ' ' + dm(localIso(g.doneAt)) : '')));
      body.append(top);
      body.append(h('div', 'gterm', `Срок: ${dmy(g.start)} – ${dmy(g.end)} · ${spanWords(g)}`));
      const p = h('div', 'gpass');
      p.append(h('b', '', 'Достигнута, если '), g.doneIf);
      body.append(p);
      const pr = h('div', 'gprog');
      const kids = kidsOf(g), any = kids.some(live) || g.quests.length;
      pr.append(progressBar(g), h('span', '', `${g.done} из ${g.total}` + (any ? '' : ' · детей нет, по статусу')));
      body.append(pr);
      if (noPlan(g)) body.append(h('div', 'gw', 'нет плана ниже'));
      if (kids.length || g.quests.length) {
        body.append(h('div', 'ghd', 'Ниже'));
        kids.slice().sort(byScale).forEach(k => {
          const r = h('div', `grow s-${k.sphere}`);
          r.append(h('span', 'gs', GSCALE_NAME[k.scale]), h('span', 'gn', k.title), h('span', 'gx ' + k.status, k.status === 'open' ? `${k.done}/${k.total}` : GSTATUS[k.status]));
          r.onclick = () => openGoal(k.id);
          body.append(r);
        });
        g.quests.forEach(q => {
          const r = h('div', 'grow quest-row');
          r.append(h('span', 'gs', 'квест ' + dm(q.date)), h('span', 'gn', q.name),
            h('span', 'gx ' + q.status, { open: 'открыт', closed: 'закрыт', burned: 'сгорел', missing: 'нет в заметках' }[q.status] || q.status));
          r.onclick = () => { closeSheet(); goTo(pathTo(q.date)); };
          body.append(r);
        });
      }
      const par = g.parent && G.by[g.parent];
      if (par) {
        body.append(h('div', 'ghd', 'Выше'));
        const r = h('div', `grow s-${par.sphere}`);
        r.append(h('span', 'gs', GSCALE_NAME[par.scale]), h('span', 'gn', par.title), h('span', 'gx ' + par.status, par.status === 'open' ? `${par.done}/${par.total}` : GSTATUS[par.status]));
        r.onclick = () => openGoal(par.id);
        body.append(r);
      }
      const row = h('div', 'btns');
      const bGo = h('button', 'btn', 'К сроку');
      bGo.onclick = () => goDeadline(g);
      row.append(bGo);
      if (g.status !== 'dropped') {
        const bSet = h('button', 'btn main', g.status === 'open' ? 'Достигнута' : 'Вернуть в работу');
        bSet.onclick = () => toggleGoal(g);
        row.append(bSet);
      }
      body.append(row);
      if (g.status === 'dropped') body.append(h('div', 'note', 'Цель снята — вернуть её можно в чате.'));
    });
  }

  let goalBusy = false;
  async function toggleGoal(g) {
    if (goalBusy) return;
    const close = g.status === 'open';
    const yes = await ask(close
      ? `Отметить цель «${g.title}» достигнутой?\nДостигнута, если ${g.doneIf}.\nОпыт за цели пока не начисляется.`
      : `Вернуть цель «${g.title}» в работу?`, close ? 'Достигнута' : 'Вернуть');
    if (!yes) { openGoal(g.id); return; }
    goalBusy = true;
    toast('Записываю…', 15000);
    try {
      const r = await post(close ? '/api/goal/close' : '/api/goal/reopen', { id: g.id, today: T.iso });
      if (r.already) toast(close ? 'Цель уже отмечена достигнутой.' : 'Цель уже в работе.');
      else { toast(close ? 'Цель достигнута.' : 'Цель снова в работе.'); haptic(close ? 'success' : 'warning'); }
      await loadGoals().catch(() => {});
    } catch (err) { haptic('error'); toast(writeErr(err), 4200); }
    finally { goalBusy = false; }
    openGoal(g.id);
  }

  // «к сроку»: зум в слой, где клетка срока отмечена флажком, и подсветить её
  async function goDeadline(g) {
    closeSheet();
    const depth = { life100: 1, q25: 3, y5: 4, year: 5, month: 6, week: 6 }[g.scale] || 6;
    await goTo(pathTo(g.end).slice(0, depth));
    await sleep(80);
    if (!view) return;
    const f = view.querySelector(`.gflag[data-flag="${g.id}"]`);
    const el = f ? f.parentElement : view.querySelector(`[data-flag="${g.id}"], [data-goal="${g.id}"]`);
    if (el) { el.classList.add('ghl'); setTimeout(() => el.classList.remove('ghl'), 2600); }
  }

  // цепочка квеста снизу вверх: день → цель → … → 100 лет
  async function openChain(q, date) {
    if (!G || !G.by[q.goal.id]) {
      try { await loadGoals(); } catch (err) { toast(errText(err, 'цели'), 4200); return; }
    }
    const chain = [], seen = new Set();
    for (let g = G.by[q.goal.id]; g && !seen.has(g.id); g = g.parent && G.by[g.parent]) { seen.add(g.id); chain.push(g); }
    if (!chain.length) { toast('Цель квеста не найдена — возможно, её уже изменили.'); return; }
    openSheet('Цепочка цели', body => {
      const list = h('div', 'chain');
      const day = h('div', 'clink cday');
      day.append(h('span', 'gs', date === T.iso ? 'сегодня' : dm(date)), h('span', 'gn', `квест «${q.name}»`));
      day.onclick = () => closeSheet();
      list.append(day);
      chain.forEach(g => {
        list.append(h('div', 'carrow', '↑'));
        const l = h('div', `clink s-${g.sphere}${g.status === 'done' ? ' done' : ''}`);
        l.dataset.goal = g.id;
        const t = h('div', 'cbody');
        t.append(h('span', 'gn', (g.status === 'done' ? '✓ ' : '') + g.title), progressBar(g));
        l.append(h('span', 'gs', GSCALE_NAME[g.scale]), t);
        l.onclick = () => openGoal(g.id);
        list.append(l);
      });
      body.append(list, h('div', 'note', 'Снизу вверх: от дня до 100 лет. Тап по звену — карточка цели.'));
    });
  }

  // ---------- навигация и зум ----------
  let stack = [];
  let view = null;
  let busy = false;
  let flight = 0; // номер текущего перелёта (кнопка «сейчас», ссылка на день); «назад» его прерывает
  const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => !!(mq && mq.matches);
  const $titles = document.getElementById('titles');
  const hasTgBack = !!(tg && tg.BackButton && tg.isVersionAtLeast && tg.isVersionAtLeast('6.1'));

  // стартовый стек: как будто дошли зумом от ста лет до текущего месяца
  const startStack = () => pathTo(T.iso).slice(0, 6);
  const atHome = () => stack.length === 6 && startStack().every((x, i) => same(x, stack[i]));

  function chrome(animate) {
    const top = stack[stack.length - 1];
    if (!top) return;
    const [t, s] = head(top);
    $title.textContent = t; $sub.textContent = s;
    $back.hidden = stack.length < 2;
    const deep = stack.length > 1 || !!sheet;
    if (hasTgBack) { try { deep ? tg.BackButton.show() : tg.BackButton.hide(); } catch (_) {} }
    $now.hidden = atHome();
    $codex.hidden = top.t === 'codex';
    $codex.classList.toggle('compact', !$now.hidden); // рядом с «⟲ сейчас» — только значок, чтобы не резать заголовок
    if (animate && !reduced() && $titles.animate) {
      $titles.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
    }
  }

  function rectIn(el) {
    const s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - s.left, y: r.top - s.top, w: Math.max(r.width, 1), h: Math.max(r.height, 1), W: s.width, H: s.height };
  }
  // Вид целиком, увеличенный так, что элемент r встаёт по центру и закрывает весь экран (соседи уходят за края).
  // Масштаб одинаковый по осям — текст не сплющивается.
  function zoomed(r) {
    const s = Math.max(r.W / r.w, r.H / r.h);
    return `translate(${r.W / 2 - (r.x + r.w / 2) * s}px, ${r.H / 2 - (r.y + r.h / 2) * s}px) scale(${s})`;
  }
  // Новый вид, сжатый внутрь прямоугольника элемента r (с тем же центром).
  function shrunk(r) {
    const s = Math.min(r.w / r.W, r.h / r.H);
    return `translate(${r.x + r.w / 2 - r.W * s / 2}px, ${r.y + r.h / 2 - r.H * s / 2}px) scale(${s})`;
  }

  function play(el, frames, ms, easing) {
    if (!el.animate) return Promise.resolve();
    const a = el.animate(frames, { duration: ms, easing: easing || EASE, fill: 'both' });
    return a.finished.catch(() => {});
  }
  const settle = el => { if (el && el.getAnimations) el.getAnimations().forEach(a => a.cancel()); };

  // Переход между слоями. dir = 'in' (раскрыть элемент r) или 'out' (сжать обратно в элемент r).
  async function transition(old, neu, r, dir, ms) {
    if (!old) return;
    if (reduced() || !r) { // без движения: короткая смена прозрачности
      await Promise.all([play(old, [{ opacity: 1 }, { opacity: 0 }], reduced() ? 120 : 200), play(neu, [{ opacity: 0 }, { opacity: 1 }], reduced() ? 120 : 200)]);
      return;
    }
    stage.classList.add('anim');
    if (dir === 'in') {
      // старый слой разлетается от элемента, новый растёт из его прямоугольника
      await Promise.all([
        play(old, [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: .25 }, { transform: zoomed(r), opacity: 0 }], ms),
        play(neu, [{ transform: shrunk(r), opacity: 0 }, { opacity: 1, offset: .55 }, { transform: 'none', opacity: 1 }], ms),
      ]);
    } else {
      // зеркально: текущий слой сжимается в свой элемент, родитель съезжается с краёв
      await Promise.all([
        play(neu, [{ transform: zoomed(r), opacity: 0 }, { opacity: 1, offset: .75 }, { transform: 'none', opacity: 1 }], ms),
        play(old, [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: .45 }, { transform: shrunk(r), opacity: 0 }], ms),
      ]);
    }
    stage.classList.remove('anim');
  }

  // раскрыть элемент на весь экран
  async function zoomIn(el, entry, ms) {
    if (busy) return false;
    busy = true;
    try {
      const r = rectIn(el), old = view;
      stack.push(entry);
      view = build(entry);
      stage.append(view);
      chrome(true);
      if (tg && tg.HapticFeedback && tg.isVersionAtLeast && tg.isVersionAtLeast('6.1')) { try { tg.HapticFeedback.selectionChanged(); } catch (_) {} }
      await transition(old, view, r, 'in', ms || 480);
      old.remove();
      settle(view);
    } finally { busy = false; }
    return true;
  }

  // свернуть обратно в родительский элемент
  async function backStep(ms) {
    if (busy || stack.length < 2) return false;
    busy = true;
    try {
      const child = stack.pop(), old = view, parent = stack[stack.length - 1];
      view = build(parent);
      stage.prepend(view);
      chrome(true);
      const el = view.querySelector(`[data-k="${keyOf(child)}"]`);
      await transition(old, view, el ? rectIn(el) : null, 'out', ms || 440);
      old.remove();
      settle(view);
    } finally { busy = false; }
    return true;
  }
  // «назад» пользователя: сначала закрывает лист снизу, потом слой; прерывает перелёт
  function back() {
    flight++;
    if (closeSheet()) return;
    backStep(440);
  }

  // заменить верхний слой без зума (переключатель года)
  async function swap(entry) {
    if (busy) return;
    busy = true;
    try {
      const old = view;
      stack[stack.length - 1] = entry;
      view = build(entry);
      stage.append(view);
      chrome(true);
      await transition(old, view, null, 'swap');
      old.remove();
      settle(view);
    } finally { busy = false; }
  }

  function pathTo(date) {
    const [y, m, d] = date.split('-').map(Number);
    const k = clamp(lifeIndex(utc(y, m - 1, d), y), 0, 99);
    return [{ t: 'century' }, { t: 'quarters' }, { t: 'pentads', q: Math.floor(k / 25) }, { t: 'years', p: Math.floor(k / 5) },
      { t: 'year', k, y }, { t: 'month', y, m: m - 1 }, { t: 'day', date }];
  }

  // перелёт к нужному слою: сжаться до общего предка, потом раскрыться вниз по пути
  async function goTo(path) {
    if (busy) return;
    const my = ++flight;
    let k = 0;
    while (k < stack.length && k < path.length && same(stack[k], path[k])) k++;
    while (stack.length > Math.max(k, 1)) {
      if (!await backStep(300) || my !== flight) return;
    }
    for (let i = stack.length; i < path.length; i++) {
      await sleep(70);
      if (my !== flight) return;
      const el = view.querySelector(`[data-k="${keyOf(path[i])}"]`);
      if (!el) break;
      if (!await zoomIn(el, el._go.t === 'year' ? path[i] : el._go, 360)) return;
    }
  }

  stage.addEventListener('click', e => {
    // цель (карточка в строке целей, нить, главная цель) — своя карточка; клетки по-прежнему только зумят
    const g = e.target.closest('[data-goal]');
    if (g && view && view.contains(g)) { if (!busy) openGoal(g.dataset.goal); return; }
    const el = e.target.closest('.tap');
    if (el && el._go && view && view.contains(el)) { flight++; zoomIn(el, el._go); }
  });
  $back.addEventListener('click', back);
  document.addEventListener('keydown', e => {
    // в поле ввода клавиши — его (Backspace стирает букву, а не уводит со страницы)
    if (e.target && e.target.closest && e.target.closest('input, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
    if (e.key === 'Escape' || e.key === 'Backspace') back();
  });

  // Свайп назад: горизонтальный жест вправо (с любого места, лучше от левого края).
  // Вертикальные жесты не трогаем — ими прокручивается экран дня, а Telegram закрывает окно свайпом вниз.
  // На ползунках, поле итога и шкале суток свайпа нет — там палец двигает своё.
  let sw = null;
  stage.addEventListener('touchstart', e => {
    const t = e.touches[0];
    const own = e.target && e.target.closest && e.target.closest('input, textarea, .noswipe');
    sw = e.touches.length === 1 && !own ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
  }, { passive: true });
  stage.addEventListener('touchmove', e => {
    if (!sw) return;
    if (e.touches.length > 1) { sw = null; return; }
    const t = e.touches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y;
    // явно горизонтальный жест — наш, не отдаём его браузеру (иначе он листает свою историю)
    if (dx > 10 && Math.abs(dy) < dx && e.cancelable) e.preventDefault();
  }, { passive: false });
  stage.addEventListener('touchcancel', () => { sw = null; }, { passive: true });
  stage.addEventListener('touchend', e => {
    if (!sw) return;
    const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y, dt = Date.now() - sw.at;
    const fromEdge = sw.x < 32;
    if (dx > (fromEdge ? 40 : 70) && Math.abs(dy) < dx * 0.6 && dt < 800) back();
    sw = null;
  }, { passive: true });

  // «⟲ сейчас»: с любого масштаба — к текущему месяцу
  const $now = h('button', 'todaybtn');
  $now.append(h('span', '', '⟲'), h('span', 'tx', ' сейчас')); // на узком экране остаётся только значок
  $now.hidden = true;
  $now.setAttribute('aria-label', 'К текущему месяцу');
  $now.addEventListener('click', () => { closeSheet(); goTo(startStack()); });
  // v8: «Кодекс» — лор поверх текущего слоя (назад — туда, откуда открыли)
  const $codex = h('button', 'codexbtn');
  $codex.append(h('span', 'ci', '📜'), h('span', 'tx', ' Кодекс'));
  $codex.setAttribute('aria-label', 'Кодекс: лор и механика игры');
  $codex.addEventListener('click', () => openCodex());
  $bar.append($codex, $now);
  async function openCodex() {
    closeSheet();
    const top = stack[stack.length - 1];
    if (busy || !top || top.t === 'codex') return;
    flight++;
    busy = true;
    try {
      const old = view, entry = { t: 'codex' };
      stack.push(entry);
      view = build(entry);
      stage.append(view);
      chrome(true);
      await transition(old, view, null, 'in');
      old.remove();
      settle(view);
    } finally { busy = false; }
  }

  // ---------- связь с сервером ----------
  const $net = document.getElementById('net');
  function netBanner(text, retry = true) {
    if (!text) { $net.hidden = true; return; }
    $net.replaceChildren(retry === 'login' ? retryLine(text, loginSheet, 'Войти') : retryLine(text, retry ? checkServer : null));
    $net.hidden = false;
  }
  function checkServer() {
    // профиль и цели — параллельно: через медленный туннель каждый лишний круг заметен
    const goals = loadGoals().catch(() => {}); // нет целей — слои без них, без ошибок
    loadCounters().catch(() => {}); // нет счётчиков — месяц без строки счётчиков
    return api('/api/me').then(me => {
      netBanner('');
      if (me && /^\d{4}-\d{2}-\d{2}$/.test(me.birth || '') && me.birth !== storedBirth()) {
        try { localStorage.setItem(BIRTH_KEY, me.birth); } catch (_) {}
        initLife(me.birth);
        flight++;
        if (busy) return goals; // идёт анимация — новый ДР применится при следующем открытии
        stack = startStack();
        const v = build(stack[stack.length - 1]);
        stage.replaceChildren(v); view = v; chrome();
      }
      return goals;
    }, err => {
      if (err.kind === 'login') return netBanner('Календарь открыт не из Telegram — чтобы видеть квесты и шкалы, войди по ссылке от бота.', 'login');
      netBanner(errText(err, 'квесты и шкалы') + ' Слои календаря работают без сервера.');
      if (err.kind !== 'auth') healSoon();
    });
  }

  // ---------- самовосстановление связи ----------
  // Туннель меняет адрес; пока новый не дошёл до url.json (до минуты), запросы падают. Не ждём кнопку
  // «Повторить»: пока приложение на экране, раз в 15 с перечитываем адрес и пробуем снова (до 5 минут).
  // Связь вернулась — плашка прячется, экран, который не догрузился (или показан из сохранённого), перестраивается.
  let healTimer = 0, healTries = 0;
  function healSoon() {
    if (healTimer || document.hidden || healTries >= 20) return;
    healTimer = setTimeout(() => { healTimer = 0; healTries++; checkServer(); }, 15000);
  }
  function healed() {
    staleShown = false; healTries = 0;
    clearTimeout(healTimer); healTimer = 0;
    netBanner('');
    const top = stack[stack.length - 1];
    if (busy || !view || !top || (top.t === 'day' && !view.querySelector('.err:not([hidden])'))) return;
    const v = build(top); stage.replaceChildren(v); view = v; chrome(false);
  }

  // ---------- вход из браузера ----------
  // Код — из ссылки «…#login=<код>» (или «?login=»), вставленной целиком, или сам код.
  const codeOf = text => { const m = /(?:^|[#?&\s])login=([\w.-]+)/.exec(text) || /^\s*([\w-]{20,}\.[\w-]{43})\s*$/.exec(text); return m ? m[1] : ''; };
  async function login(code) {
    const r = await request('/api/login', { token: code });
    store.set(SESSION_KEY, r.session);
    closeSheet();
    netBanner('');
    toast('Вход выполнен — календарь запомнил этот телефон.', 3200);
    await checkServer();
    if (!busy && view) { const v = build(stack[stack.length - 1]); stage.replaceChildren(v); view = v; chrome(false); }
  }
  function loginSheet() {
    openSheet('Вход', body => {
      body.append(h('div', 'ask', 'Календарь открыт не из Telegram. Чтобы видеть и отмечать квесты, нужна ссылка для входа — '
        + 'её пришлёт бот в личку. Ссылка одноразовая и действует 10 минут; телефон запомнит вход.'));
      const ask = h('button', 'btn main wide', 'Прислать ссылку в Telegram');
      ask.onclick = async () => {
        ask.disabled = true;
        try { await request('/api/login/request', {}); toast('Ссылка отправлена — открой личку с ботом.', 4200); }
        catch (err) { toast(writeErr(err), 4200); }
        finally { ask.disabled = false; }
      };
      const inp = h('input', 'login-in');
      Object.assign(inp, { type: 'text', placeholder: 'или вставь сюда ссылку / код из сообщения', autocomplete: 'off', spellcheck: false });
      inp.setAttribute('autocapitalize', 'off');
      inp.setAttribute('autocorrect', 'off');
      const go = h('button', 'btn', 'Войти');
      const msg = h('div', 'login-msg');
      go.onclick = async () => {
        const code = codeOf(inp.value);
        if (!code) { msg.textContent = 'Это не похоже на ссылку для входа.'; return; }
        go.disabled = true; msg.textContent = '';
        try { await login(code); } catch (err) { msg.textContent = writeErr(err); } finally { go.disabled = false; }
      };
      inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') go.onclick(); });
      const row = h('div', 'btns');
      row.append(inp, go);
      body.append(ask, row, msg);
    });
  }
  // ссылка из сообщения бота открыта в браузере: код — в адресе; убрать его из адреса и обменять на вход
  function loginFromUrl() {
    if (tgInit()) return null;
    const code = codeOf(location.hash) || codeOf(location.search);
    if (!code) return null;
    try { history.replaceState(null, '', location.pathname); } catch (_) {}
    return login(code).catch(err => { netBanner(writeErr(err) + ' ', 'login'); });
  }
  window.addEventListener('online', checkServer);
  window.addEventListener('offline', () => netBanner('Нет интернета — квесты и шкалы не загрузятся. Слои календаря работают без сервера.'));

  // ---------- живое время: раз в минуту ----------
  let tickTimer = 0;
  function tick() {
    clearTimeout(tickTimer);
    const was = T.iso;
    T = readClock();
    initLife(birthIso);
    if (view && !busy) {
      const top = stack[stack.length - 1];
      // наступили новые сутки: слой перестраивается (экран дня — нет, чтобы не потерять набранный итог)
      if (T.iso !== was && top && top.t !== 'day') {
        const v = build(top);
        stage.replaceChildren(v); view = v;
      } else if (view._tick) view._tick();
      countersTick();
      chrome(false);
    }
    tickTimer = setTimeout(tick, 60000 - Date.now() % 60000 + 30);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    tick();
    // вернулись в приложение (иконка на iOS живёт в памяти часами): адрес туннеля мог смениться
    if (DISCOVERY && Date.now() - baseAt > BASE_TTL) findBase(true);
    if (!$net.hidden && (tgInit() || store.get(SESSION_KEY))) { healTries = 0; checkServer(); }
    if (G && Date.now() - goalsAt > 60000) loadGoals().catch(() => {}); // цели могли поменяться в чате
    if (C && Date.now() - countersAt > 60000) loadCounters().catch(() => {}); // и срывы
  });

  // высота сцены — для липкой шкалы суток на экране дня
  const measure = () => { fitScreen(); stage.style.setProperty('--sh', stage.clientHeight + 'px'); };
  window.addEventListener('resize', measure);
  if (window.ResizeObserver) new ResizeObserver(measure).observe(stage); // сцена меняется и без resize окна (баннер #net)
  window.addEventListener('orientationchange', () => setTimeout(measure, 300));

  // ---------- старт ----------
  function fail(text) {
    $title.textContent = 'Календарь жизни'; $sub.textContent = '';
    const v = h('div', 'view'); v.append(h('div', 'empty', text));
    stage.replaceChildren(v);
  }
  window.addEventListener('error', () => { if (!view) fail('Календарь не запустился из-за ошибки в приложении. Закрой и открой заново.'); });

  if (tg) {
    try {
      tg.ready(); tg.expand();
      if (tg.isVersionAtLeast && tg.isVersionAtLeast('6.1')) {
        // v7: цвет шапки и фона Telegram — из токена --bg-0 (style.css), запасной — тот же #0d0716
        const bg0 = getComputedStyle(document.documentElement).getPropertyValue('--bg-0').trim();
        const hex = /^#[0-9a-f]{6}$/i.test(bg0) ? bg0 : '#0d0716';
        tg.setHeaderColor(hex); tg.setBackgroundColor(hex);
      }
      if (tg.isVersionAtLeast && tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes(); // свайп вниз не закрывает окно посреди зума
      if (hasTgBack) tg.BackButton.onClick(back);
      if (tg.onEvent) {
        tg.onEvent('viewportChanged', measure);
        // v6: во весь экран (Bot API 8.0). Отступы — из safeAreaInset / contentSafeAreaInset: telegram-web-app.js кладёт их
        // в --tg-safe-area-inset-* и --tg-content-safe-area-inset-*, style.css складывает в --sat/--sab — шапка ниже кнопок Telegram.
        ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged'].forEach(ev => tg.onEvent(ev, measure));
      }
      // только на телефоне: на компьютере «во весь экран» развернул бы окно Telegram на весь монитор
      if (tg.isVersionAtLeast && tg.isVersionAtLeast('8.0') && /^(ios|android)$/.test(tg.platform) && !tg.isFullscreen) tg.requestFullscreen();
    } catch (_) {}
  }

  try {
    measure();
    initLife(storedBirth());
    stack = startStack();
    view = build(stack[stack.length - 1]);
    stage.replaceChildren(view);
    chrome();
    if (!reduced()) play(view, [{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], 450).then(() => settle(view));
  } catch (err) {
    fail('Календарь не смог построиться: ' + err.message);
  }
  tickTimer = setTimeout(tick, 60000 - Date.now() % 60000 + 30);
  if (!loginFromUrl()) checkServer();
  // service worker: оболочка из кеша — повторное открытие не ждёт туннель (в Telegram на iOS его нет — не страшно)
  // Новая версия (sw.js поменялся): новый worker сразу берёт страницу (skipWaiting + claim) — тогда один раз
  // перезагрузиться, чтобы не жить на старых файлах до следующего открытия. Не во время входа по ссылке:
  // код одноразовый, перезагрузка посреди обмена потеряла бы вход.
  if ('serviceWorker' in navigator && window.isSecureContext) {
    const hadWorker = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadWorker || reloaded || startedWithLogin) return;
      reloaded = true; location.reload();
    });
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
