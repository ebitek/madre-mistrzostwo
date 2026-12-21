// Mądre Mistrzostwo walk – główny kod dodatku (wersja 0.3.3).
// Ładowany przez skrypt Tampermonkeya madre-mistrzostwo.user.js (@require). Sam w sobie nie jest skryptem do instalacji.
/*
 * Jak to działa (skrót, pełny opis w README.md):
 *  - Bloki układa się od najważniejszego. W każdej swojej turze postać wybiera pierwszy blok od góry,
 *    którego warunki są spełnione i którego akcja jest dostępna (jest na pasku walki, nie odnawia się,
 *    starcza energii/many, przeciwnik w zasięgu). Gdy nic nie pasuje: zwykły atak, a gdy przeciwnik
 *    jest poza zasięgiem: krok do przodu (ta sama reguła, której używa klient gry przy końcu czasu tury).
 *  - Dane walki pochodzą wyłącznie z tego, co serwer wysyła klientowi (Engine.battle.warriorsList,
 *    pakiet "f": current, skills, w, m). Rozkazy wysyłane są dokładnie tak, jak robi to klient:
 *    fight&a=strike&id=, fight&a=move, fight&a=spell&s=ID&id=CEL.
 *  - Miejsca oznaczone "ZAŁOŻENIE" to rzeczy wywnioskowane z kodu klienta, których nie dało się
 *    potwierdzić bez testu w grze.
 */

