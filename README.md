# Plex Music Lite

A simple music player for Plex, made for iPhone and iPad (works in any browser too).

- **Libraries tab:** sign in with Plex, tick the servers' music libraries you want. Nothing else shows up.
- **Artists / Albums / Playlists / Search:** that's the whole menu. No "recently added", no hubs.
- Tap an artist → their albums → tap an album → songs. Back button returns you to where you were.
- Now-playing bar with play/pause, skip, shuffle, seek and an "Up next" queue. Lock-screen controls work.
- Plays the original file; if the browser can't play that format it asks Plex to convert it to MP3.
- Marks songs as played in Plex when they finish.

## Put it on your iPhone / iPad

The app must be served over **https** (GitHub Pages is free and easy):
1. Put these files in a GitHub repo and turn on Pages (Settings → Pages → deploy from branch `main`, folder `/`).
2. Open the Pages link in **Safari** on the iPhone/iPad.
3. Share button → **Add to Home Screen**. It now opens full-screen like a normal app.
4. Open it, tap **Sign in with Plex**, then pick your libraries.

Your Plex sign-in stays on the device (browser storage). Nothing goes anywhere except plex.tv and your own Plex servers.

## Try it on a computer

From this folder run `python3 -m http.server 8080` and open http://localhost:8080
