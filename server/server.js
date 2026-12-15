/* =============================================================================
   COMMON · server/server.js
   -----------------------------------------------------------------------------
   One small Express app that does two jobs:
     1. serves the website (index.html, moderator.html, css/, js/, assets/)
     2. provides the API under /api/... that js/data.js talks to

   Where the rules are enforced (and why here, not in the browser):
     • passwords are hashed with bcrypt, never stored as typed
     • who you are comes from a signed, httpOnly cookie that page scripts
       can't read or forge
     • the "one work per calendar month" rule is checked here AND by a
       UNIQUE index in MySQL (see database/schema.sql)
     • only moderators can list pending work or approve and reject it
     • the public list only ever contains APPROVED works
   ========================================================================== */
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, migrate, ensureAdmin } = require('./db');
const {
  uploadPrivateImage,
  getPrivateImageUrl,
  makeImagePublic,
  deleteImage
} = require('./storage');

/* ---------------------------------------------------------------- Settings
   All configuration comes from environment variables, so the same code runs
   on your laptop and on the host without edits. See .env.example.          */
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const SECRET = process.env.SESSION_SECRET || (IS_PROD ? '' : 'dev-only-secret-not-for-production');
if (!SECRET || (IS_PROD && SECRET.length < 32)) {
  console.error('\n✖ Set SESSION_SECRET to a long random string (32+ characters).\n');
  process.exit(1);
}
// Uploaded images are written here. On Railway, point this at a mounted volume
// (e.g. /data/uploads) or the files disappear on every redeploy.
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(ROOT, 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Must match the list in js/data.js.
const MEDIUMS = ['Illustration', 'Graphic art', 'Digital painting', 'Digital art', 'Generative art',
  'Painting', 'Photography', '3D', 'Mixed media / collage'];
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9._]{0,22}[a-z0-9])?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // after the browser's compression, real images are ~0.2–1 MB

const app = express();
app.set('trust proxy', 1);          // hosts like Railway sit behind a proxy; needed for secure cookies
app.disable('x-powered-by');
app.use(express.json({ limit: '7mb' })); // base64 makes the image ~33% bigger than the file
app.use(cookieParser());

// A few protective HTTP headers.
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',     // browsers must trust our Content-Type
    'X-Frame-Options': 'DENY',               // nobody can put the site in an <iframe> (clickjacking)
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Common-Api': '1'                      // tells js/data.js "the real server is here"
  });
  next();
});

/* ---------------------------------------------------------------- Helpers */

/** Wrap async route handlers so a thrown error reaches the error handler below. */
const handle = (fn) => (req, res, next) => fn(req, res, next).catch(next);

/** Send an error the front end can show next to the right form field. */
function fail(res, status, error, field) {
  return res.status(status).json(field ? { error, field } : { error });
}

/* The calendar month, in UTC, as "2026-11". */
const monthKey = (d) => d.toISOString().slice(0, 7);
const nextMonthStart = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));

/* Very small in-memory rate limiter for logins: 10 attempts per 15 minutes per IP.
   (With several server instances you'd keep these counts in Redis instead.) */
const attempts = new Map();
function rateLimited(req) {
  const key = req.ip + ':' + req.path;
  const now = Date.now();
  const entry = attempts.get(key) || { count: 0, reset: now + 15 * 60 * 1000 };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + 15 * 60 * 1000; }
  entry.count++;
  attempts.set(key, entry);
  return entry.count > 10;
}

/* ---------------------------------------------------------------- Sessions
   After logging in we give the browser a cookie with a signed token (a JWT).
   httpOnly → page JavaScript can't read it, so injected scripts can't steal it.
   sameSite=lax → other websites can't make the browser send it with their POSTs.
   secure → only sent over HTTPS (in production).                            */
const ARTIST_COOKIE = 'common_artist';
const ADMIN_COOKIE = 'common_admin';

function setSession(res, name, payload) {
  const token = jwt.sign(payload, SECRET, { expiresIn: '30d' });
  res.cookie(name, token, { httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: 30 * 24 * 3600 * 1000, path: '/' });
}
function readSession(req, name) {
  try { return jwt.verify(req.cookies[name], SECRET); } catch (e) { return null; }
}
function clearSession(res, name) {
  res.clearCookie(name, { httpOnly: true, sameSite: 'lax', secure: IS_PROD, path: '/' });
}

