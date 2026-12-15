-- =============================================================================
-- COMMON · database schema (MySQL 8+)
-- -----------------------------------------------------------------------------
-- Based on your MySQL Workbench model (Trial_project_sql.mwb): the same four
-- tables, Artist, Artwork, Submission and Admin, with a few changes so the
-- database itself can enforce the site's rules. Every change is marked:
--   NEW      a column the website needs that the model didn't have
--   CHANGED  a column whose type or rule was adjusted, with the reason
--
-- Run it with:  mysql -u <user> -p < schema.sql
-- =============================================================================

CREATE DATABASE IF NOT EXISTS common_gallery
  CHARACTER SET utf8mb4            -- utf8mb4 = full Unicode, including emoji
  COLLATE utf8mb4_unicode_ci;
USE common_gallery;

-- -----------------------------------------------------------------------------
-- Artist: anyone who signs up to submit work
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Artist (
  idArtist      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  Handle        VARCHAR(24)  NOT NULL,   -- NEW: the public credit, e.g. "alex.draws" (shown as @alex.draws)
  Name          VARCHAR(100) NOT NULL,
  AgeRange      VARCHAR(20)  NULL,
  Location      VARCHAR(100) NULL,
  Bio           TEXT         NULL,
  ContactLink   VARCHAR(255) NULL,       -- CHANGED: 225 -> 255 (looked like a typo)
  Email         VARCHAR(255) NOT NULL,   -- CHANGED: 225 -> 255
  PasswordHash  VARCHAR(255) NOT NULL,   -- CHANGED: 225 -> 255. Store a bcrypt/argon2 hash, never the password
  CreatedAt     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,  -- NEW
  PRIMARY KEY (idArtist),
  UNIQUE KEY uq_artist_email  (Email),   -- was "Login_UNIQUE"
  UNIQUE KEY uq_artist_handle (Handle)   -- NEW: two artists can't share a handle
  -- CHANGED: removed "idArtist_UNIQUE". A primary key is already unique,
  -- so a second unique index on it only slows down writes.
) ENGINE = InnoDB;

-- -----------------------------------------------------------------------------
-- Admin: moderators who review submissions
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Admin (
  idAdmin       INT UNSIGNED NOT NULL AUTO_INCREMENT,
  Username      VARCHAR(100) NOT NULL,
  PasswordHash  VARCHAR(255) NOT NULL,   -- CHANGED: 225 -> 255
  CreatedAt     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,  -- NEW
  PRIMARY KEY (idAdmin),
  UNIQUE KEY uq_admin_username (Username)
) ENGINE = InnoDB;

-- -----------------------------------------------------------------------------
-- Artwork: the piece itself (image + exhibition label)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Artwork (
  idArtwork     INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  idArtist      INT UNSIGNED  NOT NULL,  -- CHANGED: was nullable. Every artwork must belong to someone
  Title         VARCHAR(150)  NOT NULL,
  Description   TEXT          NULL,
  AltText       VARCHAR(300)  NOT NULL,  -- NEW: image description for screen readers (required on the site)
  Medium        VARCHAR(40)   NOT NULL,  -- NEW: drives the filter pills (Illustration, Painting, ...)
  ImageURL           VARCHAR(2048) NOT NULL,
  CloudinaryPublicID VARCHAR(255)  NULL,
  ImageFormat        VARCHAR(20)   NULL,
  ImageVisibility    ENUM('private', 'public') NOT NULL DEFAULT 'private',
  ImageWidth         SMALLINT UNSIGNED NULL,
  ImageHeight        SMALLINT UNSIGNED NULL,
  DateCreated        DATE          NULL,
  PRIMARY KEY (idArtwork),
  KEY fk_Artwork_Artist_idx (idArtist),
  -- NEW: lets Submission point at (artwork, artist) together, see below.
  UNIQUE KEY uq_artwork_artist (idArtwork, idArtist),
  CONSTRAINT fk_Artwork_Artist
    FOREIGN KEY (idArtist) REFERENCES Artist (idArtist)
    ON DELETE CASCADE                    -- deleting an artist removes their artworks
) ENGINE = InnoDB;

