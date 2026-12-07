# Chibimonk iPhone/iPad app (Capacitor 8)

Wraps the web app in the repo root. Bundle ID com.keith.chibimonk, team 5ZW45UCW52.
Background audio on (UIBackgroundModes audio + AVAudioSession playback); lock-screen controls come from the web app's Media Session code.
Plex sign-in opens in an in-app browser sheet (@capacitor/browser). Icon and splash sources: resources/.
Everything (node_modules, DerivedData, archives, Swift packages) stays on the SSD under ios/build.

## After the web app changes
    cd ios && npm_config_cache=../.npm-cache npm run sync

## New TestFlight build
1. Bump CURRENT_PROJECT_VERSION (and MARKETING_VERSION to match the web VER) in ios/App/App.xcodeproj.
2. Archive and upload:
       sh build-upload.sh
