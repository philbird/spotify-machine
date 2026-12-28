import { db } from '../db/index.js';
import { SpotifyError } from '../spotify/client.js';
import { getPlaylistTracks, getSavedAlbums, getTracksByIds } from '../spotify/fetchers.js';
import type { SpotifyAlbum } from '../spotify/types.js';

export type AlbumSyncStats = {
  savedAlbums: number;
  savedAlbumsAdded: number;
  savedAlbumsRemoved: number;
  albumDetailsFilled: number;
};

const PLAYLIST_PAGE = 100;
const TRACKS_PER_REQUEST = 50;
// Per sync, for filling in details of tracks we already had.
const MAX_PLAYLIST_REQUESTS = 60;
const MAX_TRACK_REQUESTS = 5;

/** Store what Spotify says about an album. Local files have an album without an id; those are skipped. */
export function upsertAlbum(a: SpotifyAlbum | null | undefined): void {
  if (!a?.id || !a.name) return;
  db()
    .prepare(
      `INSERT INTO albums (id, name, artist_names, album_type, total_tracks, release_date)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         artist_names = excluded.artist_names,
         album_type = COALESCE(excluded.album_type, album_type),
         total_tracks = COALESCE(excluded.total_tracks, total_tracks),
         release_date = COALESCE(excluded.release_date, release_date)`
    )
    .run(
      a.id,
      a.name,
      JSON.stringify((a.artists ?? []).map((x) => x.name)),
      a.album_type ?? null,
      a.total_tracks ?? null,
      a.release_date ?? null
    );
}

/** Mirror the albums saved in the user's library, logging what was saved or removed since last time. */
export async function syncSavedAlbums(runId: number): Promise<Omit<AlbumSyncStats, 'albumDetailsFilled'>> {
  const stats = { savedAlbums: 0, savedAlbumsAdded: 0, savedAlbumsRemoved: 0 };
  const seen = new Map<string, { addedAt: string | null; album: SpotifyAlbum }>();
  try {
    for await (const item of getSavedAlbums()) {
      if (item.album?.id && item.album.name) seen.set(item.album.id, { addedAt: item.added_at ?? null, album: item.album });
    }
  } catch (err) {
    // As with playlists Spotify won't show us: keep what we had, don't fail the sync.
    if (err instanceof SpotifyError && (err.status === 403 || err.status === 404)) {
      console.warn(`[sync] skipping saved albums: ${err.status} ${err.body}`);
      return stats;
    }
    throw err;
  }

  const tx = db().transaction(() => {
    const before = new Map(
      (
        db()
          .prepare('SELECT s.album_id AS id, a.name FROM saved_albums s JOIN albums a ON a.id = s.album_id')
          .all() as { id: string; name: string }[]
      ).map((r) => [r.id, r.name])
    );
    const log = db().prepare('INSERT INTO changelog (event_type, details, sync_run_id) VALUES (?, ?, ?)');
    const save = db().prepare(
      `INSERT INTO saved_albums (album_id, added_at) VALUES (?, ?)
       ON CONFLICT(album_id) DO UPDATE SET added_at = excluded.added_at`
    );
    for (const [id, { addedAt, album }] of seen) {
      upsertAlbum(album);
      save.run(id, addedAt);
      if (before.has(id)) continue;
      stats.savedAlbumsAdded++;
      log.run('album_saved', JSON.stringify({ album_id: id, name: album.name, artist: album.artists?.[0]?.name ?? null }), runId);
    }
    for (const [id, name] of before) {
      if (seen.has(id)) continue;
      db().prepare('DELETE FROM saved_albums WHERE album_id = ?').run(id);
      stats.savedAlbumsRemoved++;
      log.run('album_unsaved', JSON.stringify({ album_id: id, name }), runId);
    }
  });
  tx();
  stats.savedAlbums = seen.size;
  return stats;
}

/**
 * Fill in album details for tracks stored before they were kept, and for tracks
 * that only turned up in the play history. Playlists that haven't changed are
 * skipped by the sync, so their tracks would otherwise never get any.
 *
 * Spotify's daily quotas are small, above all for looking tracks up by id, so
 * this re-reads playlists first (100 tracks a request) and does a limited amount
 * per sync. The details are extra: running into the quota ends this step only,
 * and the next sync carries on.
 */
export async function backfillAlbumDetails(): Promise<number> {
  const missing = () => (db().prepare('SELECT COUNT(*) AS n FROM tracks WHERE album_id IS NULL').get() as { n: number }).n;
  const before = missing();
  if (before === 0) return 0;
  await step('playlists', fillFromPlaylists);
  await step('tracks', fillFromTrackIds);
  return before - missing();
}

async function step(what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    const why = err instanceof SpotifyError ? `${err.status} ${err.body.slice(0, 200)}` : String(err);
    console.warn(`[sync] album details from ${what} incomplete, will continue next sync: ${why}`);
  }
}

// Results may carry another id than ours (Spotify relinks tracks), and a track we
// already have details for must not be touched, hence the guard on album_id.
const SET_ALBUM = 'UPDATE tracks SET album_id = ? WHERE id = ? AND album_id IS NULL';

async function fillFromPlaylists(): Promise<void> {
  const playlists = db()
    .prepare(
      `SELECT pt.playlist_id AS id, (MAX(pt.position) + ${PLAYLIST_PAGE}) / ${PLAYLIST_PAGE} AS pages
       FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
       JOIN playlists p ON p.id = pt.playlist_id AND p.is_liked_songs = 0
       WHERE t.album_id IS NULL
       GROUP BY pt.playlist_id
       ORDER BY COUNT(*) * 1.0 / pages DESC`
    )
    .all() as { id: string; pages: number }[];
  const setAlbum = db().prepare(SET_ALBUM);
  let budget = MAX_PLAYLIST_REQUESTS;
  for (const pl of playlists) {
    // One that is bigger than the whole budget still gets its turn, alone.
    if (pl.pages > budget && budget < MAX_PLAYLIST_REQUESTS) continue;
    budget -= pl.pages;
    try {
      for await (const entry of getPlaylistTracks(pl.id)) {
        const track = entry.item ?? entry.track;
        if (!track?.id || !track.album?.id || !track.album.name) continue;
        upsertAlbum(track.album);
        setAlbum.run(track.album.id, track.id);
      }
    } catch (err) {
      if (err instanceof SpotifyError && (err.status === 403 || err.status === 404)) continue;
      throw err;
    }
    if (budget <= 0) return;
  }
}

async function fillFromTrackIds(): Promise<void> {
  // Newest first; those in a playlist are left for fillFromPlaylists.
  const ids = (
    db()
      .prepare(
        `SELECT id FROM tracks WHERE album_id IS NULL AND id NOT IN (SELECT track_id FROM playlist_tracks)
         ORDER BY rowid DESC LIMIT ?`
      )
      .all(TRACKS_PER_REQUEST * MAX_TRACK_REQUESTS) as { id: string }[]
  ).map((r) => r.id);
  const setAlbum = db().prepare(SET_ALBUM);
  for (let i = 0; i < ids.length; i += TRACKS_PER_REQUEST) {
    const batch = ids.slice(i, i + TRACKS_PER_REQUEST);
    const tracks = await getTracksByIds(batch);
    db().transaction(() => {
      // In request order, null where Spotify no longer has the track.
      batch.forEach((id, n) => {
        const album = tracks[n]?.album;
        if (!album?.id || !album.name) return;
        upsertAlbum(album);
        setAlbum.run(album.id, id);
      });
    })();
  }
}
