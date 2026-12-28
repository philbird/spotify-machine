import { paginate, spotifyFetch } from './client.js';
import type {
  SpotifyPlayHistoryItem,
  SpotifyPlaylist,
  SpotifyPlaylistTrackItem,
  SpotifySavedAlbumItem,
  SpotifySavedTrackItem,
  SpotifyTrack,
  SpotifyUser,
} from './types.js';

export async function getCurrentUser(): Promise<SpotifyUser> {
  return spotifyFetch<SpotifyUser>('/me');
}

export async function* getAllPlaylists(): AsyncGenerator<SpotifyPlaylist, void, void> {
  yield* paginate<SpotifyPlaylist>('/me/playlists?limit=50');
}

export async function* getPlaylistTracks(playlistId: string): AsyncGenerator<SpotifyPlaylistTrackItem, void, void> {
  // Spotify deprecated /playlists/{id}/tracks (returns 403). The replacement
  // endpoint is /items, which paginates the same way but returns each entry
  // with its track in `item` instead of `track`.
  yield* paginate<SpotifyPlaylistTrackItem>(`/playlists/${playlistId}/items?limit=100`);
}

export async function* getLikedTracks(): AsyncGenerator<SpotifySavedTrackItem, void, void> {
  yield* paginate<SpotifySavedTrackItem>('/me/tracks?limit=50');
}

export async function* getSavedAlbums(): AsyncGenerator<SpotifySavedAlbumItem, void, void> {
  yield* paginate<SpotifySavedAlbumItem>('/me/albums?limit=50');
}

/** Up to 50 tracks, in request order; null for ids Spotify no longer has. */
export async function getTracksByIds(ids: string[]): Promise<(SpotifyTrack | null)[]> {
  const res = await spotifyFetch<{ tracks: (SpotifyTrack | null)[] }>(`/tracks?ids=${ids.join(',')}`);
  return res.tracks;
}

export async function getRecentlyPlayed(afterUnixMs?: number): Promise<SpotifyPlayHistoryItem[]> {
  const qs = new URLSearchParams({ limit: '50' });
  if (afterUnixMs) qs.set('after', String(afterUnixMs));
  const res = await spotifyFetch<{ items: SpotifyPlayHistoryItem[] }>(`/me/player/recently-played?${qs.toString()}`);
  return res.items;
}