function requireArtist(req, res, next) {
  const s = readSession(req, ARTIST_COOKIE);
  if (!s || !s.artistId) return fail(res, 401, 'Please sign in again.');
  req.artistId = s.artistId;
  next();
}
function requireAdmin(req, res, next) {
  const s = readSession(req, ADMIN_COOKIE);
  if (!s || !s.adminId) return fail(res, 401, 'Moderators only. Please sign in.');
  req.adminId = s.adminId;
  next();
}

/* Extra CSRF protection: state-changing API calls must send JSON. A plain HTML
   form on another website can't send Content-Type: application/json. */
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && !req.is('application/json')) return fail(res, 415, 'Requests must be JSON.');
  next();
});

/* One query used everywhere a submission is returned, so every screen gets the same fields. */
const SUBMISSION_SELECT = `
  SELECT s.idSubmission, s.idArtist, ar.Handle, a.Title, a.Description, a.AltText, a.Medium,
         a.ImageURL, a.ImageWidth, a.ImageHeight, s.Status, s.SubmissionDate, s.SubmissionMonth,
         s.ReviewDate, s.Reason, s.ArtistNotified
  FROM Submission s
  JOIN Artwork a  ON a.idArtwork = s.idArtwork
  JOIN Artist  ar ON ar.idArtist = s.idArtist`;

function toJSON(r) {
  return {
    id: r.idSubmission,
    artistId: r.idArtist,
    handle: r.Handle,
    title: r.Title,
    description: r.Description,
    alt: r.AltText,
    medium: r.Medium,
    imageUrl: r.ImageURL,
    width: r.ImageWidth,
    height: r.ImageHeight,
    status: r.Status,
    submittedAt: r.SubmissionDate ? r.SubmissionDate.toISOString() : null,
    monthKey: r.SubmissionMonth,
    reviewedAt: r.ReviewDate ? r.ReviewDate.toISOString() : null,
    reason: r.Reason,
    notified: !!r.ArtistNotified
  };
}

/* ======================================================================== API */

// Lets the front end detect "I'm being served by the real server".
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'common' }));

// Who am I, and what month is it (according to the server, the only clock that counts)?
app.get('/api/session', handle(async (req, res) => {
  const now = new Date();
  let user = null;
  const s = readSession(req, ARTIST_COOKIE);
  if (s && s.artistId) {
    const [rows] = await pool.query('SELECT idArtist, Email, Handle FROM Artist WHERE idArtist = ?', [s.artistId]);
    if (rows.length) user = { id: rows[0].idArtist, email: rows[0].Email, handle: rows[0].Handle };
    else clearSession(res, ARTIST_COOKIE); // account was deleted
  }
  res.json({
    user,
    isModerator: !!(readSession(req, ADMIN_COOKIE) || {}).adminId,
    monthKey: monthKey(now),
    nextOpens: nextMonthStart(now).toISOString()
  });
}));

app.post('/api/signup', handle(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const handleName = String(req.body.handle || '').trim().replace(/^@/, '').toLowerCase();
  if (!HANDLE_RE.test(handleName)) return fail(res, 400, 'Use 2–24 lowercase letters, numbers, dots or underscores.', 'handle');
  if (!EMAIL_RE.test(email)) return fail(res, 400, 'Enter an email address like name@example.com.', 'email');
  if (password.length < 8) return fail(res, 400, 'Your password needs at least 8 characters.', 'password');

  const hash = await bcrypt.hash(password, 12); // 12 "rounds": slow on purpose, so guessing is slow too
  try {
    const [result] = await pool.query(
      'INSERT INTO Artist (Handle, Name, Email, PasswordHash) VALUES (?, ?, ?, ?)',
      [handleName, handleName, email, hash]);
    setSession(res, ARTIST_COOKIE, { artistId: result.insertId });
    res.status(201).json({ user: { id: result.insertId, email, handle: handleName } });
  } catch (err) {
    // The UNIQUE indexes in the schema catch duplicates for us.
    if (err.code === 'ER_DUP_ENTRY') {
      return /handle/i.test(err.message)
        ? fail(res, 409, 'That name is already on the wall. Try another.', 'handle')
        : fail(res, 409, 'There is already an account with that email. Try signing in instead.', 'email');
    }
    throw err;
  }
}));

app.post('/api/login', handle(async (req, res) => {
  if (rateLimited(req)) return fail(res, 429, 'Too many attempts. Wait 15 minutes and try again.', 'password');
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const [rows] = await pool.query('SELECT idArtist, Email, Handle, PasswordHash FROM Artist WHERE Email = ?', [email]);
  // Same message whether the email or the password is wrong, so attackers can't
  // find out which emails have accounts.
  if (!rows.length || !(await bcrypt.compare(password, rows[0].PasswordHash))) {
    return fail(res, 401, "That email and password don't match. Check them, or create an account.", 'password');
  }
  setSession(res, ARTIST_COOKIE, { artistId: rows[0].idArtist });
  res.json({ user: { id: rows[0].idArtist, email: rows[0].Email, handle: rows[0].Handle } });
}));

