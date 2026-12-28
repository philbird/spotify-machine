import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, assert, beforeEach, test } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-test-'));
const file = path.join(dir, 'spotify.db');
process.env.SPOTIFY_CLIENT_ID = 'x';
process.env.SPOTIFY_CLIENT_SECRET = 'x';
process.env.DATABASE_PATH = file;

// A database from before albums were kept: the tracks table has no album_id.
const old = new Database(file);
old.exec(`CREATE TABLE tracks (id TEXT PRIMARY KEY, name TEXT NOT NULL, artist_names TEXT NOT NULL, album TEXT,
  duration_ms INTEGER, isrc TEXT, explicit INTEGER, popularity INTEGER, preview_url TEXT, spotify_uri TEXT);
  INSERT INTO tracks (id, name, artist_names, album) VALUES ('inpl','In Playlist','["A"]','PL LP'),('old1','Old One','["A"]','LP'),('gone','Gone','["B"]','Lost');`);
old.close();

const { db, closeDb } = await import('../src/db/index.js');
const { startFullSyncJob } = await import('../src/sync/fullSyncJob.js');

async function runFullSync() {
  const job = startFullSyncJob();
  if (!job.started) throw new Error('a sync is already running');
  return { stats: await job.completion };
}

db().prepare(`INSERT INTO oauth_tokens (id, access_token, refresh_token, expires_at) VALUES (1,'t','r','2999-01-01T00:00:00Z')`).run();

const album = (id: string, name: string, type = 'album', total = 10) => ({ id, name, artists: [{ id: 'x', name: 'A' }], album_type: type, total_tracks: total, release_date: '1999-05' });
const track = (id: string, al: unknown) => ({ id, name: id, artists: [{ id: 'x', name: 'A' }], album: al, duration_ms: 1, explicit: false, preview_url: null, uri: `spotify:track:${id}` });

let saved: unknown[] = [];
let savedStatus = 200;
let tracksStatus = 200;
let lookups: string[] = [];
const playlist = { id: 'p1', name: 'P', description: null, public: true, collaborative: false, snapshot_id: 'same', owner: { id: 'me', display_name: 'me' }, tracks: { total: 1 } };
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const p = url.pathname.replace('/v1', '');
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (p === '/me') return json({ id: 'me', display_name: 'me' });
  if (p === '/me/playlists') return json({ items: [playlist], next: null });
  if (p === '/playlists/p1/items') return json({ items: [{ added_at: '2026-01-01', added_by: null, is_local: false, item: track('inpl', album('al3', 'PL LP')) }], next: null });
  if (p === '/me/tracks') return json({ items: [{ added_at: '2026-01-01', track: track('liked1', album('al1', 'Liked LP')) }], next: null });
  if (p === '/me/albums') return json(savedStatus === 200 ? { items: saved, next: null } : {}, savedStatus);
  if (p === '/tracks') {
    const ids = url.searchParams.get('ids')!.split(',');
    lookups.push(...ids);
    if (tracksStatus === 429) return new Response('{}', { status: 429, headers: { 'retry-after': '85940' } });
    return json({ tracks: ids.map((id) => (id === 'gone' ? null : track('relinked', album('al2', 'LP', 'compilation', 24)))) }, tracksStatus);
  }
  throw new Error(`unexpected ${url}`);
}) as typeof fetch;

beforeEach(() => { savedStatus = 200; tracksStatus = 200; });
afterAll(() => { closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

const one = (sql: string) => db().prepare(sql).get() as Record<string, unknown>;

// An unchanged playlist already in the database, from before details were kept.
db().prepare(`INSERT INTO playlists (id, name, snapshot_id) VALUES ('p1','P','same')`).run();
db().prepare(`INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES ('p1','inpl',0)`).run();

test('a used-up quota does not fail the sync and is picked up next time', async () => {
  tracksStatus = 429;
  const started = Date.now();
  const { stats } = await runFullSync();
  assert.ok(Date.now() - started < 1000, 'gave up at once instead of retrying');
  // The unchanged playlist was re-read, so its track isn't looked up by id.
  assert.strictEqual(stats.albumDetailsFilled, 1);
  assert.strictEqual(one(`SELECT album_id FROM tracks WHERE id='inpl'`).album_id, 'al3');
  assert.ok(!lookups.includes('inpl'));
  assert.strictEqual(one(`SELECT status FROM sync_runs ORDER BY id DESC`).status, 'ok');
});

test('old databases gain album details, for new and existing tracks', async () => {
  const { stats } = await runFullSync();
  assert.strictEqual(stats.albumDetailsFilled, 1);
  assert.strictEqual(one(`SELECT album_id FROM tracks WHERE id='liked1'`).album_id, 'al1');
  // Filled in under our id even though Spotify answered with another one.
  assert.strictEqual(one(`SELECT album_id FROM tracks WHERE id='old1'`).album_id, 'al2');
  assert.strictEqual(one(`SELECT album_id FROM tracks WHERE id='gone'`).album_id, null);
  assert.deepEqual(one(`SELECT album_type, total_tracks, release_date FROM albums WHERE id='al2'`), { album_type: 'compilation', total_tracks: 24, release_date: '1999-05' });
});

test('saved albums are mirrored and logged; a refusal keeps what was there', async () => {
  saved = [{ added_at: '2026-02-01', album: album('s1', 'Saved One') }, { added_at: '2026-02-02', album: album('s2', 'Saved Two') }];
  assert.strictEqual((await runFullSync()).stats.savedAlbumsAdded, 2);
  saved = [saved[0]];
  const { stats } = await runFullSync();
  assert.deepEqual([stats.savedAlbums, stats.savedAlbumsAdded, stats.savedAlbumsRemoved], [1, 0, 1]);
  assert.strictEqual(one(`SELECT COUNT(*) AS n FROM changelog WHERE event_type='album_unsaved'`).n, 1);
  savedStatus = 403;
  await runFullSync();
  assert.strictEqual(one(`SELECT COUNT(*) AS n FROM saved_albums`).n, 1);
});
