# Putting COMMON online (with a real MySQL database)

This guide takes you from the zip file to a public website with a real database, step by step. It takes about 30–40 minutes the first time. You don't need to install anything on your computer.

**What you'll end up with**

```
Anyone's phone or laptop
        │  https://your-site.up.railway.app
        ▼
┌────────────────────── Railway ───────────────────────┐
│  Web service (Node.js)          MySQL database       │
│  server/server.js  ───────────► your 4 tables        │
│  serves the site + /api         (Artist, Artwork,    │
│        │                         Submission, Admin)  │
│        ▼                                             │
│  Volume /data/uploads  (uploaded images live here)   │
└──────────────────────────────────────────────────────┘
```

**Cost:** Railway's Hobby plan is about **$5 a month** (it includes $5 of usage, which is enough for a small site). New accounts get a free trial. Check [railway.com/pricing](https://railway.com/pricing) for current prices.

---

## Step 1: Put the code on GitHub (about 5 minutes)

1. Unzip `common-gallery.zip` on your computer. You'll get a folder called `common-gallery`.
2. Go to [github.com](https://github.com) and sign up or sign in.
3. Go to [github.com/new](https://github.com/new).
   - **Repository name:** `common-gallery`
   - Choose **Private** (recommended) or Public.
   - Leave every other option unticked.
   - Click **Create repository**.
4. On the next page, click the link **"uploading an existing file"**.
5. Open your `common-gallery` folder, select **everything inside it** (`index.html`, `package.json`, the `server`, `js`, `css`, `assets` and `database` folders, and so on), and drag it all into the GitHub page.
   > ⚠ Drag the *contents* of the folder, not the folder itself. `package.json` must end up at the top level of the repository, not inside a `common-gallery/` subfolder.
6. Scroll down and click **Commit changes**.

Check: your repository's main page should list `package.json`, `index.html`, `server/` and the other files at the top level.

---

## Step 2: Create the Railway project (about 5 minutes)

1. Go to [railway.com](https://railway.com) and click **Login**, then **Login with GitHub**. Allow access when GitHub asks.
2. Click **New Project**, then **Deploy from GitHub repo**.
   - If Railway asks, click **Configure GitHub App** and give it access to the `common-gallery` repository.
3. Choose **common-gallery**. Railway starts building straight away.
   > The first deploy will **crash**, and that's expected: there's no database yet. You'll see "No database configured" in the logs. Steps 3 and 4 fix it.

---

## Step 3: Add the MySQL database (about 2 minutes)

1. In your project (the canvas showing your `common-gallery` box), click **+ Create** (top right; on some screens it says **+ New**).
2. Choose **Database**, then **MySQL**.
3. Wait until the new **MySQL** box shows as running (about a minute).

You do **not** need to create any tables yourself. The server reads `database/schema.sql` and creates them automatically the first time it starts.

---

## Step 4: Set the variables (about 5 minutes)

1. Click your **common-gallery** box (the web service, not MySQL), then open the **Variables** tab.
2. Click **+ New Variable** and add each of these (name on the left, value on the right):

| Name | Value |
|---|---|
| `DATABASE_URL` | `${{MySQL.MYSQL_URL}}` |
| `SESSION_SECRET` | a long random string (see below) |
| `ADMIN_USERNAME` | the moderator username you want, e.g. `moderator` |
| `ADMIN_PASSWORD` | a strong password, 12+ characters |
| `UPLOAD_DIR` | `/data/uploads` |
| `NODE_ENV` | `production` |

- **`DATABASE_URL`:** type it exactly as shown, including `${{ }}`. This "reference variable" tells Railway to fill in your MySQL connection details automatically. If your database box has a different name than `MySQL`, use that name instead.
- **`SESSION_SECRET`:** this signs the login cookies. To make one, open any web page, press **F12** (or right-click → **Inspect**), click the **Console** tab, paste this and press Enter:
  ```js
  crypto.randomUUID() + crypto.randomUUID()
  ```
  Copy the long result (without the quotes) and use it as the value. Never share it.
- **`ADMIN_USERNAME` / `ADMIN_PASSWORD`:** this is how you'll sign in to the review queue. To change the password later, change this variable and the server updates it on its next start.

3. Click **Deploy** (or **Apply changes**) when Railway shows the banner at the top.

---

## Step 5: Add a volume for uploaded images (about 2 minutes)

Without this, uploaded artwork would be **deleted every time you redeploy**.

1. On the project canvas, **right-click an empty area**, or press **Ctrl+K** (Windows) / **⌘K** (Mac) to open the command menu. Choose **Volume** (or "Create volume").
2. When asked which service to attach it to, choose **common-gallery**.
3. Set **Mount path** to:
   ```
   /data
   ```
4. Deploy when Railway asks.

---

## Step 6: Get your public web address (about 1 minute)

1. Click the **common-gallery** box, then **Settings**.
2. Scroll to **Networking** and click **Generate Domain**.
3. You'll get an address like `https://common-gallery-production-1234.up.railway.app`.

Check that it worked: click the **Deployments** tab, open the latest deployment, then **View logs**. You should see:

```
✓ Database tables ready
✓ Moderator "moderator" created
✓ COMMON is running on http://localhost:8080
```

(Railway picks its own port. That's fine.)

---

## Step 7: Test the whole flow (about 5 minutes)

1. Open your new address on your phone or computer.
2. Click **Share your work ↑**, then **Create an account**, and submit an artwork.
3. In another tab, open `https://YOUR-ADDRESS/moderator.html`, sign in with your `ADMIN_USERNAME` and `ADMIN_PASSWORD`, and click **Approve & publish**.
4. Go back to the first tab. Within 30 seconds, or straight away when you switch back to it, you'll see the "A new voice joins the exhibition" moment, and your work is on the wall for everyone.

**You're live.** 🎉

---

## Making changes later

Edit the files, then upload them to GitHub again (repository → **Add file** → **Upload files**, then commit). Railway notices the change and redeploys automatically in about a minute. The database and uploaded images are kept.

## If something goes wrong

Open the service's **Deployments → View logs** and look for a line starting with `✖`:

| Log message | Fix |
|---|---|
| `No database configured` | `DATABASE_URL` is missing or misspelled (Step 4). |
| `Set SESSION_SECRET to a long random string` | `SESSION_SECRET` is missing or shorter than 32 characters. |
| `Could not start: connect ECONNREFUSED` / `Access denied` | The MySQL service isn't running yet, or `DATABASE_URL` points to the wrong service name. Wait a minute and click **Redeploy**. |
| Site loads but uploads vanish after a deploy | The volume isn't attached, or `UPLOAD_DIR` isn't `/data/uploads` (Step 5). |
| "Moderators only" when approving | Sign in again at `/moderator.html`. |

## Optional: a custom domain

In **Settings → Networking → Custom Domain**, enter a domain you own (e.g. `common.art`) and add the DNS record Railway shows you at your domain registrar.

## Optional: run it on your own computer first

You need [Node.js](https://nodejs.org) 20.6 or newer and a MySQL server (for example [MySQL Community Server](https://dev.mysql.com/downloads/mysql/)).

```bash
cd common-gallery
npm install
cp .env.example .env      # then edit .env with your MySQL details
npm run dev
```

Open <http://localhost:3000>.

> Opening `index.html` directly, or using `python3 -m http.server`, still runs the **offline demo** (localStorage, with demo controls). The site switches to the real database automatically when it's served by `server/server.js`.
