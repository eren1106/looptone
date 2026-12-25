# Song list gotchas (apps/ui)

## What one song list can do, the others must do too

Playlists, Liked songs, Downloaded and Local files share `SongTable`, look the same and all say
"Playlist" at the top, so people expect them to work the same. When adding or changing something in
one, check the other three. If it doesn't fit one of them, say why and let the owner decide. Never
leave it out silently: `SongTable` hides what a screen doesn't pass (`onMove`, `onRemove`), so
nothing shows that it is missing.

*Songs could be moved by dragging in a playlist, but not in Liked songs or Downloaded. Looping after
the last song and starting a radio had also been added to playlists alone.*
