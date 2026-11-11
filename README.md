# COMMON: a community art gallery

An open, monthly exhibition. Anyone can browse. Signed-in artists can hang **one work per calendar month**, and a moderator reviews every work before it goes live.

The front end is plain HTML, CSS and vanilla JavaScript (no frameworks, no build step). A small Node.js + MySQL backend makes it a real, hostable site.

**To put it online, follow [DEPLOY.md](DEPLOY.md)** (step by step, about 30 minutes).

## Two ways it runs

The site picks its mode automatically when it loads (see `ready()` in `js/data.js`):

| | **Live mode** (`npm start`, or hosted) | **Offline demo** (open `index.html`, or `python3 -m http.server`) |
|---|---|---|
| Data | MySQL, through the API in `server/server.js` | `localStorage` in your browser |
| Accounts | Real (passwords hashed with bcrypt, secure cookies) | Pretend (anyone with dev tools can change them) |
| Monthly rule | Enforced by the server **and** a MySQL unique index | Enforced in the browser only |
| Moderator login | `ADMIN_USERNAME` / `ADMIN_PASSWORD` you choose | `moderator` / `review-demo` |
| Demo controls (press **D**) | Only the link to the review queue | Approve/reject my work, jump to next month, reset |
| Demo artist account | none | `demo@common.art` / `gallery123` |

The site detects live mode by sending a `HEAD` request for the current page and looking for an `X-Common-Api` header, which only `server/server.js` adds.

## Run it

**Offline demo (nothing to install):** open `index.html`, or:

```bash
python3 -m http.server 8000
```

**Live mode on your computer** (needs Node.js 20.6+ and a MySQL server):

```bash
npm install
cp .env.example .env
npm run dev
```

Before running `npm run dev`, edit `.env` with your MySQL details. Then open <http://localhost:3000>. Tables are created automatically on start-up.

## Files

```
index.html          the public exhibition + all dialogs
moderator.html      the review queue
css/styles.css      every style, in numbered sections (colours are tokens at the top)
js/data.js          the ONLY place the front end gets or saves data (live + offline modes)
js/app.js           gallery, filters, detail view, sign-in, submission flow, demo panel
js/moderator.js     review queue logic
assets/             logo, paper grain, and the original SVG artworks in assets/art/
server/server.js    Express app: serves the site + the /api routes, enforces the rules
server/db.js        MySQL connection pool, auto-migration, moderator account set-up
database/schema.sql the database (based on Trial_project_sql.mwb), with comments on every change
package.json        Node dependencies and start scripts
.env.example        the settings the server needs (copy to .env locally)
DEPLOY.md           how to host it on Railway, step by step
```

All seven artworks in `assets/art/` are original SVGs drawn for this project.

## The rules, and where they're enforced

- **Browsing is open.** `GET /api/works` needs no login and returns **approved works only**.
- **One submission per calendar month (UTC).** The server checks it before saving. MySQL also guarantees it with a unique index on `(idArtist, ActiveMonth)`, where `ActiveMonth` is a generated column that holds the month for pending or approved works and `NULL` for rejected ones. Even two requests in the same millisecond can't get around it.
- **New work is private.** It starts as `pending` and stays out of the public list until a moderator approves it.
- **Statuses:** `pending → approved` (published) or `pending → rejected`. A rejection must include a reason, which a database `CHECK` constraint enforces, and the artist reads it in *My submission*.
- **Decision: a rejected work frees the month's slot**, so artists can fix something like thin alt text and resend.
- **Only moderators** can list pending works or approve and reject them. That's checked on every `/api/admin/*` request, and each review records which moderator made it and when.

## Security notes

- Passwords are hashed with bcrypt (12 rounds). Logins are limited to 10 attempts per 15 minutes per IP.
- Sessions are signed tokens in `httpOnly`, `sameSite=lax` cookies, and `secure` in production. State-changing requests must be JSON, which blocks cross-site form posts.
- Uploaded images are checked by their actual file bytes (JPEG, PNG or WebP only, 4 MB max). They're saved under random names and served with `nosniff`.
- The server serves only the site's folders, never `server/`, `database/` or `.env`.
- Everything users type is escaped before it goes into HTML, to prevent XSS.

**Still to add as it grows:** email verification and password reset, emailing artists when a review finishes, a way to report or unpublish work, and object storage (S3, R2 or Cloudinary) instead of a disk volume if you run more than one server.

## Accessibility notes

- Semantic landmarks, a skip link, and one focusable control per artwork card.
- Every artwork has alt text. For community works it comes from the submitter's required image description.
- Dialogs use native `<dialog>` + `showModal()`. Focus stays inside them, Esc closes them, and focus returns to the button that opened them.
- Form errors appear in a summary with `role="alert"` and next to each field. Each one clears as you fix it.
- Colours meet WCAG AA: the purple `#6A0DAD` has a 9.2:1 contrast ratio against white. Every control has a visible focus ring.
- `prefers-reduced-motion` turns off tilts, the scroll reveal, the card-to-detail zoom and the custom cursor.
- Layout works down to 360px wide, and dialogs go full screen on phones.
