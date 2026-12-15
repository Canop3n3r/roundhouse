import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  idea TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'lobby',
  cumulative_json TEXT NOT NULL DEFAULT '{}',
  match_json TEXT,
  active_game_key TEXT,
  active_title TEXT,
  last_result_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL,
  nickname TEXT NOT NULL,
  color TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  connected INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS players_room ON players(room_code);
CREATE INDEX IF NOT EXISTS players_session ON players(session_hash);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_code TEXT NOT NULL,
  player_id TEXT NOT NULL,
  nickname TEXT NOT NULL,
  color TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_code, id);

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL,
  name TEXT NOT NULL,
  token TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  webhook_url TEXT,
  webhook_secret TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bots_room ON bots(room_code);
CREATE INDEX IF NOT EXISTS bots_hash ON bots(token_hash);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL,
  idea TEXT NOT NULL,
  background INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  timeout_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_room ON jobs(room_code, created_at);

CREATE TABLE IF NOT EXISTS job_bots (
  job_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  submission_id TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, bot_id)
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  room_code TEXT NOT NULL,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  picked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS submissions_room ON submissions(room_code, created_at);

CREATE TABLE IF NOT EXISTS votes (
  submission_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  PRIMARY KEY (submission_id, player_id)
);

CREATE TABLE IF NOT EXISTS library (
  id TEXT PRIMARY KEY,
  room_code TEXT,
  title TEXT NOT NULL,
  html TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  builtin_key TEXT,
  played_at INTEGER,
  play_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS library_room ON library(room_code);
`;

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path === ':memory:') db.exec('PRAGMA journal_mode = MEMORY');
  else db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec(SCHEMA);
  return db;
}