app.post('/api/logout', (req, res) => { clearSession(res, ARTIST_COOKIE); res.json({ ok: true }); });


/* ------------------------------------------------------- Account settings */
// Return only the signed-in artist's own profile fields.
app.get('/api/me/profile', requireArtist, handle(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT Name, Handle, Email, AgeRange, Location, Bio, ContactLink FROM Artist WHERE idArtist = ?',
    [req.artistId]);
  if (!rows.length) return fail(res, 404, 'This account could not be found.');
  const a = rows[0];
  res.json({ profile: {
    name: a.Name, handle: a.Handle, email: a.Email,
    ageRange: a.AgeRange || '', location: a.Location || '',
    bio: a.Bio || '', contactLink: a.ContactLink || ''
  }});
}));

// Update display name and optional profile information.
app.patch('/api/me/profile', requireArtist, handle(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const ageRange = String(req.body.ageRange || '').trim();
  const location = String(req.body.location || '').trim();
  const bio = String(req.body.bio || '').trim();
  const contactLink = String(req.body.contactLink || '').trim();

  if (!name || name.length > 100) return fail(res, 400, 'Enter a display name (up to 100 characters).', 'name');
  if (ageRange.length > 20) return fail(res, 400, 'Age range must be 20 characters or fewer.', 'ageRange');
  if (location.length > 100) return fail(res, 400, 'Location must be 100 characters or fewer.', 'location');
  if (bio.length > 2000) return fail(res, 400, 'Bio must be 2,000 characters or fewer.', 'bio');
  if (contactLink.length > 255) return fail(res, 400, 'Contact link must be 255 characters or fewer.', 'contactLink');
  if (contactLink && !/^https?:\/\/\S+$/i.test(contactLink)) {
    return fail(res, 400, 'Enter a full link beginning with https:// or http://.', 'contactLink');
  }

  await pool.query(
    'UPDATE Artist SET Name = ?, AgeRange = ?, Location = ?, Bio = ?, ContactLink = ? WHERE idArtist = ?',
    [name, ageRange || null, location || null, bio || null, contactLink || null, req.artistId]);
  res.json({ ok: true });
}));

// Change email only after checking the current password.
app.patch('/api/me/email', requireArtist, handle(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const currentPassword = String(req.body.currentPassword || '');
  if (!EMAIL_RE.test(email)) return fail(res, 400, 'Enter a valid email address.', 'email');
  if (!currentPassword) return fail(res, 400, 'Enter your current password to change your email.', 'currentPassword');

  const [rows] = await pool.query('SELECT PasswordHash FROM Artist WHERE idArtist = ?', [req.artistId]);
  if (!rows.length || !(await bcrypt.compare(currentPassword, rows[0].PasswordHash))) {
    return fail(res, 401, 'Your current password is incorrect.', 'currentPassword');
  }
  try {
    const [result] = await pool.query('UPDATE Artist SET Email = ? WHERE idArtist = ?', [email, req.artistId]);
    if (!result.affectedRows) return fail(res, 404, 'This account could not be found.');
    res.json({ ok: true, email });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return fail(res, 409, 'An account already uses that email address.', 'email');
    throw err;
  }
}));

// Change password after verifying the current password.
app.patch('/api/me/password', requireArtist, handle(async (req, res) => {
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (!currentPassword) return fail(res, 400, 'Enter your current password.', 'currentPassword');
  if (newPassword.length < 8) return fail(res, 400, 'Your new password must contain at least 8 characters.', 'newPassword');
  if (newPassword.length > 200) return fail(res, 400, 'Your new password is too long.', 'newPassword');

  const [rows] = await pool.query('SELECT PasswordHash FROM Artist WHERE idArtist = ?', [req.artistId]);
  if (!rows.length || !(await bcrypt.compare(currentPassword, rows[0].PasswordHash))) {
    return fail(res, 401, 'Your current password is incorrect.', 'currentPassword');
  }
  const hash = await bcrypt.hash(newPassword, 12);
  await pool.query('UPDATE Artist SET PasswordHash = ? WHERE idArtist = ?', [hash, req.artistId]);
  res.json({ ok: true });
}));

