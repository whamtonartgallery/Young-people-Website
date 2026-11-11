/* =============================================================================
   COMMON · server/db.js
   -----------------------------------------------------------------------------
   Everything about talking to MySQL:
     • one connection POOL shared by every request (opening a new connection
       per request is slow; a pool keeps a few open and reuses them),
     • migrate(): creates the tables from database/schema.sql on start-up,
     • ensureAdmin(): creates or updates the moderator account from env vars.
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

// Railway's MySQL service exposes MYSQL_URL; other hosts usually call it DATABASE_URL.
const DATABASE_URL = process.env.DATABASE_URL || process.env.MYSQL_URL;
if (!DATABASE_URL) {
  console.error('\n✖ No database configured. Set DATABASE_URL, e.g.\n  DATABASE_URL=mysql://user:password@host:3306/common_gallery\n');
  process.exit(1);
}

/* timezone: 'Z' makes mysql2 treat DATETIME values as UTC, and the SET below
   makes MySQL's own clock (CURRENT_TIMESTAMP) UTC too. So the "calendar month"
   rule always uses UTC, whatever country the server happens to run in. */
const pool = mysql.createPool({
  uri: DATABASE_URL,
  timezone: 'Z',
  connectionLimit: 10,
  waitForConnections: true
});
pool.on('connection', (conn) => { conn.query("SET time_zone = '+00:00'"); });

/** Run database/schema.sql. Safe to repeat: it only uses CREATE ... IF NOT EXISTS / CREATE OR REPLACE. */
async function migrate() {
  let sql = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
  // Hosting providers give you one ready-made database (on Railway it's called
  // "railway"), so skip the file's own CREATE DATABASE / USE lines.
  sql = sql.replace(/^CREATE DATABASE[\s\S]*?;\s*$/m, '').replace(/^USE\s+\w+;\s*$/m, '');
  const conn = await mysql.createConnection({ uri: DATABASE_URL, multipleStatements: true });
  try {
    await conn.query(sql);
  } finally {
    await conn.end();
  }
}

/**
 * Create the moderator account from ADMIN_USERNAME / ADMIN_PASSWORD (if both are set).
 * If it already exists, the password is updated. That's how you change or reset it.
 */
async function ensureAdmin(username, password) {
  if (!username || !password) return;
  if (password.length < 10) {
    console.warn('⚠ ADMIN_PASSWORD is shorter than 10 characters. Choose something stronger.');
  }
  const hash = await bcrypt.hash(password, 12);
  const [rows] = await pool.query('SELECT idAdmin FROM Admin WHERE Username = ?', [username]);
  if (rows.length) {
    await pool.query('UPDATE Admin SET PasswordHash = ? WHERE idAdmin = ?', [hash, rows[0].idAdmin]);
    console.log(`✓ Moderator "${username}" password updated`);
  } else {
    await pool.query('INSERT INTO Admin (Username, PasswordHash) VALUES (?, ?)', [username, hash]);
    console.log(`✓ Moderator "${username}" created`);
  }
}

module.exports = { pool, migrate, ensureAdmin };
