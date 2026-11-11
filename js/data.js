/* =============================================================================
   COMMON · data.js
   -----------------------------------------------------------------------------
   This file is the ONLY place the front end gets or saves data.

   It works in two MODES, chosen automatically when the page loads:

     • 'api'   the page is served by our Node server (server/server.js), which
               answers GET /api/health. Data lives in MySQL, and logins and
               rules are enforced on the server. This is the hosted version.

     • 'local' anywhere else (opening index.html from disk, or
               python3 -m http.server). Everything is faked in localStorage
               so the site still works as a self-contained demo.

   Either way, app.js and moderator.js call the same functions, exported at
   the bottom as window.CommonData. Reading is synchronous (from memory) and
   anything that changes data returns a Promise (use `await`).

   We use a classic script (not an ES module) because modules are blocked
   when index.html is opened straight from disk (file://).
   ========================================================================== */

(function (global) {
  'use strict';

  /* ===========================================================================
     SHARED: reference data and helpers used by both modes
     ======================================================================== */

  /* ---- Change notifications -------------------------------------------------
     Any data change fires "common:change" so the UI can re-render. In local
     mode the browser's "storage" event also tells OTHER tabs. In api mode we
     re-fetch every 30 seconds and whenever the tab regains focus. */
  const CHANGE_EVENT = 'common:change';
  function notifyChange(key) {
    global.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { key } }));
  }
  function onChange(callback) {
    const local = (e) => callback(e.detail.key);
    const other = (e) => { if (e.key === null || String(e.key).startsWith('common:')) callback(e.key); };
    global.addEventListener(CHANGE_EVENT, local);
    global.addEventListener('storage', other);
    return () => {
      global.removeEventListener(CHANGE_EVENT, local);
      global.removeEventListener('storage', other);
    };
  }

  /* ---- Calendar-month helpers -----------------------------------------------
     The rule is one per CALENDAR month, not one per 30 days. Any date reduces
     to a "month key" like "2026-11", and we compare those. */
  function monthKey(date) {
    const d = new Date(date);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }
  function startOfNextMonth(date) {
    const d = new Date(date);
    return new Date(d.getFullYear(), d.getMonth() + 1, 1);
  }

  const fmtMonth = new Intl.DateTimeFormat('en-GB', { month: 'long' });
  const fmtDayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
  const fmtFull = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtFullTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const format = {
    month: (d) => fmtMonth.format(new Date(d)),                 // "November"
    dayMonth: (d) => fmtDayMonth.format(new Date(d)),           // "1 December"
    date: (d) => fmtFull.format(new Date(d)),                   // "3 Nov 2026"
    dateTime: (d) => fmtFullTime.format(new Date(d)),           // "3 Nov 2026, 10:42"
    monthFromKey: (key) => {                                    // "2026-11" -> "November 2026"
      const [y, m] = key.split('-').map(Number);
      return fmtMonth.format(new Date(y, m - 1, 1)) + ' ' + y;
    }
  };

  /* ---- The house works ------------------------------------------------------
     Shown in the prototype; they live in code because they never change.
     Every "work" object (house or community) has the same shape, so the
     gallery renders them all the same way. `w`/`h` let the masonry layout
     place cards before images load. `frame` picks a hanging style in the CSS. */
  const SEED_WORKS = [
    {
      id: 'seed-growing-sideways', title: 'Growing sideways', handle: 'rae.makes',
      medium: 'Illustration', categories: ['illustration'],
      description: 'A reminder that growth rarely happens in a straight line. A study in colour and joy.',
      alt: 'Flat pink, purple and orange flowers on long green stems that bend sideways across a bright lime background.',
      src: 'assets/art/growing-sideways.svg', w: 800, h: 1000, frame: 'mat'
    },
    {
      id: 'seed-room-to-move', title: 'Room to move', handle: 'leo.prints',
      medium: 'Graphic art', categories: ['illustration'],
      description: 'Finding a rhythm in the spaces we leave open. Shapes borrowed from a city walk.',
      alt: 'A bold blue arch on cream paper, overlapped by an orange triangle, with a grid of small red dots in the corner.',
      src: 'assets/art/room-to-move.svg', w: 800, h: 900, frame: 'tape'
    },
    {
      id: 'seed-soft-noise', title: 'Soft noise', handle: 'jules.wav',
      medium: 'Generative art', categories: ['digital'],
      description: 'Following a single line until it becomes something I can no longer predict.',
      alt: 'Dozens of thin white lines ripple together into one wave over a gradient that fades from deep blue to pink.',
      src: 'assets/art/soft-noise.svg', w: 800, h: 1080, frame: 'dark'
    },
    {
      id: 'seed-held-in-the-light', title: 'Held in the light', handle: 'noor.form',
      medium: '3D / Digital', categories: ['3d', 'digital'],
      description: 'An exploration of reflection, softness and the strange weight of an intangible thing.',
      alt: 'An iridescent sphere swirling with cyan, pink, violet and gold floats above its own soft shadow on a lilac wall.',
      src: 'assets/art/held-in-the-light.svg', w: 800, h: 900, frame: 'mat'
    },
    {
      id: 'seed-late-golden', title: 'Late, golden', handle: 'ola.paints',
      medium: 'Gouache painting', categories: ['painting'],
      description: 'The last ten minutes of a summer afternoon, just before it decides to become evening.',
      alt: 'A large orange sun sets behind a peach-coloured arch with a smaller doorway inside it, above a terracotta floor.',
      src: 'assets/art/late-golden.svg', w: 800, h: 1000, frame: 'mat'
    },
    {
      id: 'seed-somewhere-quieter', title: 'Somewhere quieter', handle: 'mika.nocturne',
      medium: 'Acrylic on board', categories: ['painting'],
      description: 'For anyone who does their best thinking after midnight. One lit window, one moon, no rush.',
      alt: 'A navy night sky full of stars and a crescent moon over dark hills, a small house with one lit window, and the moon reflected in still water.',
      src: 'assets/art/somewhere-quieter.svg', w: 800, h: 1000, frame: 'dark'
    }
  ];

  const CATEGORIES = [
    { key: 'all', label: 'Everything' },
    { key: 'illustration', label: 'Illustration' },
    { key: 'digital', label: 'Digital' },
    { key: 'painting', label: 'Painting' },
    { key: '3d', label: '3D / Mixed media' }
  ];

  /* Options for the "Medium" select. Each maps to filter categories.
     The server has the same list of labels (server/server.js). */
  const MEDIUMS = [
    { label: 'Illustration', categories: ['illustration'] },
    { label: 'Graphic art', categories: ['illustration'] },
    { label: 'Digital painting', categories: ['digital', 'painting'] },
    { label: 'Digital art', categories: ['digital'] },
    { label: 'Generative art', categories: ['digital'] },
    { label: 'Painting', categories: ['painting'] },
    { label: 'Photography', categories: ['digital'] },
    { label: '3D', categories: ['3d'] },
    { label: 'Mixed media / collage', categories: ['3d'] }
  ];
  const categoriesFor = (medium) => (MEDIUMS.find((m) => m.label === medium) || MEDIUMS[0]).categories;

  const HANDLE_RE = /^[a-z0-9](?:[a-z0-9._]{0,22}[a-z0-9])?$/;

  /** An Error carrying the form field it belongs to, so the UI can show it in the right place. */
  function fieldError(field, message) {
    const e = new Error(message);
    e.field = field;
    return e;
  }

  /**
   * The monthly rule, worked out from a list of the user's submissions.
   * DECISION: a REJECTED work gives the slot back. Only 'pending' and
   * 'approved' works "use" the month. (The server enforces the same rule.)
   */
  function slotFrom(submissions, currentKey, nextOpens) {
    const thisMonth = submissions.filter((s) => s.monthKey === currentKey);
    const active = thisMonth.find((s) => s.status === 'pending' || s.status === 'approved') || null;
    const rejected = thisMonth.find((s) => s.status === 'rejected') || null;
    const [y, m] = currentKey.split('-').map(Number);
    return {
      available: !active,
      active,                         // the work using this month's slot, if any
      rejected,                       // latest rejected work this month, if any
      unseenRejection: !!(rejected && !rejected.rejectionSeen && !active),
      monthKey: currentKey,
      monthName: fmtMonth.format(new Date(y, m - 1, 1)),
      year: y,
      nextOpens
    };
  }

  /** Turn a submission into the "work" shape the gallery renders. */
  function submissionToWork(s, currentKey) {
    return {
      id: s.id, title: s.title, handle: s.handle, medium: s.medium,
      categories: s.categories, description: s.description, alt: s.alt,
      src: s.image.src, w: s.image.width || 800, h: s.image.height || 1000,
      frame: 'mat', year: new Date(s.submittedAt).getFullYear(),
      monthKey: s.monthKey, isNew: s.monthKey === currentKey,
      source: 'community', userId: s.userId
    };
  }

  function withHouseWorks(community, currentKey, year) {
    const seeds = SEED_WORKS.map((w) => ({ ...w, year, monthKey: currentKey, isNew: false, source: 'house' }));
    return community.concat(seeds);
  }

  /* ===========================================================================
     LOCAL MODE: the offline demo, everything in localStorage
     ======================================================================== */
  const KEYS = {
    users: 'common:users',
    session: 'common:session',
    submissions: 'common:submissions',
    modSession: 'common:moderatorSession',
    clockOffset: 'common:clockOffset',
    seeded: 'common:seeded'
  };
  const DEMO_USER = { email: 'demo@common.art', password: 'gallery123', handle: 'alex.draws' };
  const DEMO_MODERATOR = { username: 'moderator', password: 'review-demo' };

  function read(key, fallback) {
    try {
      const raw = global.localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (err) { return fallback; }
  }
  function write(key, value) {
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      const e = new Error('Storage is full. Try a smaller image, or reset the demo data.');
      e.code = 'STORAGE_FULL';
      throw e;
    }
    notifyChange(key);
  }
  function remove(key) {
    try { global.localStorage.removeItem(key); } catch (err) { /* ignore */ }
    notifyChange(key);
  }

  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* NOT secure: only avoids storing plain-text passwords in the demo. The real
     server uses bcrypt. */
  function weakHash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16);
  }

  const Local = {
    mode: 'local',

    /* The demo clock: an offset (ms) the demo panel can change, so you can test
       "next month" without waiting a month. */
    now() { return new Date(Date.now() + (read(KEYS.clockOffset, 0) || 0)); },
    jumpToNextMonth() {
      const n = Local.now();
      const target = new Date(n.getFullYear(), n.getMonth() + 1, 1, 9, 0, 0);
      write(KEYS.clockOffset, target.getTime() - Date.now());
      return target;
    },
    resetClock() { remove(KEYS.clockOffset); },
    isClockShifted() { return (read(KEYS.clockOffset, 0) || 0) !== 0; },

    seed() {
      if (read(KEYS.seeded, false)) return;
      const created = Local.now().toISOString();
      const users = [
        { id: 'u-demo', email: DEMO_USER.email, passwordHash: weakHash(DEMO_USER.password), handle: DEMO_USER.handle, createdAt: created },
        { id: 'u-pia', email: 'pia@example.com', passwordHash: weakHash('not-a-real-account'), handle: 'pia.collage', createdAt: created }
      ];
      const submissions = [{
        id: 'sub-seed-paper-garden', userId: 'u-pia', handle: 'pia.collage', title: 'Paper garden',
        description: 'Cut from old magazines on a rainy Sunday. Nothing is glued straight, on purpose.',
        alt: 'A collage of cut paper: a yellow square, a large red circle, a small blue blob and two green leaf shapes, each casting a soft shadow on cream paper.',
        medium: 'Mixed media / collage', categories: ['3d'],
        image: { src: 'assets/art/paper-garden.svg', width: 800, height: 1000, name: 'paper-garden.svg', size: 1228 },
        status: 'pending',
        submittedAt: new Date(Local.now().getTime() - 1000 * 60 * 60 * 26).toISOString(),
        monthKey: monthKey(Local.now()), reviewedAt: null, rejectionReason: null,
        announced: true, rejectionSeen: true
      }];
      try {
        global.localStorage.setItem(KEYS.users, JSON.stringify(users));
        global.localStorage.setItem(KEYS.submissions, JSON.stringify(submissions));
        global.localStorage.setItem(KEYS.seeded, 'true');
      } catch (err) { /* storage disabled: the site still works read-only */ }
    },

    async resetAll() {
      Object.values(KEYS).forEach((k) => { try { global.localStorage.removeItem(k); } catch (e) { /* ignore */ } });
      Local.seed();
      notifyChange(null);
    },

    /* --- users --- */
    users() { return read(KEYS.users, []); },
    getCurrentUser() {
      const session = read(KEYS.session, null);
      const u = session && Local.users().find((x) => x.id === session.userId);
      return u ? { id: u.id, email: u.email, handle: u.handle } : null;
    },
    async signIn(email, password) {
      const user = Local.users().find((u) => u.email === String(email).trim().toLowerCase());
      if (!user || user.passwordHash !== weakHash(String(password))) {
        throw fieldError('password', "That email and password don't match. Check them, or create an account.");
      }
      write(KEYS.session, { userId: user.id });
      return Local.getCurrentUser();
    },
    async createAccount({ email, password, handle }) {
      const users = Local.users();
      const cleanEmail = String(email).trim().toLowerCase();
      const cleanHandle = String(handle).trim().replace(/^@/, '').toLowerCase();
      if (users.some((u) => u.email === cleanEmail)) throw fieldError('email', 'There is already an account with that email. Try signing in instead.');
      if (!HANDLE_RE.test(cleanHandle)) throw fieldError('handle', 'Use 2–24 lowercase letters, numbers, dots or underscores.');
      if (SEED_WORKS.some((w) => w.handle === cleanHandle) || users.some((u) => u.handle === cleanHandle)) {
        throw fieldError('handle', 'That name is already on the wall. Try another.');
      }
      const user = { id: uid('u'), email: cleanEmail, passwordHash: weakHash(String(password)), handle: cleanHandle, createdAt: Local.now().toISOString() };
      users.push(user);
      write(KEYS.users, users);
      write(KEYS.session, { userId: user.id });
      return Local.getCurrentUser();
    },
    async signOut() { remove(KEYS.session); },

    /* --- submissions --- */
    getSubmissions(filter) {
      const all = read(KEYS.submissions, []);
      const list = filter && filter.status ? all.filter((s) => s.status === filter.status) : all;
      return list.slice().sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    },
    getSubmission(id) { return read(KEYS.submissions, []).find((s) => s.id === id) || null; },
    getUserSubmissions(userId) { return Local.getSubmissions().filter((s) => s.userId === userId); },
    save(updated) {
      const all = read(KEYS.submissions, []);
      const i = all.findIndex((s) => s.id === updated.id);
      if (i === -1) all.push(updated); else all[i] = updated;
      write(KEYS.submissions, all);
      return updated;
    },
    getSlotStatus(userId) {
      const today = Local.now();
      return slotFrom(Local.getUserSubmissions(userId), monthKey(today), startOfNextMonth(today));
    },
    async createSubmission({ userId, title, description, alt, medium, image }) {
      const user = Local.users().find((u) => u.id === userId);
      if (!user) throw new Error('Please sign in again.');
      if (!Local.getSlotStatus(userId).available) throw new Error('You have already used this month’s slot.');
      const submittedAt = Local.now();
      return Local.save({
        id: uid('sub'), userId, handle: user.handle,
        title: String(title).trim(), description: String(description || '').trim(), alt: String(alt).trim(),
        medium, categories: categoriesFor(medium), image,
        status: 'pending', submittedAt: submittedAt.toISOString(), monthKey: monthKey(submittedAt),
        reviewedAt: null, rejectionReason: null, announced: false, rejectionSeen: false
      });
    },
    async approveSubmission(id) {
      const s = Local.getSubmission(id);
      if (!s) throw new Error('Submission not found.');
      Object.assign(s, { status: 'approved', reviewedAt: Local.now().toISOString(), rejectionReason: null });
      return Local.save(s);
    },
    async rejectSubmission(id, reason) {
      const s = Local.getSubmission(id);
      if (!s) throw new Error('Submission not found.');
      if (!String(reason || '').trim()) throw new Error('Please give the artist a reason.');
      Object.assign(s, { status: 'rejected', reviewedAt: Local.now().toISOString(), rejectionReason: String(reason).trim(), rejectionSeen: false });
      return Local.save(s);
    },
    async markAnnounced(id) {
      const s = Local.getSubmission(id);
      if (s && !s.announced) { s.announced = true; Local.save(s); }
    },
    async markRejectionSeen(id) {
      const s = Local.getSubmission(id);
      if (s && !s.rejectionSeen) { s.rejectionSeen = true; Local.save(s); }
    },

    getPublicWorks() {
      const key = monthKey(Local.now());
      const community = Local.getSubmissions({ status: 'approved' })
        .sort((a, b) => (b.reviewedAt || '').localeCompare(a.reviewedAt || ''))
        .map((s) => submissionToWork(s, key));
      return withHouseWorks(community, key, Local.now().getFullYear());
    },

    /* --- moderator (demo only: anyone can read these credentials in the source) --- */
    async modSignIn(username, password) {
      const ok = String(username).trim().toLowerCase() === DEMO_MODERATOR.username && String(password) === DEMO_MODERATOR.password;
      if (ok) write(KEYS.modSession, { at: Local.now().toISOString() });
      return ok;
    },
    isModerator() { return !!read(KEYS.modSession, null); },
    async modSignOut() { remove(KEYS.modSession); }
  };

  /* ===========================================================================
     API MODE: talks to server/server.js, which talks to MySQL
     We keep a copy of the latest data in memory (`cache`) so reading stays
     instant and synchronous. Changes go to the server, then we reload.
     ======================================================================== */
  const cache = {
    me: null, isModerator: false, monthKey: monthKey(new Date()), nextOpens: startOfNextMonth(new Date()),
    works: [], mine: [], all: [], signature: ''
  };

  /** fetch() wrapper: sends/receives JSON and turns error responses into thrown Errors. */
  async function api(path, method = 'GET', body) {
    let res;
    try {
      res = await fetch('/api' + path, {
        method,
        credentials: 'same-origin', // send our login cookie
        headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body || {})
      });
    } catch (err) {
      throw new Error('We couldn’t reach the server. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const map = { image: 'image', title: 'title', alt: 'alt', owns: 'owns', email: 'email', password: 'password', handle: 'handle' };
      const e = fieldError(map[data.field] || data.field, data.error || 'Something went wrong. Please try again.');
      e.status = res.status;
      throw e;
    }
    return data;
  }

  /** Server rows -> the same submission shape that local mode uses. */
  function fromServer(r) {
    return {
      id: 'sub-' + r.id,
      serverId: r.id,
      userId: 'a-' + r.artistId,
      handle: r.handle,
      title: r.title,
      description: r.description || '',
      alt: r.alt,
      medium: r.medium,
      categories: categoriesFor(r.medium),
      image: { src: r.imageUrl, width: r.width || 800, height: r.height || 1000, name: r.imageUrl.split('/').pop(), size: 0 },
      status: r.status,
      submittedAt: r.submittedAt,
      monthKey: r.monthKey,
      reviewedAt: r.reviewedAt,
      rejectionReason: r.reason || null,
      // The server keeps one "artist has seen the outcome" flag.
      announced: r.status === 'approved' ? !!r.notified : true,
      rejectionSeen: r.status === 'rejected' ? !!r.notified : true
    };
  }

  /** Re-download everything this visitor is allowed to see. */
  async function reload() {
    const session = await api('/session');
    const [works, mine, all] = await Promise.all([
      api('/works'),
      session.user ? api('/me/submissions') : { submissions: [] },
      session.isModerator ? api('/admin/submissions') : { submissions: [] }
    ]);
    cache.me = session.user ? { id: 'a-' + session.user.id, email: session.user.email, handle: session.user.handle } : null;
    cache.isModerator = session.isModerator;
    cache.monthKey = session.monthKey;
    cache.nextOpens = new Date(session.nextOpens);
    cache.works = works.works.map(fromServer);
    cache.mine = mine.submissions.map(fromServer);
    cache.all = all.submissions.map(fromServer);
    // Only tell the UI to re-render if something actually changed.
    const signature = JSON.stringify([cache.me, cache.isModerator, cache.monthKey, cache.works, cache.mine, cache.all]);
    if (signature !== cache.signature) {
      cache.signature = signature;
      notifyChange('api');
    }
  }

  const findCached = (id) => cache.mine.find((s) => s.id === id) || cache.all.find((s) => s.id === id) || null;
  const notInApiMode = async () => { throw new Error('That demo control only works in the offline demo.'); };

  const Remote = {
    mode: 'api',
    now() { return new Date(); },
    jumpToNextMonth: notInApiMode,
    resetClock: notInApiMode,
    resetAll: notInApiMode,
    isClockShifted() { return false; },

    getCurrentUser() { return cache.me; },
    async signIn(email, password) { await api('/login', 'POST', { email, password }); await reload(); return cache.me; },
    async createAccount({ email, password, handle }) { await api('/signup', 'POST', { email, password, handle }); await reload(); return cache.me; },
    async signOut() { await api('/logout', 'POST'); await reload(); },

    getSubmissions(filter) {
      const list = filter && filter.status ? cache.all.filter((s) => s.status === filter.status) : cache.all;
      return list.slice().sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    },
    getSubmission: findCached,
    getUserSubmissions() { return cache.mine; },
    getSlotStatus() { return slotFrom(cache.mine, cache.monthKey, cache.nextOpens); },

    async createSubmission({ title, description, alt, medium, image, owns }) {
      const { submission } = await api('/submissions', 'POST', {
        title, description, alt, medium, owns,
        image: image.src, width: image.width, height: image.height
      });
      await reload();
      return fromServer(submission);
    },
    async approveSubmission(id) {
      const s = findCached(id);
      await api(`/admin/submissions/${s.serverId}/approve`, 'POST');
      await reload();
      return findCached(id) || s;
    },
    async rejectSubmission(id, reason) {
      const s = findCached(id);
      await api(`/admin/submissions/${s.serverId}/reject`, 'POST', { reason });
      await reload();
      return findCached(id) || s;
    },
    async markAnnounced(id) {
      const s = findCached(id);
      if (!s || s.announced) return;
      s.announced = true; // update memory first so the celebration can't replay
      await api(`/me/submissions/${s.serverId}/seen`, 'POST').catch(() => {});
    },
    async markRejectionSeen(id) {
      const s = findCached(id);
      if (!s || s.rejectionSeen) return;
      s.rejectionSeen = true;
      notifyChange('api');
      await api(`/me/submissions/${s.serverId}/seen`, 'POST').catch(() => {});
    },

    getPublicWorks() {
      const community = cache.works.map((s) => submissionToWork(s, cache.monthKey));
      return withHouseWorks(community, cache.monthKey, Number(cache.monthKey.slice(0, 4)));
    },

    async modSignIn(username, password) {
      try { await api('/admin/login', 'POST', { username, password }); } catch (err) {
        if (err.status === 401) return false;
        throw err;
      }
      await reload();
      return true;
    },
    isModerator() { return cache.isModerator; },
    async modSignOut() { await api('/admin/logout', 'POST'); await reload(); }
  };

  /* ===========================================================================
     Choosing a mode
     ======================================================================== */
  let impl = Local;

  /** Call once on page load: `await CommonData.ready()`. */
  async function ready() {
    if (/^https?:$/.test(location.protocol)) {
      try {
        // Is our server here? Ask for this same page with a HEAD request
        // (headers only, no body) and look for the X-Common-Api header that
        // only server/server.js adds. Unlike calling /api/health, this never
        // logs a 404 in the console when another server (or none) is used.
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch(location.pathname, { method: 'HEAD', cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (res.headers.get('X-Common-Api') === '1') {
          impl = Remote;
          await reload();
          // Stay up to date: check every 30s while the tab is visible, and on return.
          setInterval(() => { if (!document.hidden) reload().catch(() => {}); }, 30000);
          global.addEventListener('focus', () => reload().catch(() => {}));
          document.addEventListener('visibilitychange', () => { if (!document.hidden) reload().catch(() => {}); });
          return 'api';
        }
      } catch (err) { /* no server: fall through to the offline demo */ }
    }
    impl = Local;
    Local.seed();
    return 'local';
  }

  /* ---------------------------------------------------------------------------
     Public API, the "contract" both modes implement. Each function forwards
     to whichever mode is active.
     ------------------------------------------------------------------------- */
  const forward = (name) => (...args) => impl[name](...args);

  global.CommonData = Object.freeze({
    ready,
    get MODE() { return impl.mode; },
    // clock & formatting
    now: forward('now'), monthKey, startOfNextMonth, format,
    jumpToNextMonth: forward('jumpToNextMonth'), resetClock: forward('resetClock'), isClockShifted: forward('isClockShifted'),
    // reference data
    CATEGORIES, MEDIUMS, DEMO_USER, DEMO_MODERATOR,
    // users (sign in / out return Promises)
    getCurrentUser: forward('getCurrentUser'), signIn: forward('signIn'),
    createAccount: forward('createAccount'), signOut: forward('signOut'),
    // submissions (create / approve / reject return Promises)
    getSubmissions: forward('getSubmissions'), getSubmission: forward('getSubmission'),
    getUserSubmissions: forward('getUserSubmissions'), getSlotStatus: forward('getSlotStatus'),
    createSubmission: forward('createSubmission'), approveSubmission: forward('approveSubmission'),
    rejectSubmission: forward('rejectSubmission'), markAnnounced: forward('markAnnounced'),
    markRejectionSeen: forward('markRejectionSeen'),
    // exhibition
    getPublicWorks: forward('getPublicWorks'),
    // moderation
    modSignIn: forward('modSignIn'), isModerator: forward('isModerator'), modSignOut: forward('modSignOut'),
    // housekeeping
    resetAll: forward('resetAll'), onChange
  });
})(window);
