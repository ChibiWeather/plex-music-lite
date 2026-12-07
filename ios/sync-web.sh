#!/bin/sh
# Copies the web app (repo root) into www/ for the iOS app. Run "npm run sync" after the web app changes.
set -e
cd "$(dirname "$0")"
rm -rf www && mkdir -p www
cp ../index.html ../app.js ../style.css ../manifest.json ../icon.svg ../icon-180.png ../icon-192.png www/
rsync -a --exclude 'source/' ../art/ www/art/
echo "www ready: $(du -sh www | cut -f1)"