(function () {
  'use strict';

  const W = window;
  const NS = 'madreMistrzostwo';
  const VERSION = '0.3.3';

  // Identyfikatory specjalne z klienta gry (SkillsData.specificSkills).
  const ATTACK = -1;
  const STEP = -2;

  // Kolejność bitów pola "buffs" wojownika (klient: Battle.updateWarriorBuffs, tablica nazw "buff").
  const STATUSES = [
    'Głęboka rana', 'Zranienie', 'Krytyczna głęboka rana', 'Zatrucie', 'Podpalenie',
    'Spowolnienie', 'Przyspieszenie', 'Odmrożenie', 'Porażenie'
  ];
  const ST_CURSE = 9; // Klątwa – nie ma jej w polu "buffs", śledzimy ją z logu walki (+legbon_curse / +mcurse)
  const STATUS_OPTS = STATUSES.map((n, i) => [i, n]).concat([[ST_CURSE, 'Klątwa']]);
  const PROFS = [['w', 'Wojownik'], ['p', 'Paladyn'], ['b', 'Tancerz ostrzy'], ['m', 'Mag'], ['h', 'Łowca'], ['t', 'Tropiciel']];

  // Warunki uproszczone na prośbę gracza (v0.2.0): bez dystansu, numeru i parzystości tury.
  const COND_TYPES = [
    ['ready', 'Zawsze, gdy gotowa'],
    ['res', 'Życie / energia / mana'],
    ['status', 'Efekt na postaci'],
    ['cd', 'Odnowienie umiejętności'],
    ['prev', 'Ostatnia akcja'],
    ['uses', 'Użyta w tej walce'],
    ['extra', 'Kolejna tura z rzędu'],
    ['cnt', 'Ilu w drużynie ma efekt'],
    ['team', 'Drużyna użyła umiejętności'],
    ['alive', 'Liczba żywych postaci']
  ];
  // stare typy z v0.1 – nadal działają w zapisanych blokach, ale nie można ich już dodać
  const LEGACY_TYPES = { dist: 'Dystans (wycofany)', turn: 'Numer tury (wycofany)', parity: 'Parzystość tury (wycofany)', streak: 'Tura z rzędu (wycofany)' };
  const WHO = [['me', 'Ja'], ['en', 'Przeciwnik (cel)']];
  // w walkach grupowych: sojusznicy
  const WHO_RES = WHO.concat([['ally_weak', 'Najsłabszy sojusznik'], ['ally_prof', 'Sojusznik profesji…']]);
  const WHO_ST = WHO.concat([['ally_any', 'Dowolny sojusznik'], ['ally_prof', 'Sojusznik profesji…']]);
  const RESOURCES = [
    ['hpp', 'Życie (%)'],
    ['en', 'Energia'],
    ['mp', 'Mana'],
    ['combo', 'Punkty kombinacji'],
    ['acp', 'Pancerz (%)']
  ];
  const LEGACY_RES = { enp: 'Energia (%)', mpp: 'Mana (%)', ac: 'Pancerz' };
  const CMPS = [['<', '<'], ['<=', '≤'], ['=', '='], ['>=', '≥'], ['>', '>'], ['!=', '≠']];
  const OPS = [['AND', 'ORAZ'], ['OR', 'LUB']];

  // ---------------------------------------------------------------- narzędzia

  const log = (...a) => console.log('[Mądre Mistrzostwo]', ...a);
  const warn = (...a) => console.warn('[Mądre Mistrzostwo]', ...a);

  function notify(text) {
    try {
      if (typeof W.message === 'function') { W.message(text); return; }
    } catch (e) { /* ignoruj */ }
    log(text);
  }

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem(NS + ':' + k);
        return v == null ? d : JSON.parse(v);
      } catch (e) { return d; }
    },
    set(k, v) {
      try { localStorage.setItem(NS + ':' + k, JSON.stringify(v)); } catch (e) { warn('zapis nieudany', e); }
    }
  };

  function el(tag, attrs, children) {
    const e = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    if (children) for (const c of [].concat(children)) if (c != null) e.append(c);
    return e;
  }

  function select(options, value, onChange, cls) {
    const s = el('select', { class: 'mm-sel' + (cls ? ' ' + cls : '') });
    for (const [v, label] of options) {
      const o = el('option', { value: String(v), text: label });
      if (String(v) === String(value)) o.selected = true;
      s.append(o);
    }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  function numInput(value, onChange) {
    const i = el('input', { class: 'mm-num', type: 'text', value: value == null ? '' : String(value) });
    i.addEventListener('input', () => onChange(i.value));
    return i;
  }

  function compare(a, cmp, b) {
    if (typeof a !== 'number' || isNaN(a) || typeof b !== 'number' || isNaN(b)) return false;
    switch (cmp) {
      case '<': return a < b;
      case '<=': return a <= b;
      case '=': return a === b;
      case '>=': return a >= b;
      case '>': return a > b;
      case '!=': return a !== b;
    }
    return false;
  }

  const num = (v) => {
    const n = parseFloat(String(v).replace(',', '.'));
    return isNaN(n) ? NaN : n;
  };

  // ---------------------------------------------------------------- tożsamość i konfiguracja

  const E = () => W.Engine;
  const heroId = () => { try { return E().hero.d.id; } catch (e) { return null; } };
  const worldName = () => (location.hostname.split('.')[0] || '').toLowerCase();
  function buildId() {
    try {
      const c = E().buildsManager.getBuildsCommons();
      const id = c && c.getCurrentId();
      return id == null ? 1 : id;
    } catch (e) { return 1; }
  }

  // sv 2 (0.3.3, decyzja gracza): ruch bez opóźnienia – starsze zapisane 350 ms zamieniamy jednorazowo na 0
  const defaultSettings = { sv: 2, groups: true, delay: 0, battleLog: true };
  function getSettings() {
    const st = store.get('settings', {}) || {};
    if (st.sv !== 2) { st.sv = 2; st.delay = 0; delete st.berserk; store.set('settings', st); }
    return Object.assign({}, defaultSettings, st);
  }
  function setSettings(s) { store.set('settings', s); }

  const cfgKey = (bid) => `cfg:${worldName()}:${heroId()}:${bid == null ? buildId() : bid}`;
  function normalizeCfg(c) {
    const cfg = Object.assign({ v: 1, mode: 'classic', blocks: [], names: {} }, c || {});
    if (!Array.isArray(cfg.blocks)) cfg.blocks = [];
    if (!cfg.names || typeof cfg.names !== 'object') cfg.names = {};
    return cfg;
  }
  const loadCfg = (bid) => normalizeCfg(store.get(cfgKey(bid), null));
  const saveCfg = (cfg, bid) => store.set(cfgKey(bid), cfg);

  // ---------------------------------------------------------------- warunki

  function evalItems(items, op, ctx, trace) {
    if (!items || !items.length) return true;
    if (op === 'OR') return items.some((i) => evalItem(i, ctx, trace));
    return items.every((i) => evalItem(i, ctx, trace));
  }

  function evalItem(it, ctx, trace) {
    if (it.g) return evalItems(it.items, it.op, ctx, trace);
    let r = false;
    try { r = evalCond(it, ctx); } catch (e) { warn('błąd warunku', it, e); r = false; }
    return r;
  }

  function resValue(s, res) {
    if (!s) return NaN;
    switch (res) {
      case 'hpp': return s.hpp;
      case 'en': return s.en;
      case 'enp': return s.en0 > 0 ? (s.en / s.en0) * 100 : NaN;
      case 'mp': return s.mp;
      case 'mpp': return s.mp0 > 0 ? (s.mp / s.mp0) * 100 : NaN;
      case 'ac': return s.ac;
      case 'acp': return s.ac0 > 0 ? (s.ac / s.ac0) * 100 : NaN;
      case 'combo': return s.combo;
    }
    return NaN;
  }

  function actMatches(a, act, name) {
    if (!a) return false;
    if (act === 'attack') return a.kind === 'attack';
    if (act === 'step') return a.kind === 'step';
    if (act === 'anyskill') return a.kind === 'skill';
    if (act === 'name') {
      const n = String(name || '').trim().toLowerCase();
      return a.kind === 'skill' && !!n && String(a.name || '').trim().toLowerCase() === n;
    }
    if (typeof act === 'string' && act.startsWith('id:')) return a.kind === 'skill' && a.id === parseInt(act.slice(3), 10);
    return false;
  }

  function hasStatus(w, st) {
    if (!w) return false;
    if (Number(st) === ST_CURSE) return !!B.cursed[String(w.id)];
    return !!(((w.buffs) | 0) & (1 << (st | 0)));
  }

  // sojusznicy (bez mnie), żywi; opcjonalnie tylko danej profesji
  function alliesOf(ctx, prof) {
    return ctx.allies.filter((a) => !prof || String(a.prof || '').toLowerCase() === prof);
  }

  function evalCond(c, ctx) {
    const who = c.who === 'en' ? ctx.en : ctx.me;
    switch (c.t) {
      case 'res': {
        if (c.who === 'ally_weak' || c.who === 'ally_prof') {
          const list = alliesOf(ctx, c.who === 'ally_prof' ? c.prof : null);
          if (!list.length) return false;
          if (c.who === 'ally_weak') {
            const w = list.reduce((x, y) => (y.hpp < x.hpp ? y : x));
            return compare(resValue(w, c.res), c.cmp, num(c.val));
          }
          return list.some((w) => compare(resValue(w, c.res), c.cmp, num(c.val)));
        }
        return compare(resValue(who, c.res), c.cmp, num(c.val));
      }
      case 'status': {
        let has;
        if (c.who === 'ally_any' || c.who === 'ally_prof') {
          has = alliesOf(ctx, c.who === 'ally_prof' ? c.prof : null).some((w) => hasStatus(w, c.st));
        } else has = hasStatus(who, c.st);
        return c.is === false ? !has : has;
      }
      case 'cnt': {
        const n = [ctx.me].concat(ctx.allies).filter((w) => hasStatus(w, c.st)).length;
        return compare(n, c.cmp, num(c.val));
      }
      case 'team': {
        const name = String(c.name || '').trim().toLowerCase();
        if (!name) return false;
        const from = B.round - Math.max(1, num(c.turns) || 1) + 1;
        const n = B.teamCasts.filter((x) => x.r >= from && x.name === name).length;
        return compare(n, c.cmp, num(c.val));
      }
      case 'alive': return compare(c.side === 'al' ? ctx.allies.length + 1 : ctx.enemies.length, c.cmp, num(c.val));
      case 'ready': return true; // dostępność (odnowienie, energia, mana, pasek) sprawdza się zawsze
      case 'extra': { const x = ctx.streak > 1; return c.is === false ? !x : x; }
      case 'cd': {
        const w = W_(ctx.me.id);
        const id = Number(c.skill);
        const cd = w && Array.isArray(w.cooldowns) ? w.cooldowns.find((q) => Number(q[0]) === id) : null;
        const ready = !(cd && Number(cd[1]) > 0);
        return c.ready === false ? !ready : ready;
      }
      case 'dist': return compare(ctx.dist, c.cmp, num(c.val));
      case 'turn': return compare(ctx.turn, c.cmp, num(c.val));
      case 'parity': return c.even ? ctx.turn % 2 === 0 : ctx.turn % 2 === 1;
      case 'streak': return compare(ctx.streak, c.cmp, num(c.val));
      case 'prev': {
        const h = ctx.hist[c.who === 'en' ? 'en' : 'me'];
        const m = actMatches(h.last, c.act, c.name);
        return c.is === false ? !m : m;
      }
      case 'uses': {
        const h = ctx.hist[c.who === 'en' ? 'en' : 'me'];
        const n = h.list.filter((a) => actMatches(a, c.act, c.name)).length;
        return compare(n, c.cmp, num(c.val));
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- stan walki

  const B = newBattleState();
  function newBattleState() {
    return {
      inBattle: false, smart: false, origin: null, quickRequested: false,
      heroId: null, enemyId: null, is1v1: false, buildId: null, cfg: null,
      current: null, phase: 'idle', timer: null, watchdog: null, failed: new Set(), tries: 0, rejects: {},
      myTurns: 0, streak: 0, lastActorId: null,
      hist: {}, ac0: {}, lastDecision: '', record: null, fastCancelAt: 0, notified1v1: false,
      supported: false, allyIds: [], enemyIds: [], cursed: {}, round: 0, teamCasts: []
    };
  }
  let pendingQuick = 0; // czas ostatniego przechwyconego "Szybka walka" (PPM na przeciwniku)
  let origG = null;

  function W_(id) {
    try { return E().battle.warriorsList[String(id)] || null; } catch (e) { return null; }
  }

  function acOf(w) {
    if (!w) return NaN;
    const a = w.ac;
    if (a && typeof a === 'object') return Number(a.cur);
    return a == null ? NaN : Number(a);
  }

  function snap(w) {
    if (!w) return null;
    const hpp = typeof w.getHpp === 'function' ? Number(w.getHpp()) : Number(w.hpp);
    const ac = acOf(w);
    return {
      id: w.id, name: w.name, npc: !!w.npc, prof: w.prof, lvl: w.lvl,
      hpp, en: num(w.energy), en0: num(w.energy0), mp: num(w.mana), mp0: num(w.mana0),
      ac, ac0: B.ac0[String(w.id)] || NaN, combo: num(w.combo), buffs: w.buffs | 0,
      y: num(w.y), fast: num(w.fast)
    };
  }

  function teamCheck() {
    const list = E().battle.warriorsList || {};
    const hid = String(heroId());
    const hero = list[hid];
    if (!hero) return { ok: false };
    const allies = [], enemies = [];
    for (const id in list) {
      if (id === hid) continue;
      (list[id].team === hero.team ? allies : enemies).push(id);
    }
    // decyzja gracza (21.12): dodatek działa TYLKO w walkach z graczami – z potworami zawsze zwykła Szybka walka gry
    const pvp = enemies.length > 0 && enemies.every((id) => !Number(list[id].npc));
    return { ok: allies.length === 0 && enemies.length === 1, enemyId: enemies[0] || null, hero, allies, enemies, pvp,
      group: enemies.length > 0 && !(allies.length === 0 && enemies.length === 1) };
  }

  // Dystans w krokach potrzebnych do zwarcia: 0 = zwarcie (różnica linii ≤ 1, Mechanika walk 2.3).
  function distance(me, en) {
    if (!me || !en || isNaN(me.y) || isNaN(en.y)) return NaN;
    return Math.max(0, Math.abs(en.y - me.y) - 1);
  }

  // ---------------------------------------------------------------- dziennik walki (z logu serwera)

  function parseMsg(s) {
    const parts = String(s).split(';');
    if (parts.length < 2) return null;
    const a = parseInt(parts[0].split('=')[0], 10);
    const t = parseInt(parts[1].split('=')[0], 10);
    const kv = {};
    for (const p of parts.slice(2)) {
      const i = p.indexOf('=');
      const k = i < 0 ? p : p.slice(0, i);
      if (!(k in kv)) kv[k] = i < 0 ? '' : p.slice(i + 1);
    }
    return { a, t, kv };
  }

  // ZAŁOŻENIE: wpis z "skillId"/"tspell"/"prepare" = użycie umiejętności, "step" = krok,
  // wpis z obrażeniami lub unikiem/blokiem/parowaniem bez umiejętności = zwykły atak.
  function actionOf(m) {
    if (!m || !m.a) return null;
    const kv = m.kv;
    if ('skillId' in kv) return { kind: 'skill', id: parseInt(kv.skillId, 10), name: kv.tspell || kv.prepare || null };
    if ('tspell' in kv) return { kind: 'skill', id: null, name: kv.tspell };
    if ('prepare' in kv) return { kind: 'skill', id: null, name: kv.prepare };
    if ('step' in kv) return { kind: 'step' };
    if (m.t && m.t !== m.a) {
      for (const k in kv) {
        if (/^\+.*dmg/.test(k) || k === '-blok' || k === '-evade' || k === '-parry' || k === '+crit' || k === '+verycrit') {
          return { kind: 'attack' };
        }
      }
    }
    return null;
  }

  function histOf(id) {
    const k = String(id);
    if (!B.hist[k]) B.hist[k] = { last: null, list: [] };
    return B.hist[k];
  }

  function isTeammate(id) {
    const s = String(id);
    if (s === String(B.heroId)) return true;
    const hero = W_(B.heroId), w = W_(s);
    return !!(hero && w && w.team === hero.team);
  }

  function processMessages(m) {
    if (!m) return;
    const msgs = Array.isArray(m) ? m : Object.keys(m).sort((x, y) => x - y).map((k) => m[k]);
    let prevActor = null, prevKind = null;
    for (const raw of msgs) {
      // pełny log walki z serwera (obrażenia, krytyki, leczenie, absorpcja) – do analizy walk
      if (B.record && B.record.raw && B.record.raw.length < 3000) B.record.raw.push(String(raw));
      const pm = parseMsg(raw);
      if (!pm) continue;
      if (B.record && 'winner' in pm.kv) B.record.winner = pm.kv.winner;
      // ZAŁOŻENIE: "+legbon_curse" / "+mcurse" we wpisie ataku = klątwa nałożona na cel tego wpisu;
      // klątwa blokuje najbliższą akcję celu, więc znika po jego kolejnej turze.
      if (pm.t && ('+legbon_curse' in pm.kv || '+mcurse' in pm.kv)) B.cursed[String(pm.t)] = 'new';
      const act = actionOf(pm);
      if (!act) continue;
      if (B.cursed[String(pm.a)] && !(pm.t && ('+legbon_curse' in pm.kv || '+mcurse' in pm.kv) && String(pm.t) === String(pm.a))) delete B.cursed[String(pm.a)];
      // umiejętność połączona z atakiem daje kilka wpisów – liczymy jedną akcję na wykonawcę z rzędu
      if (prevActor === pm.a && prevKind === 'skill' && act.kind === 'attack') continue;
      if (prevActor === pm.a && prevKind === act.kind && act.kind !== 'step') continue;
      const h = histOf(pm.a);
      h.last = act;
      h.list.push(act);
      if (String(pm.a) === String(B.heroId)) B.round++;
      if (act.kind === 'skill' && act.name && isTeammate(pm.a)) {
        B.teamCasts.push({ r: B.round, by: String(pm.a), name: String(act.name).trim().toLowerCase() });
      }
      B.lastActorId = String(pm.a);
      prevActor = pm.a;
      prevKind = act.kind;
    }
  }

  // ---------------------------------------------------------------- dostępność akcji

  function profFlags() {
    const p = (E().hero.d.prof || '').toLowerCase();
    return { ranger: p === 't' || p === 'h', mage: p === 'm' };
  }

  function canAttack(tooFar) {
    if (!tooFar) return true;
    const b = E().battle, f = profFlags();
    try {
      // dokładnie ta sama reguła, co w kliencie (Battle.huntersCanAttack / mageCanAttack)
      return !!b.huntersCanAttack(f.ranger, true) || !!b.mageCanAttack(f.mage, true);
    } catch (e) { return false; }
  }

  function canStep(me) {
    const b = E().battle, f = profFlags();
    try {
      if (!b.mageCanOneStep(f.mage)) return false;
      if (!b.huntersCanOneStep(f.ranger)) return false;
    } catch (e) { /* ignoruj */ }
    return !(me && me.y === 4); // klient: "last-line"
  }

  function parseCost(cost) {
    if (!cost || cost === '-') return null;
    const s = String(cost);
    const type = s[s.length - 1];
    const v = parseInt(s, 10);
    if ((type !== 'e' && type !== 'm') || isNaN(v)) return null;
    return { type, v };
  }

  function actionName(act, cfg) {
    if (act === ATTACK) return 'Zwykły atak';
    if (act === STEP) return 'Krok do przodu';
    try {
      const s = E().battle.getAllBattleSkill()[act];
      if (s && s.name) return s.name;
    } catch (e) { /* ignoruj */ }
    return (cfg && cfg.names && cfg.names[act]) || ('umiejętność #' + act);
  }

  // Zwraca {ok, cmd, why}
  function checkAction(act, ctx) {
    const me = ctx.me, en = ctx.en;
    const tooFar = ctx.dist > 0;
    if (act === ATTACK) {
      if (!canAttack(tooFar)) return { ok: false, why: 'przeciwnik poza zasięgiem' };
      return { ok: true, cmd: 'fight&a=strike&id=' + en.id };
    }
    if (act === STEP) {
      if (!canStep(me)) return { ok: false, why: 'krok niemożliwy' };
      return { ok: true, cmd: 'fight&a=move' };
    }
    const b = E().battle;
    const all = (b.getAllBattleSkill && b.getAllBattleSkill()) || {};
    const s = all[act];
    if (!s) return { ok: false, why: 'brak na pasku walki' };
    try { if (b.checkDisabled(act)) return { ok: false, why: 'niespełnione wymagania' }; } catch (e) { /* lista pusta */ }
    const w = W_(me.id);
    const cd = w && Array.isArray(w.cooldowns) ? w.cooldowns.find((c) => Number(c[0]) === Number(act)) : null;
    if (cd && Number(cd[1]) > 0) return { ok: false, why: 'odnawia się (' + cd[1] + ')' };
    const cost = parseCost(s.cost);
    if (cost) {
      const have = cost.type === 'e' ? me.en : me.mp;
      if (!(have >= cost.v)) return { ok: false, why: cost.type === 'e' ? 'za mało energii' : 'za mało many' };
    }
    const attr = Number(s.attr) || 0;
    if ((attr & 2) && tooFar) return { ok: false, why: 'za daleko (zwarcie)' };
    let target;
    if (attr & 8) target = me.id;                    // na siebie (Mistrzostwo: zawsze na siebie, gdy się da)
    else if (attr & 16) {
      if (!ctx.allies.length) return { ok: false, why: 'tylko na sojusznika' };
      target = ctx.allies.reduce((x, y) => (y.hpp < x.hpp ? y : x)).id; // najsłabszy sojusznik
    }
    else target = en.id;                             // na przeciwnika
    if (ctx.failed.has(act)) return { ok: false, why: 'serwer odrzucił w tej turze' };
    if ((B.rejects[act] || 0) >= 2) return { ok: false, why: 'serwer odrzuca w tej walce' };
    return { ok: true, cmd: 'fight&a=spell&s=' + act + '&id=' + target };
  }

  function decide(ctx) {
    const cfg = B.cfg || { blocks: [] };
    const skipped = [];
    for (let i = 0; i < cfg.blocks.length; i++) {
      const bl = cfg.blocks[i];
      if (bl.act == null || bl.off) continue;
      if (!evalItems(bl.items, bl.op, ctx)) continue;
      const act = Number(bl.act);
      const chk = checkAction(act, ctx);
      if (chk.ok) return { cmd: chk.cmd, act, block: i + 1, why: 'Blok ' + (i + 1), skipped };
      skipped.push('Blok ' + (i + 1) + ': ' + chk.why);
    }
    // domyślnie: zwykły atak, a poza zasięgiem krok (jak klient przy końcu czasu tury)
    const atk = checkAction(ATTACK, ctx);
    if (atk.ok) return { cmd: atk.cmd, act: ATTACK, block: 0, why: 'domyślny atak', skipped };
    const st = checkAction(STEP, ctx);
    if (st.ok) return { cmd: st.cmd, act: STEP, block: 0, why: 'domyślny krok', skipped };
    return { cmd: 'fight&a=strike&id=' + ctx.en.id, act: ATTACK, block: 0, why: 'atak (ostatnia deska ratunku)', skipped };
  }

  const alive = (s) => s && !(s.hpp <= 0);

  // Cel ataku: przeciwnik zaznaczony w oknie walki, a gdy go nie ma lub nie żyje – najbliższy żywy
  // (przy równej odległości ten z najmniejszym życiem). W walce 1 na 1 to zawsze jedyny przeciwnik.
  function pickEnemy(me, enemies) {
    if (!enemies.length) return null;
    let mark = null;
    try { mark = E().battle.getMarkObject && E().battle.getMarkObject(); } catch (e) { mark = null; }
    const marked = mark != null && enemies.find((x) => String(x.id) === String(mark));
    if (marked) return marked;
    return enemies.slice().sort((a, b) => (distance(me, a) - distance(me, b)) || (a.hpp - b.hpp))[0];
  }

  function buildCtx() {
    const me = snap(W_(B.heroId));
    if (!me) return null;
    const tc = teamCheck();
    const allies = (tc.allies || []).map((id) => snap(W_(id))).filter(alive);
    const enemies = (tc.enemies || []).map((id) => snap(W_(id))).filter(alive);
    const en = pickEnemy(me, enemies);
    if (!en) return null;
    B.enemyId = String(en.id);
    return {
      me, en, allies, enemies, dist: distance(me, en), turn: B.myTurns, streak: B.streak, failed: B.failed,
      hist: { me: histOf(B.heroId), en: histOf(en.id) }
    };
  }

  // ---------------------------------------------------------------- sterowanie turą

  function send(cmd) {
    if (!origG) return;
    origG.call(W, cmd, function () {});
  }

  function clearTimers() {
    if (B.timer) { clearTimeout(B.timer); B.timer = null; }
    if (B.watchdog) { clearTimeout(B.watchdog); B.watchdog = null; }
  }

  function startTurn() {
    clearTimers();
    B.myTurns++;
    B.streak = B.lastActorId === String(B.heroId) ? B.streak + 1 : 1;
    B.failed = new Set();
    B.tries = 0;
    B.phase = 'scheduled';
    const delay = Math.max(0, Math.min(5000, Number(getSettings().delay) || 0));
    B.timer = setTimeout(act, delay);
  }

  function act() {
    B.timer = null;
    if (!B.smart || !B.inBattle || String(B.current) !== String(B.heroId)) { B.phase = 'idle'; return; }
    const b = E().battle;
    if (b.endBattleForMe || b.isAuto) { B.phase = 'idle'; return; }
    const ctx = buildCtx();
    if (!ctx) { B.phase = 'idle'; return; }
    const d = decide(ctx);
    B.lastDecision = 'Tura ' + B.myTurns + (B.streak > 1 ? ' (' + B.streak + '. z rzędu)' : '') + ': ' +
      actionName(d.act, B.cfg) + ' – ' + d.why;
    updateBadge(d.skipped);
    if (B.record) {
      B.record.turns.push({
        turn: B.myTurns, streak: B.streak, dist: ctx.dist, block: d.block, act: d.act,
        me: { hpp: ctx.me.hpp, en: ctx.me.en, mp: ctx.me.mp, ac: ctx.me.ac, combo: ctx.me.combo, buffs: ctx.me.buffs },
        en: { hpp: ctx.en.hpp, en: ctx.en.en, mp: ctx.en.mp, ac: ctx.en.ac, combo: ctx.en.combo, buffs: ctx.en.buffs },
        skipped: d.skipped
      });
    }
    B.phase = 'sent';
    B.tries++;
    B.lastAct = d.act;
    send(d.cmd);
    B.watchdog = setTimeout(onNoAnswer, 2500);
  }

  // Serwer nie rozpatrzył ruchu (np. odrzucił umiejętność) – próbujemy następnego bloku w tej samej turze.
  function onNoAnswer() {
    B.watchdog = null;
    if (B.phase !== 'sent' || String(B.current) !== String(B.heroId)) return;
    if (B.tries >= 5) { B.phase = 'idle'; notify('Mądre mistrzostwo: serwer nie przyjmuje ruchu, oddaję turę graczowi.'); return; }
    if (B.lastAct != null && B.lastAct !== ATTACK && B.lastAct !== STEP) {
      B.failed.add(B.lastAct);
      B.rejects[B.lastAct] = (B.rejects[B.lastAct] || 0) + 1;
    }
    B.phase = 'scheduled';
    act();
  }

  // ---------------------------------------------------------------- obsługa pakietu walki

  function onBattleBefore(f) {
    if (f && (f.init === 1 || f.init === '1' || f.init === true)) {
      clearTimers();
      const keepQuick = Date.now() - pendingQuick < 8000;
      Object.assign(B, newBattleState());
      B.inBattle = true;
      B.quickRequested = keepQuick;
      B.origin = keepQuick ? 'quick' : 'external';
      pendingQuick = 0;
      B.heroId = heroId();
      B.buildId = buildId();
      B.cfg = loadCfg(B.buildId);
      if (getSettings().battleLog) {
        B.record = { ts: Date.now(), world: worldName(), hero: B.heroId, build: B.buildId, turns: [], winner: null, raw: [], warriors: {} };
        // statystyki własnej postaci z chwili rozpoczęcia walki
        try { const d = E().hero.d; B.record.heroStats = JSON.parse(JSON.stringify(d.warrior_stats || d.stats || null)); B.record.heroLvl = d.lvl; B.record.heroProf = d.prof; } catch (e) { /* brak danych */ }
      }
    }
  }

  function onBattleAfter(f) {
    if (!f) return;
    const b = E().battle;
    if (!B.inBattle && b && b.show) {
      // dodatek wczytany w trakcie walki
      B.inBattle = true; B.heroId = heroId(); B.buildId = buildId(); B.cfg = loadCfg(B.buildId);
      B.origin = 'external';
    }
    if (!B.inBattle) return;

    if (f.w) {
      // surowe dane wojowników z serwera (pierwszy pakiet = stan startowy: życie, pancerz, odporności…)
      if (B.record && B.record.warriors) for (const id in f.w) if (!B.record.warriors[id]) { try { B.record.warriors[id] = JSON.parse(JSON.stringify(f.w[id])); } catch (e) { /* pomiń */ } }
      for (const id in f.w) {
        const w = W_(id);
        const ac = acOf(w);
        if (!isNaN(ac)) B.ac0[String(id)] = Math.max(B.ac0[String(id)] || 0, ac);
      }
      const tc = teamCheck();
      B.is1v1 = tc.ok;
      B.supported = tc.pvp && (tc.ok || (tc.group && !!getSettings().groups));
      if (tc.ok) B.enemyId = tc.enemyId;
      if (B.record && tc.ok) {
        const en = W_(tc.enemyId);
        if (en) B.record.enemy = { id: tc.enemyId, name: en.name, lvl: en.lvl, prof: en.prof, npc: !!en.npc };
      }
    }

    const isInit = f.init === 1 || f.init === '1' || f.init === true;
    if (isInit && B.cfg && B.cfg.mode === 'smart') {
      if (B.quickRequested) {
        if (B.supported) B.smart = true;
        else {
          // walka z potworem albo grupowa przy wyłączonej opcji – oddajemy walkę zwykłej Szybkiej walce
          send('fight&a=f&enabled=1');
        }
      }
    }

    if (f.m) processMessages(f.m);

    // klasyczna szybka walka serwera nie może grać równolegle z blokami
    if (B.smart) {
      const hero = W_(B.heroId);
      if (hero && Number(hero.fast) > 0 && Date.now() - B.fastCancelAt > 3000) {
        B.fastCancelAt = Date.now();
        send('fight&a=f&enabled=0');
      }
    }

    const prevCurrent = B.current;
    if (f.current != null) B.current = String(f.current);
    // klątwa przepada, gdy przeklęta postać miała swoją turę (zablokowana akcja może nie trafić do logu)
    if (prevCurrent != null && B.current !== prevCurrent && B.cursed[prevCurrent] === 'seen') delete B.cursed[prevCurrent];
    if (f.current != null) for (const id in B.cursed) if (B.cursed[id] === 'new' && id === B.current) B.cursed[id] = 'seen';

    const ended = !!(f.endBattle || f.close || (f.move != null && f.move < 0) || b.endBattleForMe);
    if (ended) { finishBattle(f); updateBadge(); return; }

    if (f.m && B.phase === 'sent') { B.phase = 'idle'; clearTimers(); }
    if (f.m && B.phase === 'scheduled') { B.phase = 'idle'; clearTimers(); }

    const myTurn = String(B.current) === String(B.heroId);
    if (!myTurn) { if (B.phase !== 'idle') { B.phase = 'idle'; clearTimers(); } }
    else if (B.smart && B.supported && B.phase === 'idle') {
      const newInfo = f.m != null || (f.current != null && String(f.current) !== String(prevCurrent)) || f.move != null || isInit;
      if (newInfo) startTurn();
    }
    updateBadge();
  }

  function finishBattle(f) {
    clearTimers();
    B.phase = 'idle';
    if (B.record && (B.record.turns.length || (B.record.raw && B.record.raw.length))) {
      const nick = (() => { try { return E().hero.d.nick; } catch (e) { return null; } })();
      B.record.result = B.record.winner == null ? null : (B.record.winner === nick ? 'win' : (B.record.winner === '?' ? 'draw' : 'lose'));
      B.record.smart = B.smart;
      B.record.origin = B.origin;
      const all = store.get('battleLog', []);
      all.push(B.record);
      while (all.length > 60) all.shift(); // surowe logi są większe
      // przy braku miejsca w localStorage wypadają najstarsze walki
      for (;;) { try { localStorage.setItem(NS + ':battleLog', JSON.stringify(all)); break; } catch (e) { if (all.length <= 1) { warn('dziennik: brak miejsca', e); break; } all.shift(); } }
    }
    B.record = null;
    if (f && f.close) { B.inBattle = false; B.smart = false; }
  }

  // Kliknięcie "Szybka walka" w oknie walki (lub klawisz F) przy aktywnym trybie Inteligentnym.
  function toggleSmartInBattle() {
    const tc = teamCheck();
    const supported = tc.pvp && (tc.ok || (tc.group && !!getSettings().groups));
    if (!supported) return false; // walka grupowa przy wyłączonej opcji – niech działa zwykła szybka walka
    if (!B.inBattle) { B.inBattle = true; B.heroId = heroId(); B.buildId = buildId(); B.cfg = loadCfg(B.buildId); }
    if (tc.ok) B.enemyId = tc.enemyId;
    B.is1v1 = tc.ok; B.supported = true;
    // przejęcie w trakcie walki: numer tury liczymy od akcji widocznych w logu
    if (B.myTurns === 0) B.myTurns = histOf(B.heroId).list.length;
    B.smart = !B.smart;
    if (B.smart) {
      notify('Mądre mistrzostwo przejmuje walkę.');
      if (String(B.current) === String(B.heroId) && B.phase === 'idle') startTurn();
    } else {
      clearTimers(); B.phase = 'idle';
      notify('Mądre mistrzostwo: tura wraca do gracza.');
    }
    updateBadge();
    return true;
  }

  // ---------------------------------------------------------------- przechwycenie rozkazów klienta

  function filterCommand(cmd) {
    if (typeof cmd !== 'string') return cmd;
    let cfg;
    try { cfg = (B.inBattle && B.cfg) ? B.cfg : loadCfg(); } catch (e) { return cmd; }
    if (!cfg || cfg.mode !== 'smart') return cmd;

    // PPM na przeciwniku / skrót "Szybka walka z potworem": fight&a=attack&id=...&ff=1
    const atkId = /^fight&a=attack&id=(-?\d+)/.exec(cmd);
    if (atkId && Number(atkId[1]) > 0 && /&ff=1(?=&|$)/.test(cmd)) { // tylko gracze (potwory mają ujemne id)
      pendingQuick = Date.now();
      return cmd.replace(/&ff=1(?=&|$)/, '');
    }
    // przycisk "Szybka walka" w oknie walki / klawisz F
    if (/^fight&a=f&enabled=1(?=&|$)/.test(cmd)) {
      const b = E().battle;
      if (b && b.show && !b.endBattleForMe) {
        if (toggleSmartInBattle()) return null;
      }
    }
    return cmd;
  }

  function installG() {
    if (typeof W._g !== 'function' || W._g.__mm) return !!(W._g && W._g.__mm);
    origG = W._g;
    const wrapped = function (cmd, cb, x) {
      let c = cmd;
      try { c = filterCommand(cmd); } catch (e) { warn(e); c = cmd; }
      if (c === null) return;
      return origG.call(this, c, cb, x);
    };
    wrapped.__mm = true;
    W._g = wrapped;
    return true;
  }

  function wrap(obj, name, before, after) {
    const orig = obj[name];
    if (typeof orig !== 'function' || orig.__mm) return;
    const f = function () {
      try { before && before.apply(this, arguments); } catch (e) { warn(e); }
      const r = orig.apply(this, arguments);
      try { after && after.apply(this, arguments); } catch (e) { warn(e); }
      return r;
    };
    f.__mm = true;
    obj[name] = f;
  }

  function installDispatcher() {
    const d = E() && E().communication && E().communication.dispatcher;
    if (!d) return false;
    wrap(d, 'on_f', (f) => onBattleBefore(f), (f) => onBattleAfter(f));
    wrap(d, 'on_battleskills', null, () => setTimeout(mountEditor, 0));
    wrap(d, 'on_skill_list', null, () => setTimeout(checkEditor, 0));
    return true;
  }

  // ---------------------------------------------------------------- znacznik w oknie walki

  function updateBadge(skipped) {
    let b;
    try { b = E().battle; } catch (e) { return; }
    let badge = document.querySelector('.mm-badge');
    if (!b || !b.show) { if (badge) badge.remove(); return; }
    if (!badge) {
      badge = el('div', { class: 'mm-badge', title: 'Kliknij, aby przejąć walkę / oddać turę graczowi' });
      badge.addEventListener('click', () => {
        const cfg = B.cfg || loadCfg();
        if (cfg.mode !== 'smart') { notify('Mądre mistrzostwo: dla tego zestawu wybrano „Klasyczne”.'); return; }
        if (!toggleSmartInBattle()) notify('Mądre mistrzostwo działa tylko w walkach z graczami (walki grupowe: ustawienia dodatku).');
      });
      let host = null;
      try { host = b.getBattleController && b.getBattleController()[0]; } catch (e) { host = null; }
      (host || document.body).append(badge);
      if (!host) badge.classList.add('mm-badge-floating');
    }
    const on = B.smart && B.supported;
    badge.classList.toggle('mm-on', on);
    badge.textContent = 'Mądre mistrzostwo: ' + (on ? 'WŁ.' : 'WYŁ.') + (on && B.lastDecision ? ' · ' + B.lastDecision : '');
    if (skipped && skipped.length) badge.title = 'Pominięte: ' + skipped.join('; ');
  }

  // ---------------------------------------------------------------- edytor w oknie umiejętności

  let ui = null; // {root, tabs, panel, bottom, cfg, bid, tab, saveT}

  function skillOptions(cfg) {
    const opts = [[STEP, 'Krok do przodu'], [ATTACK, 'Zwykły atak']];
    try {
      const s = E().skills.getSkills();
      const list = [];
      for (const key in s) {
        const sk = s[key];
        if (key === 'skill_106' || sk.type !== 'active' || !(Number(sk.cLvl) > 0)) continue;
        const id = Number(sk.id);
        list.push([id, sk.name]);
        cfg.names[id] = sk.name;
      }
      list.sort((a, b) => a[1].localeCompare(b[1], 'pl'));
      opts.push(...list);
    } catch (e) { /* okno zamknięte */ }
    for (const bl of cfg.blocks) {
      if (bl.act != null && !opts.some((o) => Number(o[0]) === Number(bl.act))) {
        opts.push([Number(bl.act), (cfg.names[bl.act] || ('#' + bl.act)) + ' (nienauczona)']);
      }
    }
    return opts;
  }

  function actOptions(who, cfg) {
    const o = [['attack', 'Zwykły atak'], ['step', 'Krok do przodu'], ['anyskill', 'Dowolna umiejętność']];
    if (who === 'en') {
      o.push(['name', 'Umiejętność o nazwie…']);
    } else {
      for (const [id, name] of skillOptions(cfg)) if (id !== ATTACK && id !== STEP) o.push(['id:' + id, name]);
    }
    return o;
  }

  function newCond() { return { t: 'ready' }; }
  function newGroup() { return { g: true, op: 'AND', items: [newCond()] }; }
  function newBlock() { return { act: ATTACK, op: 'AND', items: [] }; }

  function defaultsForType(t) {
    switch (t) {
      case 'ready': return { t };
      case 'res': return { t, who: 'me', res: 'hpp', cmp: '<', val: 40 };
      case 'cd': return { t, skill: null, ready: false };
      case 'extra': return { t, is: true };
      case 'cnt': return { t, st: ST_CURSE, cmp: '>=', val: 1 };
      case 'team': return { t, name: '', turns: 3, cmp: '<', val: 2 };
      case 'alive': return { t, side: 'en', cmp: '>', val: 1 };
      case 'status': return { t, who: 'en', st: 0, is: true };
      case 'dist': return { t, cmp: '>', val: 0 };
      case 'turn': return { t, cmp: '=', val: 1 };
      case 'parity': return { t, even: true };
      case 'streak': return { t, cmp: '>=', val: 2 };
      case 'prev': return { t, who: 'me', is: true, act: 'attack' };
      case 'uses': return { t, who: 'me', act: 'attack', cmp: '=', val: 0 };
    }
    return newCond();
  }

  function scheduleSave() {
    if (!ui) return;
    clearTimeout(ui.saveT);
    ui.saveT = setTimeout(() => { saveCfg(ui.cfg, ui.bid); flashSaved(); }, 250);
  }
  function flashSaved() {
    const s = ui && ui.panel && ui.panel.querySelector('.mm-saved');
    if (!s) return;
    s.textContent = 'Zapisano';
    clearTimeout(s._t);
    s._t = setTimeout(() => { s.textContent = ''; }, 1200);
  }
  function changed(structural) {
    scheduleSave();
    if (structural) renderList();
  }

  function condRow(c, parentItems) {
    const row = el('div', { class: 'mm-cond' });
    const set = (k, structural) => (v) => { c[k] = v; changed(structural); };
    const typeOpts = LEGACY_TYPES[c.t] ? COND_TYPES.concat([[c.t, LEGACY_TYPES[c.t]]]) : COND_TYPES;
    row.append(select(typeOpts, c.t, (v) => {
      const idx = parentItems.indexOf(c);
      parentItems[idx] = defaultsForType(v);
      changed(true);
    }, 'mm-w-type'));
    switch (c.t) {
      case 'ready':
        row.append(el('span', { class: 'mm-note', text: 'używaj za każdym razem, gdy minie odnowienie i starczy energii/many' }));
        break;
      case 'extra':
        row.append(select([['1', 'tak'], ['0', 'nie']], c.is === false ? '0' : '1', (v) => { c.is = v === '1'; changed(); }, 'mm-w-cmp'),
          el('span', { class: 'mm-note', text: '(szybkość lub klątwa na przeciwniku dały mi drugą turę)' }));
        break;
      case 'cd': {
        const own = skillOptions(ui.cfg).filter((o) => o[0] !== ATTACK && o[0] !== STEP);
        if (c.skill == null && own.length) { c.skill = Number(own[0][0]); scheduleSave(); }
        row.append(select(own, c.skill, (v) => { c.skill = Number(v); changed(); }, 'mm-w-act'),
          select([['0', 'odnawia się'], ['1', 'jest gotowa']], c.ready === false ? '0' : '1', (v) => { c.ready = v === '1'; changed(); }, 'mm-w-res'));
        break;
      }
      case 'res': {
        const resOpts = LEGACY_RES[c.res] ? RESOURCES.concat([[c.res, LEGACY_RES[c.res]]]) : RESOURCES;
        row.append(select(WHO_RES, c.who, (v) => { c.who = v; if (v === 'ally_prof' && !c.prof) c.prof = 't'; changed(true); }));
        if (c.who === 'ally_prof') row.append(select(PROFS, c.prof, set('prof'), 'mm-w-res'));
        row.append(select(resOpts, c.res, set('res'), 'mm-w-res'),
          select(CMPS, c.cmp, set('cmp'), 'mm-w-cmp'), numInput(c.val, set('val')));
        break;
      }
      case 'status':
        row.append(select(WHO_ST, c.who, (v) => { c.who = v; if (v === 'ally_prof' && !c.prof) c.prof = 't'; changed(true); }));
        if (c.who === 'ally_prof') row.append(select(PROFS, c.prof, set('prof'), 'mm-w-res'));
        row.append(select([['1', 'ma'], ['0', 'nie ma']], c.is === false ? '0' : '1', (v) => { c.is = v === '1'; changed(); }, 'mm-w-cmp'),
          select(STATUS_OPTS, c.st, (v) => { c.st = Number(v); changed(); }, 'mm-w-res'));
        break;
      case 'cnt':
        row.append(select(STATUS_OPTS, c.st, (v) => { c.st = Number(v); changed(); }, 'mm-w-res'),
          el('span', { class: 'mm-note', text: 'ma (ze mną)' }),
          select(CMPS, c.cmp, set('cmp'), 'mm-w-cmp'), numInput(c.val, set('val')), el('span', { class: 'mm-note', text: 'osób' }));
        break;
      case 'team': {
        const dl = 'mm-names-' + Math.random().toString(36).slice(2, 8);
        const names = el('datalist', { id: dl });
        for (const [id, n] of skillOptions(ui.cfg)) if (id !== ATTACK && id !== STEP) names.append(el('option', { value: n }));
        row.append(el('input', { class: 'mm-text', type: 'text', value: c.name || '', placeholder: 'nazwa, np. Podwójny dech', list: dl, oninput: (e) => { c.name = e.target.value; changed(); } }), names,
          el('span', { class: 'mm-note', text: 'w ostatnich' }), numInput(c.turns, (v) => { c.turns = Math.max(1, parseInt(v, 10) || 1); changed(); }),
          el('span', { class: 'mm-note', text: 'turach' }),
          select(CMPS, c.cmp, set('cmp'), 'mm-w-cmp'), numInput(c.val, set('val')), el('span', { class: 'mm-note', text: 'razy' }));
        break;
      }
      case 'alive':
        row.append(select([['en', 'Przeciwnicy'], ['al', 'Moja drużyna (ze mną)']], c.side, set('side'), 'mm-w-res'),
          select(CMPS, c.cmp, set('cmp'), 'mm-w-cmp'), numInput(c.val, set('val')));
        break;
      case 'dist':
      case 'turn':
      case 'streak':
        row.append(select(CMPS, c.cmp, set('cmp'), 'mm-w-cmp'), numInput(c.val, set('val')));
        break;
      case 'parity':
        row.append(select([['1', 'parzysta'], ['0', 'nieparzysta']], c.even ? '1' : '0', (v) => { c.even = v === '1'; changed(); }));
        break;
      case 'prev':
        row.append(select(WHO, c.who, (v) => { c.who = v; c.act = 'attack'; changed(true); }),
          select([['1', 'była'], ['0', 'nie była']], c.is === false ? '0' : '1', (v) => { c.is = v === '1'; changed(); }, 'mm-w-cmp'),
          select(actOptions(c.who, ui.cfg), c.act, (v) => { c.act = v; changed(true); }, 'mm-w-res'));
        if (c.act === 'name') row.append(el('input', { class: 'mm-text', type: 'text', value: c.name || '', placeholder: 'nazwa umiejętności', oninput: (e) => { c.name = e.target.value; changed(); } }));
        break;
      case 'uses':
        row.append(select(WHO, c.who, (v) => { c.who = v; c.act = 'attack'; changed(true); }),
          select(actOptions(c.who, ui.cfg), c.act, (v) => { c.act = v; changed(true); }, 'mm-w-res'));
        if (c.act === 'name') row.append(el('input', { class: 'mm-text', type: 'text', value: c.name || '', placeholder: 'nazwa umiejętności', oninput: (e) => { c.name = e.target.value; changed(); } }));
        row.append(el('span', { class: 'mm-note', text: 'razy' }), select(CMPS, c.cmp, set('cmp'), 'mm-w-cmp'), numInput(c.val, set('val')));
        break;
    }
    row.append(el('button', { class: 'mm-x mm-x-small', title: 'Usuń warunek', text: '✕', onclick: () => {
      parentItems.splice(parentItems.indexOf(c), 1); changed(true);
    } }));
    return row;
  }

  function joiner(op) {
    return el('div', { class: 'mm-joiner', text: op === 'OR' ? 'LUB' : 'ORAZ' });
  }

  function itemsBox(container) {
    const box = el('div', { class: 'mm-conds' });
    container.items.forEach((it, i) => {
      if (i > 0) box.append(joiner(container.op));
      if (it.g) box.append(groupBox(it, container.items));
      else box.append(condRow(it, container.items));
    });
    if (!container.items.length) box.append(el('div', { class: 'mm-empty', text: 'Brak warunków – używaj zawsze, gdy gotowa (po odnowieniu, gdy starcza energii/many).' }));
    return box;
  }

  function groupBox(g, parentItems) {
    return el('div', { class: 'mm-group' }, [
      el('div', { class: 'mm-group-head' }, [
        el('span', { class: 'mm-title', text: 'Grupa warunków' }),
        el('span', { class: 'mm-spacer' }),
        select(OPS, g.op, (v) => { g.op = v; changed(true); }, 'mm-w-op'),
        el('button', { class: 'mm-x', title: 'Usuń grupę', text: '✕', onclick: () => { parentItems.splice(parentItems.indexOf(g), 1); changed(true); } })
      ]),
      itemsBox(g),
      el('div', { class: 'mm-foot' }, [
        el('button', { class: 'mm-btn', text: 'Dodaj warunek', onclick: () => { g.items.push(newCond()); changed(true); } })
      ])
    ]);
  }

  function blockBox(bl, i, blocks) {
    const opts = skillOptions(ui.cfg);
    return el('div', { class: 'mm-block' + (bl.off ? ' mm-off' : '') }, [
      el('div', { class: 'mm-block-head' }, [
        el('span', { class: 'mm-title', text: 'Blok ' + (i + 1) }),
        select(opts, bl.act, (v) => { bl.act = Number(v); changed(); }, 'mm-w-act'),
        el('span', { class: 'mm-spacer' }),
        select(OPS, bl.op, (v) => { bl.op = v; changed(true); }, 'mm-w-op'),
        i > 0 ? el('button', { class: 'mm-arrow', title: 'W górę', text: '↑', onclick: () => { blocks.splice(i - 1, 0, blocks.splice(i, 1)[0]); changed(true); } }) : null,
        i < blocks.length - 1 ? el('button', { class: 'mm-arrow', title: 'W dół', text: '↓', onclick: () => { blocks.splice(i + 1, 0, blocks.splice(i, 1)[0]); changed(true); } }) : null,
        el('button', { class: 'mm-x', title: 'Usuń blok', text: '✕', onclick: () => {
          if (confirm('Usunąć blok ' + (i + 1) + '?')) { blocks.splice(i, 1); changed(true); }
        } })
      ]),
      itemsBox(bl),
      el('div', { class: 'mm-foot' }, [
        el('button', { class: 'mm-btn', text: 'Dodaj warunek', onclick: () => { bl.items.push(newCond()); changed(true); } }),
        el('button', { class: 'mm-btn', text: 'Dodaj grupę warunków', onclick: () => { bl.items.push(newGroup()); changed(true); } })
      ])
    ]);
  }

  function renderList() {
    if (!ui) return;
    const list = ui.panel.querySelector('.mm-list');
    const scroll = list.scrollTop;
    list.innerHTML = '';
    ui.cfg.blocks.forEach((bl, i) => list.append(blockBox(bl, i, ui.cfg.blocks)));
    list.append(el('div', { class: 'mm-add' }, [
      el('button', { class: 'mm-btn mm-btn-big', text: '+ Dodaj blok', onclick: () => {
        ui.cfg.blocks.push(newBlock());
        if (ui.cfg.blocks.length === 1 && ui.cfg.mode !== 'smart') { ui.cfg.mode = 'smart'; renderBottom(); }
        changed(true);
        list.scrollTop = list.scrollHeight;
      } })
    ]));
    list.scrollTop = scroll;
  }

  function renderSettings() {
    const s = getSettings();
    const box = ui.panel.querySelector('.mm-settings');
    box.innerHTML = '';
    const chk = (key, label) => {
      const i = el('input', { type: 'checkbox' });
      i.checked = !!s[key];
      i.addEventListener('change', () => { const ns = getSettings(); ns[key] = i.checked; setSettings(ns); });
      return el('label', { class: 'mm-chk' }, [i, ' ' + label]);
    };
    const delay = numInput(s.delay, (v) => { const ns = getSettings(); ns.delay = Math.max(0, Math.min(5000, parseInt(v, 10) || 0)); setSettings(ns); });
    const body = el('div', { class: 'mm-settings-body' }, [
      chk('groups', 'Przejmuj walki grupowe'),
      el('label', { class: 'mm-chk' }, ['Opóźnienie ruchu (ms) ', delay]),
      chk('battleLog', 'Zapisuj dziennik walk'),
      el('button', { class: 'mm-btn', text: 'Eksport dziennika', title: 'Plik JSON z przebiegiem walk (do analizy)', onclick: exportLog }),
      el('button', { class: 'mm-btn', text: 'Kopiuj bloki', onclick: copyBlocks }),
      el('button', { class: 'mm-btn', text: 'Wklej bloki', onclick: pasteBlocks })
    ]);
    body.style.display = ui.settingsOpen ? 'flex' : 'none';
    box.append(
      el('div', { class: 'mm-settings-head' }, [
        el('button', { class: 'mm-btn', text: (ui.settingsOpen ? '▾' : '▸') + ' Ustawienia dodatku', onclick: () => { ui.settingsOpen = !ui.settingsOpen; renderSettings(); } }),
        el('span', { class: 'mm-hint', text: 'Bloki dla: zestaw ' + ui.bid + ' · wygrywa pierwszy pasujący od góry' }),
        el('span', { class: 'mm-spacer' }),
        el('span', { class: 'mm-saved' })
      ]),
      body
    );
  }

  function exportLog() {
    const data = { addon: NS, version: VERSION, exported: new Date().toISOString(), battles: store.get('battleLog', []) };
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: 'madre-mistrzostwo-dziennik.json' });
    document.body.append(a); a.click(); a.remove();
  }

  function copyBlocks() {
    const txt = JSON.stringify({ addon: NS, blocks: ui.cfg.blocks, names: ui.cfg.names });
    try { navigator.clipboard.writeText(txt); notify('Skopiowano bloki do schowka.'); }
    catch (e) { prompt('Skopiuj bloki:', txt); }
  }

  function pasteBlocks() {
    const txt = prompt('Wklej bloki (JSON z „Kopiuj bloki”). Obecne bloki tego zestawu zostaną zastąpione.');
    if (!txt) return;
    try {
      const d = JSON.parse(txt);
      if (!Array.isArray(d.blocks)) throw new Error('brak listy bloków');
      ui.cfg.blocks = d.blocks;
      Object.assign(ui.cfg.names, d.names || {});
      changed(true);
    } catch (e) { alert('Niepoprawne dane: ' + e.message); }
  }

  function renderBottom() {
    const bottom = ui.bottom;
    bottom.innerHTML = '';
    bottom.append(
      el('button', { class: 'mm-btn', text: 'Powrót', onclick: () => {
        try { E().skills.MBEditor.saveAndClose(); } catch (e) { warn(e); }
      } }),
      el('span', { class: 'mm-label', text: 'Używaj:' }),
      select([['smart', 'Inteligentne'], ['classic', 'Klasyczne']], ui.cfg.mode, (v) => { ui.cfg.mode = v; scheduleSave(); })
    );
  }

  function setTab(tab) {
    ui.tab = tab;
    ui.tabs.querySelectorAll('.mm-tab').forEach((t) => t.classList.toggle('mm-active', t.dataset.tab === tab));
    ui.panel.style.display = tab === 'smart' ? 'flex' : 'none';
    layout();
  }

  // Kolumny okna gry wystają poza .skills-window (CSS gry: left -9px, right -10px, top -3px),
  // więc panel i zakładki liczymy z prawdziwych prostokątów kolumn, a nie z brzegów .skills-window.
  function layout() {
    if (!ui) return;
    const root = ui.root;
    const rb = root.getBoundingClientRect();
    const lc = root.querySelector(':scope > .left-column');
    const rc = root.querySelector(':scope > .right-column');
    const bp = root.querySelector(':scope > .bottom-part');
    let left = -9, right = -10, top = -3, bottom = 17;
    if (lc && rc) {
      const l = lc.getBoundingClientRect(), r = rc.getBoundingClientRect();
      if (l.width > 0 && r.width > 0) {
        left = Math.round(l.left - rb.left);
        right = Math.round(rb.right - r.right);
        top = Math.round(Math.min(l.top, r.top) - rb.top);
      }
    }
    if (bp) {
      const b = bp.getBoundingClientRect();
      if (b.height > 0) bottom = Math.round(rb.bottom - b.top);
    }
    const th = headerHeight(root, top);
    for (const x of [ui.tabs, ui.panel]) { x.style.left = left + 'px'; x.style.right = right + 'px'; }
    ui.tabs.style.top = top + 'px';
    ui.tabs.style.height = th + 'px';
    ui.panel.style.top = (top + th) + 'px';
    ui.panel.style.bottom = bottom + 'px';
  }

  // Zakładki przykrywają pasek nagłówka kolumn (CSS gry: 40 px; w edytorze pokazuje tylko „Mistrzostwo walk”).
  function headerHeight(root, top) {
    const rb = root.getBoundingClientRect();
    let h = 0;
    root.querySelectorAll(':scope > .right-column > .points-header-wrapper, :scope > .left-column > .list-label-wrapper').forEach((x) => {
      const r = x.getBoundingClientRect();
      if (r.height > 0) h = Math.max(h, r.bottom - rb.top - top);
    });
    return h >= 20 && h <= 60 ? Math.round(h) : 40;
  }

  // Bezpieczne montowanie: każdy błąd dodatku cofa jego elementy, a okno gry zostaje nietknięte.
  let mountFailedFor = null;
  function mountEditor() {
    let ed = null;
    try { ed = E().skills && E().skills.MBEditor; } catch (e) { ed = null; }
    if (ed && mountFailedFor === ed) return;
    try { mountEditorUnsafe(); }
    catch (e) {
      warn(e);
      mountFailedFor = ed;
      removeEditorDom();
      ui = null;
      notify('Mądre mistrzostwo: nie udało się otworzyć zakładki „Inteligentne”. Okno gry działa normalnie. Zgłoś błąd z konsoli (F12).');
    }
  }

  function removeEditorDom() {
    document.querySelectorAll('.mm-tabs, .mm-panel, .mm-bottom').forEach((x) => x.remove());
  }

  function mountEditorUnsafe() {
    let sk;
    try { sk = E().skills; } catch (e) { return; }
    if (!sk || !sk.MBEditor || !sk.wnd || !sk.wnd.$) return;
    const root = sk.wnd.$.find('.skills-window')[0];
    if (!root) return;
    const bid = buildId();
    if (ui && ui.root === root && ui.bid === bid && root.contains(ui.panel)) { renderList(); return; }
    unmountEditor();

    if (getComputedStyle(root).position === 'static') { root.dataset.mmPos = '1'; root.style.position = 'relative'; }

    const tabs = el('div', { class: 'mm-tabs' }, [
      el('div', { class: 'mm-tab', 'data-tab': 'classic', text: 'Klasyczne', onclick: () => setTab('classic') }),
      el('div', { class: 'mm-tab', 'data-tab': 'smart', text: 'Inteligentne', onclick: () => setTab('smart') })
    ]);
    const panel = el('div', { class: 'mm-panel' }, [
      el('div', { class: 'mm-settings' }),
      el('div', { class: 'mm-list' })
    ]);
    const bottom = el('div', { class: 'mm-bottom' });
    root.append(tabs, panel);
    const bp = root.querySelector(':scope > .bottom-part');
    if (bp && getComputedStyle(bp).position === 'static') { bp.dataset.mmPos = '1'; bp.style.position = 'relative'; }
    (bp || root).append(bottom);

    ui = { root, tabs, panel, bottom, bid, cfg: loadCfg(bid), tab: 'smart', saveT: null };
    skillOptions(ui.cfg); // uzupełnia nazwy umiejętności
    renderSettings();
    renderList();
    renderBottom();
    setTab(ui.cfg.mode === 'classic' && !ui.cfg.blocks.length ? 'classic' : 'smart');
  }

  function unmountEditor() {
    if (!ui) { if (document.querySelector('.mm-tabs, .mm-panel, .mm-bottom')) removeEditorDom(); return; }
    clearTimeout(ui.saveT);
    try { saveCfg(ui.cfg, ui.bid); } catch (e) { warn(e); }
    removeEditorDom();
    if (ui.root.dataset.mmPos) { ui.root.style.position = ''; delete ui.root.dataset.mmPos; }
    const bpp = ui.root.querySelector(':scope > .bottom-part');
    if (bpp && bpp.dataset.mmPos) { bpp.style.position = ''; delete bpp.dataset.mmPos; }
    ui = null;
  }

  function checkEditor() {
    let open = false;
    try { open = !!(E().skills && E().skills.MBEditor); } catch (e) { open = false; }
    if (!open) { mountFailedFor = null; unmountEditor(); }
    else if (!ui) mountEditor();
    else { try { layout(); } catch (e) { warn(e); } }
  }

  // ---------------------------------------------------------------- style

  function injectCss() {
    if (document.getElementById('mm-css')) return;
    const css = `
.mm-tabs{position:absolute;top:0;left:0;right:0;height:30px;box-sizing:border-box;display:flex;z-index:30;background:#1b1410;border-bottom:1px solid #6b5233}
.mm-tab{flex:1;display:flex;align-items:center;justify-content:center;cursor:pointer;color:#bfae8e;font:13px Arial,sans-serif;background:linear-gradient(#3a2c20,#22190f);border-right:1px solid #6b5233;user-select:none}
.mm-tab:hover{color:#fff}
.mm-tab.mm-active{color:#fff;background:linear-gradient(#5a4632,#3a2b1d)}
.mm-panel{position:absolute;left:0;right:0;z-index:29;display:flex;flex-direction:column;background:#21160f;font:12px Arial,sans-serif;color:#eee}
.mm-settings{padding:4px 8px;background:#2b1e14;border-bottom:1px solid #5a4329}
.mm-settings-head{display:flex;align-items:center;gap:8px}
.mm-settings-body{flex-wrap:wrap;align-items:center;gap:4px 10px;padding-top:4px}
.mm-hint{color:#a99572;font-size:11px}
.mm-chk{display:inline-flex;align-items:center;gap:3px;color:#e7d9b8;cursor:pointer}
.mm-saved{color:#9fd36a;min-width:60px}
.mm-list{flex:1;overflow-y:auto;padding:6px}
.mm-block{border:1px solid #7a5b38;border-radius:3px;margin-bottom:8px;background:#2a1d13}
.mm-block.mm-off{opacity:.5}
.mm-block-head,.mm-group-head{display:flex;align-items:center;gap:5px;padding:4px 6px;background:linear-gradient(#5b3f26,#3e2a19)}
.mm-group{margin:4px 0;border:1px solid #6d5233;background:#1d140d}
.mm-group-head{background:linear-gradient(#3b2a1b,#2a1d12)}
.mm-title{color:#f3e5c0;font-weight:bold;white-space:nowrap}
.mm-spacer{flex:1}
.mm-conds{background:#e9dcb3;padding:4px 6px;color:#3a2a17}
.mm-group .mm-conds{background:#e3d4a6}
.mm-cond{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:2px 0}
.mm-joiner{font-size:10px;color:#6b4e2b;border-top:1px solid #b9a678;margin:2px 0 0;padding-top:1px;letter-spacing:1px}
.mm-note{color:#5b4628;font-size:11px;font-style:italic}
.mm-empty{color:#7b6646;font-style:italic;padding:2px}
.mm-foot{display:flex;gap:6px;padding:5px 6px;background:#1b130c}
.mm-add{text-align:center;padding:4px}
.mm-sel{background:#244a20;color:#fff;border:1px solid #9cc26f;border-radius:3px;padding:2px 3px;font:12px Arial,sans-serif;max-width:170px}
.mm-sel option{background:#1d3a1a;color:#fff}
.mm-w-type{width:178px}.mm-w-cmp{width:52px}.mm-w-op{width:70px}.mm-w-act{width:170px;max-width:200px}.mm-w-res{width:118px}
.mm-num{width:52px;background:#d8c79a;border:1px solid #8a7347;border-radius:3px;padding:2px 4px;font:12px Arial,sans-serif;color:#2a1d10}
.mm-text{width:130px;background:#d8c79a;border:1px solid #8a7347;border-radius:3px;padding:2px 4px;font:12px Arial,sans-serif;color:#2a1d10}
.mm-settings .mm-num{background:#3a2b1e;color:#eee;border-color:#6b5233}
.mm-btn,.mm-arrow,.mm-x{cursor:pointer;font:12px Arial,sans-serif;border-radius:3px;padding:3px 8px;color:#fff;background:linear-gradient(#3f6b2c,#244a18);border:1px solid #a7cf78}
.mm-btn:hover,.mm-arrow:hover{filter:brightness(1.2)}
.mm-btn-big{padding:4px 14px}
.mm-arrow{padding:1px 6px}
.mm-x{background:linear-gradient(#8a2a20,#5a1510);border-color:#e0806a;padding:1px 6px}
.mm-x-small{padding:0 5px;font-size:10px}
.mm-bottom{position:absolute;left:14px;bottom:4px;display:flex;align-items:center;gap:8px;z-index:31;font:12px Arial,sans-serif}
.mm-label{color:#e7d9b8}
.mm-badge{position:absolute;top:-22px;left:50%;transform:translateX(-50%);z-index:50;padding:2px 10px;border-radius:3px;font:11px Arial,sans-serif;color:#ddd;background:rgba(30,20,12,.9);border:1px solid #6b5233;cursor:pointer;white-space:nowrap;max-width:90%;overflow:hidden;text-overflow:ellipsis}
.mm-badge.mm-on{color:#d9ffb5;border-color:#8fbf5a}
.mm-badge-floating{position:fixed;top:8px;transform:translateX(-50%)}
`;
    document.head.append(el('style', { id: 'mm-css', text: css }));
  }

  // ---------------------------------------------------------------- start

  function boot() {
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      const eng = E();
      const ready = eng && eng.communication && eng.communication.dispatcher && eng.battle && eng.hero && eng.hero.d && eng.hero.d.id && typeof W._g === 'function';
      if (!ready) { if (tries > 240) { clearInterval(iv); warn('nie znaleziono silnika gry – dodatek nieaktywny'); } return; }
      clearInterval(iv);
      if (W.MadreMistrzostwo && W.MadreMistrzostwo.version !== VERSION) { // starsza kopia bez ochrony
        notify('Mądre mistrzostwo: w Tampermonkeyu są włączone dwie kopie dodatku (' + W.MadreMistrzostwo.version + ' i ' + VERSION + '). Wyłącz lub usuń starszą.');
        warn('wykryto starszą kopię ' + W.MadreMistrzostwo.version + ' – ta kopia się nie uruchamia');
        return;
      }
      injectCss();
      installG();
      installDispatcher();
      // straż: ponowna instalacja, gdyby klient podmienił obiekty, oraz kontrola okna edytora
      setInterval(() => {
        try { installG(); installDispatcher(); checkEditor(); } catch (e) { warn(e); }
      }, 1000);
      W.MadreMistrzostwo = { version: VERSION, state: B, loadCfg, saveCfg, decide: () => { const c = buildCtx(); return c && decide(c); } };
      log('wersja ' + VERSION + ' gotowa');
    }, 500);
  }

  // Ochrona przed dwiema kopiami dodatku w Tampermonkeyu (np. stara i nowa wersja naraz).
  if (W.__madreMistrzostwoLoaded) {
    const other = W.__madreMistrzostwoLoaded;
    setTimeout(() => notify('Mądre mistrzostwo: w Tampermonkeyu są włączone dwie kopie dodatku (' + other + ' i ' + VERSION + '). Wyłącz lub usuń starszą.'), 5000);
    warn('druga kopia dodatku (' + VERSION + ') nie uruchomiła się, działa ' + other);
    return;
  }
  W.__madreMistrzostwoLoaded = VERSION;
  boot();
})();
