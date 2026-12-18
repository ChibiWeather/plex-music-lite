# Chibimonk

A simple music player for Plex, made for iPhone and iPad (works in any browser too).

- **Home:** a little mascot, then shuffle all, artists, playlists, songs, and audiobooks (if you have a library named Audiobooks), with random album art below (tap one to play it).
- **Search:** type an artist, album or song. Tap a song to play it.
- **Playing:** big album artwork, the song, artist and album, simple controls, and a row of stations to switch with one tap.
- **Libraries:** sign in with Plex and tick which servers' music libraries to use. Nothing else shows up.
- Spotty signal (driving): the current song and the next 3 are saved to the device ahead of time, and a dropout picks up from the same spot instead of skipping songs.
- **Skins:** Settings → skin: Collab Edition (the default: a limited-edition music player look with chibi chipmunk stickers, spinning disc and click-wheel), Woodland (the chipmunk look), Matrix, Medieval, Retro 80s, Ocean, Space or Minimal. Chipmunks only appear in Collab Edition and Woodland; the other skins use the object art in art/skins/<skin>/.
- **Downloads:** tap ⬇ Download on any album, playlist or artist, or Home → downloads → download everything. Songs are saved inside the app on the device. Pick "smaller MP3 copies" to fit more.
- **Offline mode:** with no signal (or with the Offline mode switch on), Home shows only what's downloaded, and search looks through downloads.
- **Your own files:** Home → downloads → add files from this device (on iPhone/iPad this opens the Files app). MP3 tags and covers are read.
- Lock-screen controls work. If your phone can't play a file's format, Plex converts it to MP3. Finished songs are marked as played in Plex.

## Put it on your iPhone / iPad

The app must be served over **https** (GitHub Pages is free and easy):
1. Put these files in a GitHub repo and turn on Pages (Settings → Pages → deploy from branch `main`, folder `/`).
2. Open the Pages link in **Safari** on the iPhone/iPad.
3. Share button → **Add to Home Screen**. It now opens full-screen like a normal app.
4. Open it, tap **Sign in with Plex**, then pick your libraries.

Your Plex sign-in stays on the device (browser storage). Nothing goes anywhere except plex.tv and your own Plex servers.

## Try it on a computer

From this folder run `python3 -m http.server 8080` and open http://localhost:8080
