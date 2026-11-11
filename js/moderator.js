/* =============================================================================
   COMMON · moderator.js
   -----------------------------------------------------------------------------
   The review queue. A moderator signs in (demo credentials) and sees three
   tabs: Pending, Approved, Rejected. Pending works can be approved (they go
   public immediately) or rejected with a reason the artist will read.

   SECURITY NOTE: this "login" only hides the UI. Anyone can open dev tools
   and call CommonData.approveSubmission(). A real version needs server-side
   auth and a moderator role. See README.md.
   ========================================================================== */

(function () {
  'use strict';

  const D = window.CommonData;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Ready-made reasons speed moderators up and keep the tone consistent and kind.
  const QUICK_REASONS = [
    'The image description needs more detail about what’s in the picture.',
    'We couldn’t confirm this is your own work. Please include a link to your portfolio in the description.',
    'The image is too small or blurry to show well on the wall.',
    'This work doesn’t meet our community guidelines.'
  ];

  let activeTab = 'pending';
  let openRejectId = null;   // which card currently shows its reject form

  /* ------------------------------------------------------------------ Auth */
  function renderAuth() {
    const signedIn = D.isModerator();
    $('#mod-login-wrap').hidden = signedIn;
    $('#mod-queue-wrap').hidden = !signedIn;
    $('#mod-signout').hidden = !signedIn;
    if (signedIn) renderQueue();
  }

  $('#mod-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#mod-email');
    const pw = $('#mod-password');
    const summary = $('#mod-errors');
    [email, pw].forEach((i) => i.removeAttribute('aria-invalid'));
    $('#mod-email-error').textContent = '';
    $('#mod-password-error').textContent = '';

    let ok = false;
    try {
      ok = await D.modSignIn(email.value, pw.value);
    } catch (err) {
      summary.textContent = err.message;
      summary.hidden = false;
      summary.focus();
      return;
    }
    if (!ok) {
      pw.setAttribute('aria-invalid', 'true');
      $('#mod-password-error').textContent = 'Those details don’t match a moderator account.';
      summary.textContent = 'Sign in failed: those details don’t match a moderator account.';
      summary.hidden = false;
      summary.focus();
      return;
    }
    summary.hidden = true;
    renderAuth();
    $('#tab-pending').focus();
  });

  $('#mod-signout').addEventListener('click', async () => {
    await D.modSignOut();
    renderAuth();
    $('#mod-email').focus();
  });

  /* ------------------------------------------------------------------ Tabs
     Follows the WAI-ARIA tabs pattern: arrow keys move between tabs, only the
     selected tab is in the Tab order (tabindex 0, the others -1).            */
  const tabs = $$('.tab');

  function selectTab(name, focus) {
    activeTab = name;
    openRejectId = null;
    tabs.forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    $('#queue-panel').setAttribute('aria-labelledby', 'tab-' + name);
    renderQueue();
  }

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(t.dataset.tab));
    t.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      if (e.key === 'Home') next = tabs[0];
      if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); selectTab(next.dataset.tab, true); }
    });
  });

  /* ------------------------------------------------------------------ Queue */
  function renderQueue() {
    const all = D.getSubmissions();
    const counts = { pending: 0, approved: 0, rejected: 0 };
    all.forEach((s) => { counts[s.status]++; });
    Object.keys(counts).forEach((k) => { $('#count-' + k).textContent = counts[k]; });

    let list = all.filter((s) => s.status === activeTab);
    // Pending: oldest first (fair queue). Others: most recently reviewed first.
    if (activeTab === 'pending') list = list.reverse();
    else list.sort((a, b) => (b.reviewedAt || '').localeCompare(a.reviewedAt || ''));

    const queue = $('#queue');
    if (!list.length) {
      const empty = {
        pending: ['All caught up.', 'No works waiting for review. Go and look at some art.'],
        approved: ['Nothing approved yet.', 'Approved works will appear here and in the exhibition.'],
        rejected: ['No rejections.', 'Rejected works and the reasons given will appear here.']
      }[activeTab];
      queue.innerHTML = `<li class="queue-empty"><strong>${empty[0]}</strong>${empty[1]}</li>`;
      return;
    }

    queue.innerHTML = list.map((s) => `
      <li class="queue-item" data-id="${esc(s.id)}">
        <div class="queue-item__img"><img src="${esc(s.image.src)}" alt="${esc(s.alt)}"></div>
        <div>
          <h3>${esc(s.title)}</h3>
          <p class="queue-item__by">@${esc(s.handle)}</p>
          <dl>
            <dt>Description</dt><dd>${s.description ? esc(s.description) : '<em>None given</em>'}</dd>
            <dt>Alt text</dt><dd>${esc(s.alt)}</dd>
            <dt>Medium</dt><dd>${esc(s.medium)}</dd>
            <dt>Submitted</dt><dd>${D.format.dateTime(s.submittedAt)} · for ${D.format.monthFromKey(s.monthKey)}</dd>
            <dt>File</dt><dd>${esc(s.image.name)} · ${s.image.width}×${s.image.height}px</dd>
            ${s.reviewedAt ? `<dt>Reviewed</dt><dd>${D.format.dateTime(s.reviewedAt)}</dd>` : ''}
            ${s.status === 'rejected' ? `<dt>Reason given</dt><dd>${esc(s.rejectionReason)}</dd>` : ''}
          </dl>
          ${s.status === 'pending' ? actionsHtml(s) : ''}
          ${s.status === 'approved' ? '<p class="queue-item__actions"><span class="pill pill--soft">✓ Live in the exhibition</span></p>' : ''}
        </div>
      </li>`).join('');
  }

  function actionsHtml(s) {
    if (openRejectId === s.id) {
      return `
        <form class="reject-form" data-reject-form="${esc(s.id)}" novalidate>
          <div class="field" style="margin-top:0">
            <label for="reason-${esc(s.id)}">Reason for the artist <span class="req">required · they will see this</span></label>
            <div class="chips" aria-label="Quick reasons">
              ${QUICK_REASONS.map((r) => `<button type="button" data-quick="${esc(r)}">${esc(r.split('.')[0])}</button>`).join('')}
            </div>
            <textarea id="reason-${esc(s.id)}" rows="3" required aria-describedby="reason-${esc(s.id)}-error"></textarea>
            <p class="field__error" id="reason-${esc(s.id)}-error"></p>
          </div>
          <div class="queue-item__actions">
            <button type="submit" class="btn btn--reject">Reject with this reason</button>
            <button type="button" class="link-quiet" data-cancel-reject>Cancel</button>
          </div>
        </form>`;
    }
    return `
      <div class="queue-item__actions">
        <button type="button" class="btn btn--approve" data-approve="${esc(s.id)}">✓ Approve &amp; publish</button>
        <button type="button" class="btn btn--reject" data-reject="${esc(s.id)}">Reject…</button>
      </div>`;
  }

  /* One click handler for the whole list ("event delegation"): cards are
     re-rendered often, so binding on each button would mean re-binding. */
  $('#queue').addEventListener('click', async (e) => {
    const approve = e.target.closest('[data-approve]');
    const reject = e.target.closest('[data-reject]');
    const quick = e.target.closest('[data-quick]');
    const cancel = e.target.closest('[data-cancel-reject]');

    if (approve) {
      approve.disabled = true;
      try {
        const s = await D.approveSubmission(approve.dataset.approve);
        toast(`“${s.title}” by @${s.handle} is now live.`);
      } catch (err) {
        toast(err.message);
      }
      focusAfterChange();
    }
    if (reject) {
      openRejectId = reject.dataset.reject;
      renderQueue();
      $(`#reason-${CSS.escape(openRejectId)}`).focus();
    }
    if (quick) {
      const ta = quick.closest('form').querySelector('textarea');
      ta.value = quick.dataset.quick;
      ta.focus();
    }
    if (cancel) {
      const id = openRejectId;
      openRejectId = null;
      renderQueue();
      const btn = $(`[data-reject="${CSS.escape(id)}"]`);
      if (btn) btn.focus();
    }
  });

  $('#queue').addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-reject-form]');
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.rejectForm;
    const ta = form.querySelector('textarea');
    const err = form.querySelector('.field__error');
    if (ta.value.trim().length < 10) {
      ta.setAttribute('aria-invalid', 'true');
      err.textContent = 'Write a short reason (10+ characters) so the artist knows what to change.';
      ta.focus();
      return;
    }
    let s;
    try {
      s = await D.rejectSubmission(id, ta.value);
    } catch (err) {
      form.querySelector('.field__error').textContent = err.message;
      return;
    }
    openRejectId = null;
    toast(`“${s.title}” was returned to @${s.handle} with your note.`);
    focusAfterChange();
  });

  /** After a card disappears from the list, put focus somewhere sensible. */
  function focusAfterChange() {
    renderQueue();
    const next = $('#queue [data-approve]');
    (next || $('#tab-' + activeTab)).focus();
  }

  /* ------------------------------------------------------------------ Toast */
  let toastTimer;
  function toast(message) {
    const t = $('#toast');
    t.textContent = message;
    t.hidden = true; void t.offsetWidth; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
  }

  // Stay in sync with the gallery tab (new submissions arrive live).
  D.onChange(() => { if (!document.querySelector('.reject-form textarea:focus')) renderAuth(); });

  // Wait until we know whether we're on the live server or the offline demo.
  D.ready().then((mode) => {
    // The demo credentials only work offline, so only show them there.
    $('#demo-creds').hidden = mode === 'api';
    renderAuth();
    if (!D.isModerator()) $('#mod-email').focus();
  });
})();