// Permanently delete the signed-in artist. Existing foreign keys cascade to
// their artworks and submissions; the current session cookie is then cleared.
app.delete('/api/me', requireArtist, handle(async (req, res) => {
  const password = String(req.body.password || '');
  if (!password) return fail(res, 400, 'Enter your password to confirm account deletion.', 'password');
  const [rows] = await pool.query('SELECT PasswordHash FROM Artist WHERE idArtist = ?', [req.artistId]);
  if (!rows.length || !(await bcrypt.compare(password, rows[0].PasswordHash))) {
    return fail(res, 401, 'Your password is incorrect.', 'password');
  }
  await pool.query('DELETE FROM Artist WHERE idArtist = ?', [req.artistId]);
  clearSession(res, ARTIST_COOKIE);
  res.json({ ok: true });
}));

// The public exhibition: approved works only.
app.get('/api/works', handle(async (req, res) => {
  const [rows] = await pool.query(`${SUBMISSION_SELECT} WHERE s.Status = 'approved' ORDER BY s.ReviewDate DESC LIMIT 500`);
  // Strip private fields before sending to the public.
  res.json({ works: rows.map(toJSON).map(({ reason, notified, ...pub }) => pub) });
}));

// My own submissions, any status.
app.get('/api/me/submissions', requireArtist, handle(async (req, res) => {
  const [rows] = await pool.query(`${SUBMISSION_SELECT} WHERE s.idArtist = ? ORDER BY s.SubmissionDate DESC`, [req.artistId]);
  res.json({ submissions: rows.map(toJSON) });
}));

/**
 * Decode and check an uploaded image. The browser sends it as a data URL
 * ("data:image/webp;base64,....").
 * We check the actual first bytes of the file ("magic numbers"), not just the
 * label, so a renamed .exe can't sneak in pretending to be a picture.
 */
function decodeImage(dataUrl) {
  const m = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
  const isPng = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp = buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const ext = isWebp ? 'webp' : isJpg ? 'jpg' : isPng ? 'png' : null;
  return ext ? { buf, ext } : null;
}

app.post('/api/submissions', requireArtist, handle(async (req, res) => {
  const b = req.body;
  const title = String(b.title || '').trim();
  const description = String(b.description || '').trim();
  const alt = String(b.alt || '').trim();
  const medium = String(b.medium || '');
  const width = Math.round(Number(b.width)) || null;
  const height = Math.round(Number(b.height)) || null;

  // Validate again on the server: never trust what the browser says.
  if (!title || title.length > 150) return fail(res, 400, 'Give your artwork a title (up to 150 characters).', 'title');
  if (alt.length < 10 || alt.length > 300) return fail(res, 400, 'Describe the image in 10–300 characters.', 'alt');
  if (description.length > 2000) return fail(res, 400, 'The description is too long.', 'description');
  if (!MEDIUMS.includes(medium)) return fail(res, 400, 'Choose a medium from the list.', 'medium');
  if (b.owns !== true) return fail(res, 400, 'Confirm that you created this work and can share it.', 'owns');
  const image = decodeImage(b.image);
  if (!image) return fail(res, 400, 'Upload a JPG, PNG or WebP image under 4 MB.', 'image');

  // Friendly early check of the monthly rule (the database enforces it too, below).
  const now = new Date();
  const [used] = await pool.query('SELECT 1 FROM Submission WHERE idArtist = ? AND ActiveMonth = ? LIMIT 1', [req.artistId, monthKey(now)]);
  if (used.length) return fail(res, 409, 'You have already used this month’s slot.');

  // Random file name: unguessable, and it can never clash with or overwrite another file.
  const fileName = crypto.randomBytes(16).toString('hex') + '.' + image.ext;
  const filePath = path.join(UPLOAD_DIR, fileName);
  await fs.promises.writeFile(filePath, image.buf);

  // A transaction: both rows are saved, or neither is.
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [art] = await conn.query(
      `INSERT INTO Artwork (idArtist, Title, Description, AltText, Medium, ImageURL, ImageWidth, ImageHeight, DateCreated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_DATE())`,
      [req.artistId, title, description || null, alt, medium, '/uploads/' + fileName, width, height]);
    const [sub] = await conn.query('INSERT INTO Submission (idArtwork, idArtist) VALUES (?, ?)', [art.insertId, req.artistId]);
    await conn.commit();
    const [rows] = await pool.query(`${SUBMISSION_SELECT} WHERE s.idSubmission = ?`, [sub.insertId]);
    res.status(201).json({ submission: toJSON(rows[0]) });
  } catch (err) {
    await conn.rollback();
    await fs.promises.unlink(filePath).catch(() => {});
    // Two submissions at the same moment: the UNIQUE index stops the second one.
    if (err.code === 'ER_DUP_ENTRY') return fail(res, 409, 'You have already used this month’s slot.');
    throw err;
  } finally {
    conn.release();
  }
}));

