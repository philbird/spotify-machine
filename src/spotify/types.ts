export type SpotifyArtist = { id: string; name: string };

export type SpotifyAlbum = {
  id: string | null;
  name: string;
  artists?: SpotifyArtist[];
  album_type?: string;
  total_tracks?: number;
  /** YYYY, YYYY-MM or YYYY-MM-DD, depending on what Spotify knows. */
  release_date?: string;
};

export type SpotifyTrack = {
  id: string | null;
  name: string;
  artists: SpotifyArtist[];
  album: SpotifyAlbum;
  duration_ms: number;
  explicit: boolean;
  popularity?: number;
  preview_url: string | null;
  uri: string;
  external_ids?: { isrc?: string };
  is_local?: boolean;
};

export type SpotifyPlaylist = {
  id: string;
  name: string;
  description: string | null;
  public: boolean | null;
  collaborative: boolean;
  snapshot_id: string;
  owner: { id: string; display_name: string | null };
  tracks: { total: number };
};

export type SpotifyPlaylistTrackItem = {
  added_at: string | null;
  added_by: { id: string | null } | null;
  is_local: boolean;
  // Spotify renamed this field from `track` to `item` along with the
  // /tracks → /items endpoint rename. Both shapes appear in the wild
  // depending on which endpoint variant the API serves.
  item?: SpotifyTrack | null;
  track?: SpotifyTrack | null;
};

export type SpotifySavedTrackItem = {
  added_at: string;
  track: SpotifyTrack;
};

export type SpotifySavedAlbumItem = {
  added_at: string;
  album: SpotifyAlbum;
};

export type SpotifyPlayHistoryItem = {
  track: SpotifyTrack;
  played_at: string;
  context: { type: string; uri: string } | null;
};

export type SpotifyUser = { id: string; display_name: string | null };
