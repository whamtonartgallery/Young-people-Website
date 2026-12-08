/* =============================================================================
   COMMON · app.js
   -----------------------------------------------------------------------------
   Everything interactive on the public page:
     A. small helpers            F. sign in / create account
     B. dialogs (open/close/trap) G. submission: form → preview → done
     C. gallery & filters        H. "My submission" panel
     D. artwork detail view      I. approval interstitial + toasts
     E. header & account menu    J. demo controls, cursor, nav, boot

   It never touches localStorage directly. All data goes through
   window.CommonData (see data.js), so a real API can replace it later.
   ========================================================================== */

(function () {
  'use strict';

  const D = window.CommonData;

  /* ===========================================================================
     A. Small helpers
     ======================================================================== */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // Read the user's OS "reduce motion" setting live (it can change while the page is open).
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduceMotion = () => motionQuery.matches;

  /**
   * Escape text before putting it inside an HTML string.
   * WHY: titles and descriptions are typed by users. Without this, someone
   * could submit a "title" like <img onerror=…> and run code in other
   * people's browsers (an XSS attack).
   */
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  /** A stable pseudo-random number (0..1) from a string, so each card always gets the same tilt. */
  function seeded(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return (Math.abs(h) % 1000) / 1000;
  }

  /* All the state the page keeps in memory. Anything that must survive a
     reload lives in CommonData instead. */
  const state = {
    filter: 'all',          // active category pill
    artist: null,           // optional artist filter (handle)
    works: [],              // every public work
    visible: [],            // works after filtering, in display order
    gridSignature: '',      // lets us skip re-rendering when nothing changed
    cols: 0,
    detailIndex: -1,
    afterSignIn: null,      // 'submit' when sign-in was triggered by "Share your work"
    authMode: 'signin',     // or 'create'
    draftImage: null,       // { src, width, height, name, size } once a file is chosen
    announcing: false,      // true while the approval interstitial plays
    notifiedRejections: new Set()
  };

  /* Element references, looked up once. */
  const el = {
    shareBtn: $('#share-btn'),
    optionsToggle: $('#options-toggle'),
    optionsMenu: $('#options-menu'),
    account: $('#account'),
    grid: $('#grid'),
    gridStatus: $('#grid-status'),
    pills: $('#filter-pills'),
    artistFilter: $('#artist-filter'),
    communityList: $('#community-list'),
    detail: $('#detail'),
    signin: $('#signin'),
    submit: $('#submit'),
    mysub: $('#mysub'),
    inter: $('#interstitial'),
    toast: $('#toast'),
    demo: $('#demo')
  };

  /* ===========================================================================
     B. Dialogs
     We use native <dialog> + showModal(). The browser then:
       • puts the dialog in the "top layer" above everything,
       • makes the rest of the page inert (no clicks, no focus),
       • fires a "cancel" event on Esc.
     On top of that we add: an exit animation, Tab wrapping inside the dialog
     (so focus never escapes to the browser bar), and focus restoration.
     ======================================================================== */
  const openStack = []; // dialogs currently open, last = topmost

  function openDialog(dlg, opener) {
    if (dlg.open) return;
    dlg._opener = opener || document.activeElement;
    dlg._restoreFocus = true;
    dlg.classList.remove('is-closing');
    dlg.showModal();
    openStack.push(dlg);
    document.body.classList.add('has-modal');
    moveToastHost();
  }

  /**
   * Close with a short exit animation. Returns a promise so callers can wait
   * (e.g. close sign-in, THEN open the form).
   * restoreFocus: false when another dialog is about to open straight away.
   */
  function closeDialog(dlg, { restoreFocus = true } = {}) {
    return new Promise((resolve) => {
      if (!dlg.open) return resolve();
      dlg._restoreFocus = restoreFocus;
      const finish = () => {
        if (dlg.open) dlg.close();     // the 'close' handler below does the cleanup
        dlg.classList.remove('is-closing');
        resolve();
      };
      if (reduceMotion()) return finish();
      dlg.classList.add('is-closing');
      setTimeout(finish, 200);
    });
  }

  function setupDialog(dlg, { closeOnBackdrop = true } = {}) {
    // Esc: run our animated close instead of the instant native one.
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeDialog(dlg);
    });

    // Clicking the dimmed backdrop: the click target is the <dialog> itself.
    if (closeOnBackdrop) {
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) closeDialog(dlg);
      });
    }

    // Any button with data-close inside closes its dialog.
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) closeDialog(dlg);
    });

    // Cleanup runs however the dialog was closed (our code, Esc, or the browser).
    dlg.addEventListener('close', () => {
      const i = openStack.indexOf(dlg);
      if (i !== -1) openStack.splice(i, 1);
      if (!openStack.length) document.body.classList.remove('has-modal');
      moveToastHost();
      const opener = dlg._opener;
      if (dlg._restoreFocus && opener && opener.isConnected && typeof opener.focus === 'function') {
        opener.focus({ preventScroll: true });
      }
      dlg.dispatchEvent(new CustomEvent('dialog:closed'));
    });
  }

  /** Keep Tab / Shift+Tab cycling inside the topmost dialog. */
  function trapFocus(e) {
    if (e.key !== 'Tab' || !openStack.length) return;
    const top = openStack[openStack.length - 1];
    const focusables = $$('a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])', top)
      .filter((n) => n.offsetParent !== null || n.getClientRects().length);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || !top.contains(document.activeElement))) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !top.contains(document.activeElement))) {
      e.preventDefault(); first.focus();
    }
  }

  /* ===========================================================================
     C. Gallery & filters
     ======================================================================== */
  function renderFilters() {
    el.pills.innerHTML = D.CATEGORIES.map((c) =>
      `<button type="button" class="filter-pill" data-filter="${c.key}" aria-pressed="${c.key === state.filter}">${esc(c.label)}</button>`
    ).join('');

    if (state.artist) {
      el.artistFilter.hidden = false;
      el.artistFilter.innerHTML =
        `<span class="chip">Works by @${esc(state.artist)} <button type="button" data-clear-artist aria-label="Show all artists">✕</button></span>`;
    } else {
      el.artistFilter.hidden = true;
      el.artistFilter.innerHTML = '';
    }
  }

  function matchesFilters(work) {
    const byCategory = state.filter === 'all' || work.categories.includes(state.filter);
    const byArtist = !state.artist || work.handle === state.artist;
    return byCategory && byArtist;
  }

  /** How many masonry columns fit. Based on the grid's own width, not the window. */
  function columnCount() {
    const w = el.grid.clientWidth || window.innerWidth;
    if (w >= 940) return 3;
    if (w >= 500) return 2;
    return 1;
  }

  /**
   * Build the masonry wall.
   * WHY JS and not CSS columns: CSS columns fill top-to-bottom, so the
   * "newest work first" would not sit top-left. We place each card in the
   * currently shortest column instead, using the known aspect ratio
   * (h / w), so the layout is balanced before any image has loaded.
   */
  function renderGallery({ force = false, highlightId = null } = {}) {
    state.works = D.getPublicWorks();
    state.visible = state.works.filter(matchesFilters);
    const cols = columnCount();

    const signature = cols + '|' + state.visible.map((w) => w.id + (w.isNew ? '*' : '')).join(',');
    if (!force && signature === state.gridSignature) return;
    state.gridSignature = signature;
    state.cols = cols;

    el.grid.innerHTML = '';
    el.grid.dataset.cols = cols;

    if (!state.visible.length) {
      el.grid.innerHTML =
        `<div class="empty-state"><h3>This wall is still bare.</h3>
         <p>Nothing here in this room yet. Perhaps the first piece is yours?</p>
         <button type="button" class="btn btn--primary" data-action="share">Share your work <span aria-hidden="true">↑</span></button></div>`;
      el.gridStatus.textContent = 'No works match this filter.';
      return;
    }

    const columns = [];
    const heights = [];
    for (let c = 0; c < cols; c++) {
      const col = document.createElement('div');
      col.className = 'masonry__col';
      el.grid.appendChild(col);
      columns.push(col);
      heights.push(c === 1 ? 0.25 : c === 2 ? 0.08 : 0); // account for the CSS stagger offsets
    }

    state.visible.forEach((work, index) => {
      // Shortest column wins. 0.45 approximates the label's height relative to card width.
      let target = 0;
      for (let c = 1; c < cols; c++) if (heights[c] < heights[target] - 0.01) target = c;
      heights[target] += work.h / work.w + 0.45;
      columns[target].appendChild(buildCard(work, index));
    });

    observeReveal();
    el.gridStatus.textContent = `Showing ${state.visible.length} ${state.visible.length === 1 ? 'work' : 'works'}.`;

    if (highlightId) {
      const card = el.grid.querySelector(`[data-id="${CSS.escape(highlightId)}"]`);
      if (card) card.classList.add('is-highlight');
    }
  }

  function buildCard(work, index) {
    const r = seeded(work.id);
    const tilt = ((r - 0.5) * 2.6).toFixed(2);                // between about -1.3° and 1.3°
    const shift = r > 0.66 ? '18px' : r > 0.33 ? '0px' : '8px'; // labels don't all line up: hand-hung feel

    const article = document.createElement('article');
    article.className = 'work';
    article.dataset.id = work.id;
    article.style.setProperty('--tilt', tilt + 'deg');
    article.style.setProperty('--label-shift', shift);
    article.style.setProperty('--i', index % 4);
    article.innerHTML = `
      <div class="work__frame" data-frame="${esc(work.frame || 'mat')}">
        ${work.isNew ? '<span class="work__badge">New this month</span>' : ''}
        <img src="${esc(work.src)}" alt="${esc(work.alt)}" width="${work.w}" height="${work.h}" loading="${index < 4 ? 'eager' : 'lazy'}" decoding="async">
      </div>
      <div class="work__label">
        <h3 class="work__title"><button type="button" class="work__open" data-open="${esc(work.id)}">${esc(work.title)}<span class="work__arrow" aria-hidden="true">↗</span></button></h3>
        <p class="work__meta">@${esc(work.handle)}<span class="sep" aria-hidden="true">/</span><span class="visually-hidden">, </span>${esc(work.medium)}</p>
        ${work.description ? `<p class="work__desc">${esc(work.description)}</p>` : ''}
      </div>`;
    return article;
  }

  /* Staggered fade-and-rise as cards enter the viewport. */
  let revealObserver = null;
  function observeReveal() {
    const cards = $$('.work:not(.is-in)', el.grid);
    if (!('IntersectionObserver' in window) || reduceMotion()) {
      cards.forEach((c) => c.classList.add('is-in'));
      return;
    }
    if (!revealObserver) {
      revealObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            revealObserver.unobserve(entry.target);
          }
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    }
    cards.forEach((c) => revealObserver.observe(c));
  }

  function setFilter(key) {
    state.filter = key;
    renderFilters();
    renderGallery();
  }

  function setArtist(handle) {
    state.artist = handle;
    state.filter = 'all';
    renderFilters();
    renderGallery();
    $('#exhibition').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    $('#exhibition').focus({ preventScroll: true });
  }

  /* "The community" strip: one placard per artist on the wall. */
  function renderCommunity() {
    const byArtist = new Map();
    D.getPublicWorks().forEach((w) => {
      if (!byArtist.has(w.handle)) byArtist.set(w.handle, { handle: w.handle, works: [] });
      byArtist.get(w.handle).works.push(w);
    });
    el.communityList.innerHTML = Array.from(byArtist.values()).map((a) => {
      const first = a.works[0];
      const media = Array.from(new Set(a.works.map((w) => w.medium))).join(', ');
      return `<li class="placard">
        <button type="button" class="artist-card" data-artist="${esc(a.handle)}">
          <img src="${esc(first.src)}" alt="" loading="lazy">
          <span><span class="artist-card__handle">@${esc(a.handle)}</span>
          <span class="artist-card__meta">${esc(media)} · ${a.works.length} ${a.works.length === 1 ? 'work' : 'works'}</span></span>
        </button></li>`;
    }).join('');
  }

  /* ===========================================================================
     D. Artwork detail view
     ======================================================================== */
  const detailFrame = $('#detail-frame');
  const detailImg = $('#detail-img');

  function fillDetail(work) {
    detailImg.src = work.src;
    detailImg.alt = work.alt;
    detailImg.width = work.w;
    detailImg.height = work.h;
    $('#detail-eyebrow').textContent = `${D.format.monthFromKey(work.monthKey).replace(' ', ' EXHIBITION / ').toUpperCase()}`;
    $('#detail-title').textContent = work.title;
    $('#detail-artist').innerHTML = `@${esc(work.handle)} <span aria-hidden="true">↗</span>`;
    $('#detail-artist').setAttribute('aria-label', `See all works by @${work.handle}`);
    $('#detail-desc').textContent = work.description || '';
    $('#detail-desc').hidden = !work.description;
    $('#detail-medium').textContent = work.medium;
    $('#detail-year').textContent = work.year;
    $('#detail-alt').textContent = work.alt;
    $('#detail-counter').textContent = `${pad2(state.detailIndex + 1)} / ${pad2(state.visible.length)}`;
    $('#detail-next').hidden = state.visible.length < 2;
  }

  async function openDetail(id, opener) {
    let index = state.visible.findIndex((w) => w.id === id);
    if (index === -1) {
      // The work exists but the current filter hides it (e.g. a shared link).
      if (state.works.some((w) => w.id === id)) {
        state.filter = 'all';
        state.artist = null;
        renderFilters();
        renderGallery();
        index = state.visible.findIndex((w) => w.id === id);
      }
      if (index === -1) { toast("That work isn't on the wall right now."); return; }
    }
    state.detailIndex = index;
    const work = state.visible[index];
    fillDetail(work);

    // Remember where the card was BEFORE the dialog covers it.
    const card = el.grid.querySelector(`[data-id="${CSS.escape(id)}"] .work__frame`);
    const from = card ? card.getBoundingClientRect() : null;

    detailFrame.style.opacity = '0';
    openDialog(el.detail, opener);
    el.detail.scrollTop = 0;
    history.replaceState(null, '', '#work=' + encodeURIComponent(id));

    // Wait until the image can be painted so we measure its real size.
    try { await detailImg.decode(); } catch (e) { /* broken image: just show it */ }
    detailFrame.style.opacity = '';
    if (from && !reduceMotion()) flipFrom(from, detailFrame);
  }

  /**
   * "Shared element" zoom, using the FLIP technique:
   *   First  – where the card was (measured above)
   *   Last   – where the big frame is now
   *   Invert – transform the big frame so it LOOKS like it's still at the card
   *   Play   – animate that transform away
   * Only transform/opacity are animated, which the GPU handles smoothly.
   */
  function flipFrom(from, target) {
    const to = target.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    target.animate([
      { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, boxShadow: 'none' },
      { transformOrigin: 'top left', transform: 'none' }
    ], { duration: 560, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }

  function stepDetail(direction) {
    const total = state.visible.length;
    if (total < 2) return;
    state.detailIndex = (state.detailIndex + direction + total) % total;
    const work = state.visible[state.detailIndex];
    fillDetail(work);
    history.replaceState(null, '', '#work=' + encodeURIComponent(work.id));
    // A short slide in from the side we're moving towards.
    detailFrame.style.setProperty('--swap-from', direction > 0 ? '28px' : '-28px');
    detailFrame.classList.remove('is-swapping');
    void detailFrame.offsetWidth; // force a reflow so the animation restarts
    detailFrame.classList.add('is-swapping');
    // Re-run the info panel's rise animation too.
    $$('#detail-info > *').forEach((n) => { n.style.animation = 'none'; void n.offsetWidth; n.style.animation = ''; });
  }

  async function shareWork(work) {
    const url = location.href.split('#')[0] + '#work=' + encodeURIComponent(work.id);
    const data = { title: `${work.title} by @${work.handle} · COMMON`, text: work.description, url };
    // Use the phone's share sheet when there is one…
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share(data); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    // …otherwise copy the link.
    try {
      await navigator.clipboard.writeText(url);
    } catch (e) {
      // Older browsers or file:// pages: fall back to a hidden textarea + execCommand.
      const ta = document.createElement('textarea');
      ta.value = url; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      el.detail.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (err) { /* nothing more we can do */ }
      ta.remove();
    }
    toast('Link copied. Pass it on.');
  }

  function setupDetail() {
    setupDialog(el.detail, { closeOnBackdrop: false });
    $('#detail-next').addEventListener('click', () => stepDetail(1));
    $('#detail-share').addEventListener('click', () => shareWork(state.visible[state.detailIndex]));
    $('#detail-artist').addEventListener('click', async () => {
      const handle = state.visible[state.detailIndex].handle;
      await closeDialog(el.detail, { restoreFocus: false });
      setArtist(handle);
    });
    el.detail.addEventListener('keydown', (e) => {
      if (e.target.closest('input, textarea, select')) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); stepDetail(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepDetail(-1); }
    });
    el.detail.addEventListener('dialog:closed', () => {
      if (location.hash.startsWith('#work=')) history.replaceState(null, '', location.pathname + location.search);
      // If we navigated with the arrows, return focus to the card we ended on.
      const work = state.visible[state.detailIndex];
      const btn = work && el.grid.querySelector(`[data-open="${CSS.escape(work.id)}"]`);
      if (btn && el.detail._restoreFocus) btn.focus({ preventScroll: false });
    });
  }

  /* ===========================================================================
     E. Header & account menu
     ======================================================================== */
  function updateHeader() {
    const user = D.getCurrentUser();
    const label = el.shareBtn.querySelector('.btn__label');
    const arrow = el.shareBtn.querySelector('[aria-hidden]');
    const oldDot = el.shareBtn.querySelector('.dot');
    if (oldDot) oldDot.remove();

    if (user) {
      const slot = D.getSlotStatus(user.id);
      const showPanel = !slot.available || slot.unseenRejection;
      label.textContent = showPanel ? 'My submission' : 'Share your work';
      arrow.textContent = showPanel ? '' : '↑';
      if (slot.unseenRejection) {
        el.shareBtn.insertAdjacentHTML('beforeend', '<span class="dot" aria-hidden="true"></span>');
        el.shareBtn.setAttribute('aria-label', 'My submission, 1 update');
      } else {
        el.shareBtn.removeAttribute('aria-label');
      }
      // Only rebuild the account menu if the user changed (keeps focus stable).
      if (el.account.dataset.user !== user.id) {
        el.account.dataset.user = user.id;
        el.account.innerHTML = `
          <button type="button" class="account__btn" aria-expanded="false" aria-controls="account-menu" aria-label="Account: @${esc(user.handle)}"><span class="account__avatar" aria-hidden="true">${esc(user.handle.charAt(0))}</span><span class="account__name" aria-hidden="true">@${esc(user.handle)} ▾</span></button>
          <div class="account__menu" id="account-menu" hidden>
            <p>Signed in as ${esc(user.email)}</p>
            <button type="button" data-action="my-submission">My submission</button>
            <button type="button" data-action="account-settings">Account settings</button>
            <button type="button" data-action="sign-out">Sign out</button>
          </div>`;
      }
    } else {
      label.textContent = 'Share your work';
      arrow.textContent = '↑';
      el.shareBtn.removeAttribute('aria-label');
      if (el.account.dataset.user) {
        delete el.account.dataset.user;
        el.account.innerHTML = '<span class="account__open">Open to everyone</span>';
      }
    }
  }

  function setupOptionsMenu() {
    const controls = { textSize: $('#access-text-size'), contrast: $('#access-contrast'), motion: $('#access-motion'), dyslexia: $('#access-dyslexia') };
    const storageKey = 'common-gallery-accessibility';
    const defaults = { textSize: 'normal', contrast: false, motion: !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches), dyslexia: false };
    let settings = { ...defaults };
    try { const saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (saved && typeof saved === 'object') settings = { ...defaults, ...saved }; } catch (_) {}

    function applySettings(save = true) {
      const root = document.documentElement;
      root.classList.toggle('access-text-large', settings.textSize === 'large');
      root.classList.toggle('access-text-larger', settings.textSize === 'larger');
      root.classList.toggle('access-high-contrast', !!settings.contrast);
      root.classList.toggle('access-reduce-motion', !!settings.motion);
      root.classList.toggle('access-dyslexia', !!settings.dyslexia);
      controls.textSize.value = settings.textSize;
      controls.contrast.checked = !!settings.contrast;
      controls.motion.checked = !!settings.motion;
      controls.dyslexia.checked = !!settings.dyslexia;
      if (save) { try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch (_) {} }
    }
    function setOpen(open, restoreFocus = true) {
      el.optionsMenu.hidden = !open;
      el.optionsToggle.setAttribute('aria-expanded', String(open));
      el.optionsToggle.setAttribute('aria-label', open ? 'Close options menu' : 'Open options menu');
      if (open) controls.textSize.focus(); else if (restoreFocus) el.optionsToggle.focus();
    }
    el.optionsToggle.addEventListener('click', () => setOpen(el.optionsMenu.hidden));
    $('#options-close').addEventListener('click', () => setOpen(false));
    controls.textSize.addEventListener('change', () => { settings.textSize = controls.textSize.value; applySettings(); });
    controls.contrast.addEventListener('change', () => { settings.contrast = controls.contrast.checked; applySettings(); });
    controls.motion.addEventListener('change', () => { settings.motion = controls.motion.checked; applySettings(); });
    controls.dyslexia.addEventListener('change', () => { settings.dyslexia = controls.dyslexia.checked; applySettings(); });
    $('#access-reset').addEventListener('click', () => { settings = { ...defaults }; applySettings(); controls.textSize.focus(); });
    document.addEventListener('click', event => { if (!el.optionsMenu.hidden && !el.optionsMenu.contains(event.target) && !el.optionsToggle.contains(event.target)) setOpen(false, false); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !el.optionsMenu.hidden) setOpen(false); });
    applySettings(false);
  }

  function setupAccountMenu() {
    el.account.addEventListener('click', (e) => {
      const toggle = e.target.closest('.account__btn');
      const menu = $('#account-menu');
      if (toggle && menu) {
        const open = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', String(!open));
        menu.hidden = open;
        if (!open) menu.querySelector('button').focus();
        return;
      }
      const action = e.target.closest('[data-action]');
      if (!action) return;
      closeAccountMenu();
      if (action.dataset.action === 'sign-out') {
        D.signOut()
          .then(() => {
            resetDraft();
            toast('Signed out. The exhibition stays open.');
            el.shareBtn.focus();
          })
          .catch((err) => toast(err.message));
      }
      if (action.dataset.action === 'account-settings') {
          console.log('ACCOUNT SETTINGS CLICKED');
          console.log('Current URL:', window.location.href);
          console.log('Navigating to account-settings.html');
      
          window.location.assign('/account-settings.html');
          return;
      }
    });
    // Close the menu on outside click or Esc.
    document.addEventListener('click', (e) => { if (!el.account.contains(e.target)) closeAccountMenu(); });
    el.account.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeAccountMenu(); $('.account__btn').focus(); }
    });
  }

  function closeAccountMenu() {
    const toggle = $('.account__btn');
    const menu = $('#account-menu');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    if (menu) menu.hidden = true;
  }

  /** The single entry point for "Share your work" / "My submission". */
  function startSubmitFlow(opener) {
    const user = D.getCurrentUser();
    if (!user) {
      state.afterSignIn = 'submit';
      openSignIn(opener);
      return;
    }
    const slot = D.getSlotStatus(user.id);
    // Rule: if this month's slot is used, show the panel instead of the form.
    if (!slot.available || slot.unseenRejection) openMySubmission(opener);
    else openSubmitForm(opener);
  }

  /* ===========================================================================
     F. Sign in / create account
     ======================================================================== */
  const signinForm = $('#signin-form');

  function setAuthMode(mode) {
    state.authMode = mode;
    const creating = mode === 'create';
    $('#field-handle').hidden = !creating;
    $('#signin-sub').textContent = creating
      ? 'Create an account to submit. Browsing is always open.'
      : 'Sign in to submit. Browsing is always open.';
    $('#signin-submit').innerHTML = creating ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in <span aria-hidden="true">→</span>';
    $('#signin-switch').innerHTML = creating
      ? 'Already have an account? <button type="button" class="link-inline" id="signin-mode">Sign in</button>'
      : 'New here? <button type="button" class="link-inline" id="signin-mode">Create an account</button>';
    $('#signin-password').autocomplete = creating ? 'new-password' : 'current-password';
    clearErrors(signinForm, $('#signin-errors'));
  }

  function openSignIn(opener) {
    setAuthMode('signin');
    openDialog(el.signin, opener);
    $('#signin-email').focus();
  }

  /* --- Shared error display ------------------------------------------------
     Errors are shown in two places, which is the accessible pattern:
       1. a summary at the top (role="alert", so screen readers announce it),
          with links that jump to each field;
       2. a message under each field, linked with aria-describedby and marked
          aria-invalid so the field itself is announced as invalid.            */
  function showErrors(form, summary, errors) {
    clearErrors(form, summary);
    const entries = Object.entries(errors);
    if (!entries.length) return false;
    entries.forEach(([inputId, message]) => {
      const input = document.getElementById(inputId);
      const slot = document.getElementById(inputId + '-error');
      if (input) input.setAttribute('aria-invalid', 'true');
      if (slot) slot.textContent = message;
    });
    summary.innerHTML = `<strong>${entries.length === 1 ? 'One thing to fix:' : `${entries.length} things to fix:`}</strong>
      <ul>${entries.map(([id, msg]) => `<li><a href="#${id}" data-focus="${id}">${esc(msg)}</a></li>`).join('')}</ul>`;
    summary.hidden = false;
    summary.focus();
    return true;
  }

  function clearErrors(form, summary) {
    $$('[aria-invalid="true"]', form).forEach((n) => n.removeAttribute('aria-invalid'));
    $$('.field__error', form).forEach((n) => { n.textContent = ''; });
    if (summary) { summary.hidden = true; summary.innerHTML = ''; }
  }

  /* As soon as someone edits a field that had an error, clear that error.
     Leaving a red message under a field they've just fixed is confusing. */
  document.addEventListener('input', (e) => {
    const field = e.target;
    if (!field.id || field.getAttribute('aria-invalid') !== 'true') return;
    field.removeAttribute('aria-invalid');
    const slot = document.getElementById(field.id + '-error');
    if (slot) slot.textContent = '';
    // Once every problem is fixed, the summary at the top can go too.
    const form = field.closest('form');
    if (form && !form.querySelector('[aria-invalid="true"]')) {
      const summary = form.querySelector('.error-summary');
      if (summary) summary.hidden = true;
    }
  });

  // Clicking an error link focuses the field (instead of a jumpy anchor scroll).
  document.addEventListener('click', (e) => {
    const link = e.target.closest('[data-focus]');
    if (!link) return;
    e.preventDefault();
    const target = document.getElementById(link.dataset.focus);
    if (target) target.focus();
  });

  async function handleSignIn(e) {
    e.preventDefault();
    const creating = state.authMode === 'create';
    const email = $('#signin-email').value.trim();
    const password = $('#signin-password').value;
    const handle = $('#signin-handle').value.trim();
    const errors = {};
    if (creating && !handle) errors['signin-handle'] = 'Choose an artist name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors['signin-email'] = 'Enter an email address like name@example.com.';
    if (password.length < 8) errors['signin-password'] = 'Your password needs at least 8 characters.';
    if (showErrors(signinForm, $('#signin-errors'), errors)) return;

    // On the live site this goes over the network, so lock the button while we wait.
    const submitBtn = $('#signin-submit');
    submitBtn.disabled = true;
    let user;
    try {
      user = creating ? await D.createAccount({ email, password, handle }) : await D.signIn(email, password);
    } catch (err) {
      submitBtn.disabled = false;
      const fieldMap = { email: 'signin-email', password: 'signin-password', handle: 'signin-handle' };
      showErrors(signinForm, $('#signin-errors'), { [fieldMap[err.field] || 'signin-email']: err.message });
      return;
    }

    submitBtn.disabled = false;
    signinForm.reset();
    await closeDialog(el.signin, { restoreFocus: state.afterSignIn !== 'submit' });
    toast(creating ? `Welcome to the wall, @${user.handle}.` : `Welcome back, @${user.handle}.`);
    if (state.afterSignIn === 'submit') {
      state.afterSignIn = null;
      startSubmitFlow(el.shareBtn);
    }
  }

  function setupSignIn() {
    setupDialog(el.signin);
    if (D.MODE === 'api') $('#signin-demo').parentElement.hidden = true;
    signinForm.addEventListener('submit', handleSignIn);
    signinForm.addEventListener('click', (e) => {
      if (e.target.id === 'signin-mode') {
        setAuthMode(state.authMode === 'signin' ? 'create' : 'signin');
        (state.authMode === 'create' ? $('#signin-handle') : $('#signin-email')).focus();
      }
      if (e.target.id === 'signin-demo') {
        setAuthMode('signin');
        $('#signin-email').value = D.DEMO_USER.email;
        $('#signin-password').value = D.DEMO_USER.password;
        $('#signin-submit').focus();
      }
    });
    el.signin.addEventListener('dialog:closed', () => {
      // If they closed sign-in without finishing, forget the pending "submit" intent.
      if (!D.getCurrentUser()) state.afterSignIn = null;
    });
  }

  /* ===========================================================================
     G. Submission: form → preview → confirmation
     ======================================================================== */
  const submitForm = $('#submit-form');
  const fileInput = $('#art-file');
  const dropzone = $('#dropzone');
  const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_BYTES = 10 * 1024 * 1024;

  function showStep(name) {
    $$('.step', el.submit).forEach((s) => { s.hidden = s.dataset.step !== name; });
    el.submit.scrollTop = 0;
    const step = $(`.step[data-step="${name}"]`, el.submit);
    step.scrollTop = 0;
    // Move focus to the new step's heading so screen readers announce where we are.
    const heading = $('.dialog__title', step);
    if (name !== 'form' && heading) heading.focus();
  }

  function openSubmitForm(opener) {
    const slot = D.getSlotStatus(D.getCurrentUser().id);
    $('#slot-pill').textContent = `${slot.monthName} slot available · 1 of 1`;
    showStep('form');
    openDialog(el.submit, opener);
    // Focus the first thing to do: the file picker if empty, otherwise the title.
    (state.draftImage ? $('#art-title') : fileInput).focus();
  }

  /**
   * Shrink the image on a <canvas> before storing it.
   * WHY: localStorage holds roughly 5 MB per site. A 10 MB photo as a data
   * URL would be ~13 MB (base64 adds a third). Resizing to 1600px on the
   * long edge and re-encoding typically lands around 150–400 KB.
   */
  function compressImage(file, maxEdge = 1600) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';          // transparent PNGs get a white "mat" instead of black
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        // WebP is smallest; browsers that can't encode it silently return PNG, so check.
        let src = canvas.toDataURL('image/webp', 0.82);
        if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/jpeg', 0.85);
        resolve({ src, width: w, height: h });
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('We couldn’t read that image. Try another file.')); };
      img.src = url;
    });
  }

  async function handleFile(file) {
    const errorSlot = $('#art-file-error');
    errorSlot.textContent = '';
    fileInput.removeAttribute('aria-invalid');
    dropzone.classList.remove('is-invalid');
    if (!file) return;

    let problem = '';
    if (!ACCEPTED.includes(file.type)) problem = 'Please choose a JPG, PNG or WebP image.';
    else if (file.size > MAX_BYTES) problem = `That file is ${formatBytes(file.size)}. The limit is 10 MB.`;
    if (problem) {
      errorSlot.textContent = problem;
      fileInput.setAttribute('aria-invalid', 'true');
      dropzone.classList.add('is-invalid');
      fileInput.value = '';
      return;
    }

    try {
      const compressed = await compressImage(file);
      state.draftImage = { ...compressed, name: file.name, size: file.size };
      const preview = $('#art-preview');
      preview.src = compressed.src;
      preview.hidden = false;
      dropzone.classList.add('has-image');
      $('#file-name').textContent = file.name;
      $('#file-size').textContent = formatBytes(file.size);
      $('#file-meta').hidden = false;
      if (!submitForm.querySelector('[aria-invalid="true"]')) $('#submit-errors').hidden = true;
    } catch (err) {
      errorSlot.textContent = err.message;
      dropzone.classList.add('is-invalid');
    }
  }

  function resetDraft() {
    state.draftImage = null;
    submitForm.reset();
    clearErrors(submitForm, $('#submit-errors'));
    $('#art-preview').hidden = true;
    $('#art-preview').removeAttribute('src');
    dropzone.classList.remove('has-image', 'is-invalid');
    $('#file-meta').hidden = true;
    $('#art-desc-count').textContent = '0 / 280';
  }

  function readDraft() {
    return {
      title: $('#art-title').value.trim(),
      description: $('#art-desc').value.trim(),
      medium: $('#art-medium').value,
      alt: $('#art-alt').value.trim(),
      owns: $('#art-owns').checked
    };
  }

  function handlePreview(e) {
    e.preventDefault();
    const d = readDraft();
    const errors = {};
    if (!state.draftImage) errors['art-file'] = 'Choose an image of your artwork.';
    if (!d.title) errors['art-title'] = 'Give your artwork a title.';
    if (!d.alt) errors['art-alt'] = 'Describe the image for people using screen readers.';
    else if (d.alt.length < 10) errors['art-alt'] = 'Add a little more detail to the image description (10+ characters).';
    if (!d.owns) errors['art-owns'] = 'Confirm that you created this work and can share it.';
    dropzone.classList.toggle('is-invalid', !!errors['art-file']);
    if (showErrors(submitForm, $('#submit-errors'), errors)) return;

    const user = D.getCurrentUser();
    $('#preview-img').src = state.draftImage.src;
    $('#preview-img').alt = d.alt;
    $('#preview-artist').textContent = '@' + user.handle;
    $('#preview-title-text').textContent = d.title;
    $('#preview-meta').textContent = `${d.medium} · ${D.now().getFullYear()}`;
    $('#preview-desc').textContent = d.description || 'No description. The work speaks for itself.';
    $('#preview-alt').textContent = d.alt;
    $('#send-error').hidden = true;
    showStep('preview');
  }

  async function handleSend() {
    const user = D.getCurrentUser();
    const d = readDraft();
    const sendBtn = $('#preview-send');
    sendBtn.disabled = true;               // stop double-clicks sending twice
    sendBtn.firstChild.textContent = 'Sending… ';
    let sub;
    try {
      sub = await D.createSubmission({ userId: user.id, ...d, image: state.draftImage });
    } catch (err) {
      const box = $('#send-error');
      box.textContent = err.message;
      box.hidden = false;
      return;
    } finally {
      sendBtn.disabled = false;
      sendBtn.firstChild.textContent = 'Send for review ';
    }
    const slot = D.getSlotStatus(user.id);
    $('#done-thumb').src = sub.image.src;
    $('#done-title-text').textContent = sub.title;
    $('#done-slot').textContent = `${slot.monthName} slot used · Next submission: ${D.format.dayMonth(slot.nextOpens)}`;
    resetDraft();
    showStep('done');
  }

  function setupSubmit() {
    setupDialog(el.submit);
    $('#art-medium').innerHTML = D.MEDIUMS.map((m) => `<option>${esc(m.label)}</option>`).join('');
    submitForm.addEventListener('submit', handlePreview);
    fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));
    $('#file-replace').addEventListener('click', () => fileInput.click());
    $('#art-desc').addEventListener('input', (e) => { $('#art-desc-count').textContent = `${e.target.value.length} / 280`; });
    $('#preview-back').addEventListener('click', () => { showStep('form'); $('#art-title').focus(); });
    $('#preview-send').addEventListener('click', handleSend);

    // Drag and drop onto the dashed zone.
    ['dragenter', 'dragover'].forEach((type) => dropzone.addEventListener(type, (e) => {
      e.preventDefault();
      dropzone.classList.add('is-drag');
    }));
    ['dragleave', 'drop'].forEach((type) => dropzone.addEventListener(type, () => dropzone.classList.remove('is-drag')));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      handleFile(file);
    });
  }

  /* ===========================================================================
     H. "My submission" panel
     ======================================================================== */
  function openMySubmission(opener) {
    const user = D.getCurrentUser();
    if (!user) { openSignIn(opener); return; }
    const slot = D.getSlotStatus(user.id);
    const next = D.format.dayMonth(slot.nextOpens);
    $('#mysub-eyebrow').textContent = `YOUR EXHIBITION / ${slot.monthName.toUpperCase()} ${slot.year}`;

    const shown = slot.active || slot.rejected;
    let html = '';

    if (shown) {
      const s = shown;
      const statusLine = {
        approved: '<p class="mysub__status mysub__status--approved">✓ Approved and published</p>',
        pending: '<p class="mysub__status mysub__status--pending">◷ Pending review · Not public</p>',
        rejected: '<p class="mysub__status mysub__status--rejected">✕ Not approved this time</p>'
      }[s.status];
      let text = '';
      let pill = '';
      let actions = '';
      if (s.status === 'approved') {
        text = `You've used your ${slot.monthName} submission. Your next slot opens on ${next}.`;
        pill = '<span class="pill pill--used" aria-disabled="true">Monthly slot used</span>';
        actions = `<button type="button" class="link-arrow" data-action="view-mine" data-id="${esc(s.id)}">View my work in the exhibition <span aria-hidden="true">↗</span></button>
                   <button type="button" class="link-arrow" data-close>Keep exploring <span aria-hidden="true">→</span></button>`;
      } else if (s.status === 'pending') {
        text = `A moderator is looking at it now. It stays private until it's approved. Your next slot opens on ${next}.`;
        pill = '<span class="pill pill--used" aria-disabled="true">Monthly slot used</span>';
        actions = `<span></span><button type="button" class="link-arrow" data-close>Keep exploring <span aria-hidden="true">→</span></button>`;
      } else {
        text = `Because it wasn't published, your ${slot.monthName} slot is open again. Make a change and send it back whenever you're ready.`;
        pill = `<div class="mysub__reason"><strong>Note from the moderator</strong>${esc(s.rejectionReason)}</div>`;
        actions = `<button type="button" class="btn btn--primary" data-action="new-submission">Submit a new work <span aria-hidden="true">↑</span></button>
                   <button type="button" class="link-arrow" data-close>Keep exploring <span aria-hidden="true">→</span></button>`;
      }
      html = `
        <div class="mysub">
          <div class="mysub__thumb"><img src="${esc(s.image.src)}" alt="${esc(s.alt)}"></div>
          <div>
            <p class="mysub__title">${esc(s.title)}</p>
            ${statusLine}
            <p class="mysub__text">${text}</p>
            ${pill}
          </div>
        </div>
        <div class="mysub__foot">${actions}</div>`;
    } else {
      html = `
        <p class="dialog__sub">Your ${slot.monthName} slot is open. One work, whenever you're ready.</p>
        <div class="mysub__foot">
          <button type="button" class="btn btn--primary" data-action="new-submission">Share your work <span aria-hidden="true">↑</span></button>
          <button type="button" class="link-arrow" data-close>Keep exploring <span aria-hidden="true">→</span></button>
        </div>`;
    }

    // Earlier months, for context.
    const history = D.getUserSubmissions(user.id).filter((s) => s !== shown && (!shown || s.id !== shown.id));
    if (history.length) {
      const label = { approved: 'Published', pending: 'In review', rejected: 'Not approved' };
      html += `<div class="mysub__history"><h3>Your earlier submissions</h3><ul>
        ${history.slice(0, 6).map((s) => `<li><span>${esc(s.title)}</span><span>${D.format.monthFromKey(s.monthKey)} · ${label[s.status]}</span></li>`).join('')}
      </ul></div>`;
    }

    $('#mysub-body').innerHTML = html;
    el.toast.hidden = true; // the panel says it all; don't leave a stale toast on top
    openDialog(el.mysub, opener);
    const firstAction = $('#mysub-body [data-action], #mysub-body [data-close]');
    if (firstAction) firstAction.focus();

    // They've now seen the rejection note: clear the header dot.
    if (slot.rejected && !slot.active) D.markRejectionSeen(slot.rejected.id);
  }

  function setupMySubmission() {
    setupDialog(el.mysub);
    el.mysub.addEventListener('click', async (e) => {
      const action = e.target.closest('[data-action]');
      if (!action) return;
      if (action.dataset.action === 'view-mine') {
        const id = action.dataset.id;
        await closeDialog(el.mysub, { restoreFocus: false });
        state.filter = 'all'; state.artist = null; renderFilters(); renderGallery();
        const card = el.grid.querySelector(`[data-id="${CSS.escape(id)}"]`);
        if (card) {
          card.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
          card.classList.remove('is-highlight'); void card.offsetWidth; card.classList.add('is-highlight');
          card.querySelector('.work__open').focus({ preventScroll: true });
        }
      }
      if (action.dataset.action === 'new-submission') {
        await closeDialog(el.mysub, { restoreFocus: false });
        openSubmitForm(el.shareBtn);
      }
    });
  }

  /* ===========================================================================
     I. Approval interstitial ("Time passes") and toasts
     ======================================================================== */
  function dueAnnouncement() {
    const user = D.getCurrentUser();
    if (!user) return null;
    return D.getUserSubmissions(user.id).find((s) => s.status === 'approved' && !s.announced) || null;
  }

  async function playApproval(sub) {
    state.announcing = true;
    const steps = $$('[data-istep]', el.inter);
    steps.forEach((s) => s.classList.remove('is-done'));

    // Close anything else that's open so the moment has the full stage.
    for (const dlg of openStack.slice().reverse()) await closeDialog(dlg, { restoreFocus: false });

    openDialog(el.inter, el.shareBtn);
    $('#inter-continue').focus();

    // Tick the steps one after another (all at once if motion is reduced).
    const timers = steps.map((s, i) => setTimeout(() => s.classList.add('is-done'), reduceMotion() ? 0 : 600 + i * 650));

    await new Promise((resolve) => {
      const done = () => { clearTimeout(auto); $('#inter-continue').removeEventListener('click', done); el.inter.removeEventListener('close', done); resolve(); };
      const auto = setTimeout(done, reduceMotion() ? 6000 : 4200);
      $('#inter-continue').addEventListener('click', done);
      el.inter.addEventListener('close', done);
    });
    timers.forEach(clearTimeout);
    await closeDialog(el.inter, { restoreFocus: false });

    D.markAnnounced(sub.id);
    state.announcing = false;

    // Show the full wall so the new work is first, top-left, badge and all.
    state.filter = 'all'; state.artist = null;
    renderFilters();
    renderGallery({ force: true, highlightId: sub.id });
    renderCommunity();
    updateHeader();
    $('#exhibition').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    const btn = el.grid.querySelector(`[data-open="${CSS.escape(sub.id)}"]`);
    if (btn) btn.focus({ preventScroll: true });
    toast('✓ Artwork approved. You’re on view.', {
      action: 'Public exhibition ↗',
      onAction: () => openDetail(sub.id, btn)
    });
  }

  /* The toast must live inside the topmost open dialog, otherwise the
     browser's top layer would cover it (and make it inert). */
  const toastRegion = $('.toast-region');
  function moveToastHost() {
    const host = openStack[openStack.length - 1] || document.body;
    if (toastRegion.parentNode !== host) host.appendChild(toastRegion);
  }

  let toastTimer = null;
  function toast(message, { action, onAction, duration = 5600 } = {}) {
    const t = el.toast;
    t.hidden = true;
    t.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = message;
    t.appendChild(span);
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = action;
      b.addEventListener('click', () => { t.hidden = true; onAction && onAction(); });
      t.appendChild(b);
    }
    void t.offsetWidth; // restart the entrance animation
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, action ? duration + 3000 : duration);
  }

  /* ===========================================================================
     J. Demo controls, custom cursor, nav highlighting, boot
     ======================================================================== */
  function renderDates() {
    const month = D.format.month(D.now()).toUpperCase();
    $$('[data-month-upper]').forEach((n) => { n.textContent = month; });
    $('#demo-date').textContent = D.format.date(D.now()) + (D.isClockShifted() ? ' (shifted)' : '');
  }

  function toggleDemo(force) {
    const show = typeof force === 'boolean' ? force : el.demo.hidden;
    el.demo.hidden = !show;
    if (show) { renderDates(); $('.demo__btn', el.demo).focus(); }
  }

  function setupDemo() {
    $('#demo-toggle').addEventListener('click', () => toggleDemo());
    $('#demo-close').addEventListener('click', () => { toggleDemo(false); $('#demo-toggle').focus(); });

    document.addEventListener('keydown', (e) => {
      // "D" toggles the panel, but never while typing in a field or using shortcuts.
      if (e.key.toLowerCase() !== 'd' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (openStack.length) return;
      toggleDemo();
    });

    // On the live site the time-travel and fake-moderator buttons make no sense
    // (and the server wouldn't allow them), so hide them.
    if (D.MODE === 'api') {
      $$('[data-demo]', el.demo).forEach((b) => { b.hidden = true; });
      $('.demo__clock', el.demo).hidden = true;
      $('.demo__hint', el.demo).textContent = 'Live site: works are approved by a real moderator in the review queue.';
    }

    el.demo.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-demo]');
      if (!btn) return;
      const user = D.getCurrentUser();
      const slot = user ? D.getSlotStatus(user.id) : null;
      const pending = slot && slot.active && slot.active.status === 'pending' ? slot.active : null;

      try {
      switch (btn.dataset.demo) {
        case 'approve':
          if (!pending) { toast(user ? 'You have no pending work this month. Submit one first.' : 'Sign in and submit a work first.'); return; }
          await D.approveSubmission(pending.id); // the change listener plays the interstitial
          break;
        case 'reject':
          if (!pending) { toast(user ? 'You have no pending work this month. Submit one first.' : 'Sign in and submit a work first.'); return; }
          await D.rejectSubmission(pending.id, 'The image description needs a little more detail about what’s in the picture. Add it and send the work again — your slot is open.');
          toast('Rejected by the (pretend) moderator.', { action: 'See the note', onAction: () => openMySubmission(el.shareBtn) });
          break;
        case 'next-month': {
          const date = await D.jumpToNextMonth();
          toast(`Demo clock moved to ${D.format.dayMonth(date)} ${date.getFullYear()}. A new monthly slot is open.`);
          break;
        }
        case 'today':
          await D.resetClock();
          toast('Demo clock is back to today.');
          break;
        case 'reset':
          if (!window.confirm('Reset all demo data? This removes accounts and submissions stored in this browser.')) return;
          await D.resetAll();
          resetDraft();
          state.filter = 'all'; state.artist = null; renderFilters();
          toast('All demo data reset.');
          break;
      }
      } catch (err) { toast(err.message); }
    });
  }

  /* A "View" circle that follows the mouse over artworks.
     The circle eases towards the pointer (linear interpolation, "lerp"),
     which gives it a soft, slightly lagging feel. */
  function setupCursor() {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const cursor = $('.cursor');
    let x = -100, y = -100, cx = -100, cy = -100, running = false;

    function loop() {
      const k = reduceMotion() ? 1 : 0.22;
      cx += (x - cx) * k;
      cy += (y - cy) * k;
      cursor.style.transform = `translate(${cx}px, ${cy}px)`;
      if (Math.abs(x - cx) > 0.1 || Math.abs(y - cy) > 0.1) requestAnimationFrame(loop);
      else running = false;
    }
    document.addEventListener('mousemove', (e) => {
      x = e.clientX; y = e.clientY;
      if (!running) { running = true; requestAnimationFrame(loop); }
    }, { passive: true });
    document.addEventListener('mouseover', (e) => {
      const onWork = !!e.target.closest('.work') && !openStack.length;
      cursor.classList.toggle('is-view', onWork && !reduceMotion());
    });
    document.addEventListener('mouseleave', () => cursor.classList.remove('is-view'));
    document.documentElement.classList.add('has-custom-cursor');
  }

  /* Highlight the nav link for the section currently on screen. */
  function setupNavHighlight() {
    const links = $$('.site-nav a');
    const sections = links.map((a) => $(a.getAttribute('href'))).filter(Boolean);
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        links.forEach((a) => {
          if (a.getAttribute('href') === '#' + entry.target.id) a.setAttribute('aria-current', 'page');
          else a.removeAttribute('aria-current');
        });
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    sections.forEach((s) => io.observe(s));
  }

  /* Re-render whatever depends on data. Called after ANY data change, from
     this tab (sign in, submit…) or another tab (moderator approves). */
  let refreshQueued = false;
  function scheduleRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(() => { refreshQueued = false; refresh(); });
  }

  async function refresh() {
    renderDates();
    updateHeader();
    if (state.announcing) return;

    const due = dueAnnouncement();
    if (due) { await playApproval(due); return; }

    renderGallery();
    renderCommunity();

    // A moderator rejected something: let the artist know once per page view.
    const user = D.getCurrentUser();
    if (user) {
      const slot = D.getSlotStatus(user.id);
      if (slot.unseenRejection && !state.notifiedRejections.has(slot.rejected.id) && !el.mysub.open) {
        state.notifiedRejections.add(slot.rejected.id);
        if (!openStack.length) toast('A moderator left a note on your submission.', { action: 'Read it', onAction: () => openMySubmission(el.shareBtn) });
      }
    }
  }

  function openFromHash() {
    const m = location.hash.match(/^#work=(.+)$/);
    if (m && !el.detail.open) openDetail(decodeURIComponent(m[1]));
  }

  function boot() {
    renderDates();
    renderFilters();
    renderGallery({ force: true });
    renderCommunity();
    updateHeader();

    setupDialog(el.inter, { closeOnBackdrop: false });
    setupDetail();
    setupSignIn();
    setupSubmit();
    setupMySubmission();
    setupAccountMenu();
    setupOptionsMenu();
    setupDemo();
    setupCursor();
    setupNavHighlight();

    document.addEventListener('keydown', trapFocus);

    el.shareBtn.addEventListener('click', () => startSubmitFlow(el.shareBtn));

    el.pills.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-filter]');
      if (pill) setFilter(pill.dataset.filter);
    });
    el.artistFilter.addEventListener('click', (e) => {
      if (e.target.closest('[data-clear-artist]')) { setArtist(null); $('.filter-pill').focus(); }
    });
    el.grid.addEventListener('click', (e) => {
      const open = e.target.closest('[data-open]');
      if (open) openDetail(open.dataset.open, open);
      if (e.target.closest('[data-action="share"]')) startSubmitFlow(el.shareBtn);
    });
    el.communityList.addEventListener('click', (e) => {
      const card = e.target.closest('[data-artist]');
      if (card) setArtist(card.dataset.artist);
    });

    // Rebuild the masonry only when the number of columns changes.
    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (columnCount() !== state.cols) renderGallery({ force: true }); }, 120);
    });

    D.onChange(scheduleRefresh);
    window.addEventListener('hashchange', openFromHash);

    openFromHash();
    // An approval may have happened while the page was closed (e.g. in moderator.html).
    const due = dueAnnouncement();
    if (due) setTimeout(() => playApproval(due), 500);
  }

  // Wait until the data layer knows whether it's talking to the real server
  // or running the offline demo, then build the page.
  D.ready().then(boot);
})();