// The artist has seen the approval celebration or the rejection note.
app.post('/api/me/submissions/:id/seen', requireArtist, handle(async (req, res) => {
  await pool.query('UPDATE Submission SET ArtistNotified = 1 WHERE idSubmission = ? AND idArtist = ?', [Number(req.params.id), req.artistId]);
  res.json({ ok: true });
}));

/* ------------------------------------------------------------- Moderation */
app.post('/api/admin/login', handle(async (req, res) => {
  if (rateLimited(req)) return fail(res, 429, 'Too many attempts. Wait 15 minutes and try again.', 'password');
  const username = String(req.body.username || '').trim();
  const [rows] = await pool.query('SELECT idAdmin, PasswordHash FROM Admin WHERE Username = ?', [username]);
  if (!rows.length || !(await bcrypt.compare(String(req.body.password || ''), rows[0].PasswordHash))) {
    return fail(res, 401, 'Those details don’t match a moderator account.', 'password');
  }
  setSession(res, ADMIN_COOKIE, { adminId: rows[0].idAdmin });
  res.json({ ok: true });
}));

app.post('/api/admin/logout', (req, res) => { clearSession(res, ADMIN_COOKIE); res.json({ ok: true }); });

app.get('/api/admin/submissions', requireAdmin, handle(async (req, res) => {
  const [rows] = await pool.query(`${SUBMISSION_SELECT} ORDER BY s.SubmissionDate DESC LIMIT 1000`);
  res.json({ submissions: rows.map(toJSON) });
}));

app.post('/api/admin/submissions/:id/approve', requireAdmin, handle(async (req, res) => {
  // "AND Status = 'pending'" stops two moderators reviewing the same work twice.
  const [r] = await pool.query(
    `UPDATE Submission SET Status = 'approved', idAdmin = ?, ReviewDate = UTC_TIMESTAMP(), Reason = NULL, ArtistNotified = 0
     WHERE idSubmission = ? AND Status = 'pending'`, [req.adminId, Number(req.params.id)]);
  if (!r.affectedRows) return fail(res, 409, 'This work was already reviewed.');
  res.json({ ok: true });
}));

app.post('/api/admin/submissions/:id/reject', requireAdmin, handle(async (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (reason.length < 10 || reason.length > 1000) return fail(res, 400, 'Write a short reason (10+ characters) so the artist knows what to change.', 'reason');
  const [r] = await pool.query(
    `UPDATE Submission SET Status = 'rejected', idAdmin = ?, ReviewDate = UTC_TIMESTAMP(), Reason = ?, ArtistNotified = 0
     WHERE idSubmission = ? AND Status = 'pending'`, [req.adminId, reason, Number(req.params.id)]);
  if (!r.affectedRows) return fail(res, 409, 'This work was already reviewed.');
  res.json({ ok: true });
}));

app.use('/api', (req, res) => fail(res, 404, 'Unknown API route.'));

/* ------------------------------------------------------------ The website
   We serve only the folders the site needs, NOT the whole project folder:
   otherwise anyone could download server/ or a stray .env file.          */
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true, index: false }));
for (const dir of ['css', 'js', 'assets']) {
  app.use('/' + dir, express.static(path.join(ROOT, dir), { maxAge: IS_PROD ? '1h' : 0, index: false }));
}
app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.get('/moderator.html', (req, res) => res.sendFile(path.join(ROOT, 'moderator.html')));
app.get('/account-settings.html', (req, res) => res.sendFile(path.join(ROOT, 'account-settings.html')));
app.use((req, res) => res.status(404).send('Not found'));

// Last resort: log the real error, but don't leak details to visitors.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return fail(res, 413, 'That image is too large. Try a smaller one.', 'image');
  console.error(err);
  fail(res, 500, 'Something went wrong on our side. Please try again.');
});

/* ---------------------------------------------------------------- Start */
(async () => {
  if (process.env.AUTO_MIGRATE !== 'false') {
    await migrate();
    console.log('✓ Database tables ready');
  }
  await ensureAdmin(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD);
  app.listen(PORT, () => console.log(`✓ COMMON is running on http://localhost:${PORT}`));
})().catch((err) => {
  console.error('✖ Could not start:', err.message);
  process.exit(1);
});