-- -----------------------------------------------------------------------------
-- Submission: one attempt to hang an artwork in a given month
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS Submission (
  idSubmission    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  idArtwork       INT UNSIGNED NOT NULL,
  idArtist        INT UNSIGNED NOT NULL,  -- NEW: copied from the artwork so the monthly rule can be a unique index
  SubmissionDate  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Status          ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
                                          -- CHANGED: VARCHAR(20) -> ENUM, so typos like 'aproved' are impossible
  idAdmin         INT UNSIGNED NULL,      -- who reviewed it (NULL while pending)
  ReviewDate      DATETIME     NULL,      -- CHANGED: was NOT NULL, but a pending work hasn't been reviewed yet
  Reason          TEXT         NULL,      -- rejection reason shown to the artist
  ArtistNotified  TINYINT(1)   NOT NULL DEFAULT 0,  -- NEW: has the artist seen the approval/rejection?

  -- NEW: the calendar month, worked out from the submission date ("2026-11").
  -- Generated by the database, so it can never disagree with SubmissionDate.
  -- NOTE: it uses the database server's time zone, so keep the server on one
  -- fixed zone (usually UTC) and say so in your rules.
  SubmissionMonth CHAR(7) GENERATED ALWAYS AS
    (CONCAT(YEAR(SubmissionDate), '-', LPAD(MONTH(SubmissionDate), 2, '0'))) STORED,

  -- NEW: THE MONTHLY RULE, enforced by the database itself.
  -- ActiveMonth is the month for pending/approved works and NULL for rejected
  -- ones. A UNIQUE index treats NULLs as distinct, so:
  --   * a second pending/approved submission in the same month -> error
  --   * a rejected submission doesn't count, so the slot is free again
  -- Even a buggy or malicious client can't get around this.
  ActiveMonth CHAR(7) GENERATED ALWAYS AS
    (IF(Status IN ('pending','approved'),
        CONCAT(YEAR(SubmissionDate), '-', LPAD(MONTH(SubmissionDate), 2, '0')),
        NULL)) STORED,               -- same formula as SubmissionMonth, repeated because
                                     -- MariaDB won't let one generated column use another

  PRIMARY KEY (idSubmission),
  UNIQUE KEY uq_one_active_submission_per_month (idArtist, ActiveMonth),
  KEY idx_queue (Status, SubmissionDate),            -- NEW: fast "pending, oldest first" for moderators
  KEY fk_Submission_Admin1_idx (idAdmin),
  KEY fk_Submission_Artwork1_idx (idArtwork, idArtist),

  -- The composite key makes sure Submission.idArtist really owns the artwork.
  CONSTRAINT fk_Submission_Artwork1
    FOREIGN KEY (idArtwork, idArtist) REFERENCES Artwork (idArtwork, idArtist)
    ON DELETE CASCADE,
  CONSTRAINT fk_Submission_Admin1
    FOREIGN KEY (idAdmin) REFERENCES Admin (idAdmin)
    ON DELETE SET NULL,                  -- removing a moderator keeps the history

  -- NEW: a rejection must come with a reason the artist can read.
  CONSTRAINT chk_rejection_has_reason
    CHECK (Status <> 'rejected' OR (Reason IS NOT NULL AND CHAR_LENGTH(TRIM(Reason)) > 0))
) ENGINE = InnoDB;

-- -----------------------------------------------------------------------------
-- The public exhibition as a view: only APPROVED works, newest first.
-- The API can SELECT from this and never accidentally leak a pending work.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW PublicExhibition AS
SELECT
  s.idSubmission, a.idArtwork, a.Title, a.Description, a.AltText, a.Medium,
  a.ImageURL, a.ImageWidth, a.ImageHeight, ar.Handle, s.SubmissionMonth, s.ReviewDate
FROM Submission s
JOIN Artwork a  ON a.idArtwork = s.idArtwork
JOIN Artist  ar ON ar.idArtist = s.idArtist
WHERE s.Status = 'approved'
ORDER BY s.ReviewDate DESC;
