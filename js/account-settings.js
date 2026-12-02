(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const status = $('#settings-status');

  async function request(path, method = 'GET', body) {
    let response;
    try {
      response = await fetch('/api' + path, {
        method,
        credentials: 'same-origin',
        headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body || {})
      });
    } catch (error) {
      throw new Error('We could not reach the server. Check your connection and try again.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Something went wrong. Please try again.');
      error.field = data.field;
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function feedback(id, message, isError = false) {
    const target = $('#' + id);
    target.textContent = message;
    target.style.color = isError ? 'var(--danger)' : 'var(--violet-deep)';
  }
  function formData(form) {
    return Object.fromEntries(new FormData(form).entries());
  }
  function setBusy(form, busy) {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    button.disabled = busy;
    button.setAttribute('aria-busy', String(busy));
  }

  async function loadProfile() {
    const session = await request('/session');
    if (!session.user) {
      location.href = 'index.html';
      return;
    }
    const result = await request('/me/profile');
    const p = result.profile;
    $('#display-name').value = p.name || '';
    $('#artist-handle').value = '@' + (p.handle || '');
    $('#age-range').value = p.ageRange || '';
    $('#location').value = p.location || '';
    $('#bio').value = p.bio || '';
    $('#contact-link').value = p.contactLink || '';
    $('#account-email').value = p.email || '';
    status.textContent = 'Signed in as ' + p.email;
  }

  $('#profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    feedback('profile-feedback', '');
    setBusy(form, true);
    try {
      await request('/me/profile', 'PATCH', formData(form));
      feedback('profile-feedback', 'Your profile has been saved.');
      status.textContent = 'Your profile details have been updated.';
    } catch (error) {
      feedback('profile-feedback', error.message, true);
    } finally { setBusy(form, false); }
  });

  $('#email-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = formData(form);
    feedback('email-feedback', '');
    setBusy(form, true);
    try {
      const result = await request('/me/email', 'PATCH', values);
      $('#account-email').value = result.email;
      $('#email-current-password').value = '';
      feedback('email-feedback', 'Your email address has been updated.');
      status.textContent = 'Signed in as ' + result.email;
    } catch (error) {
      feedback('email-feedback', error.message, true);
    } finally { setBusy(form, false); }
  });

  $('#password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = formData(form);
    feedback('password-feedback', '');
    if (values.newPassword !== values.confirmPassword) {
      feedback('password-feedback', 'The new passwords do not match.', true);
      return;
    }
    setBusy(form, true);
    try {
      await request('/me/password', 'PATCH', values);
      form.reset();
      feedback('password-feedback', 'Your password has been changed.');
    } catch (error) {
      feedback('password-feedback', error.message, true);
    } finally { setBusy(form, false); }
  });

  $('#delete-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!window.confirm('Are you sure you want to permanently delete your account? Your profile, artworks and submissions will be removed. This cannot be undone.')) return;
    setBusy(form, true);
    feedback('delete-feedback', '');
    try {
      await request('/me', 'DELETE', formData(form));
      window.alert('Your account has been deleted.');
      location.href = 'index.html';
    } catch (error) {
      feedback('delete-feedback', error.message, true);
      setBusy(form, false);
    }
  });

  loadProfile().catch((error) => {
    status.textContent = error.message;
    if (error.status === 401) location.href = 'index.html';
  });
})();
