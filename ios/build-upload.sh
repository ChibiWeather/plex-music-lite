#!/bin/sh
# Archives the app and uploads it to App Store Connect. All build output stays in ios/build (on the SSD).
set -e
cd "$(dirname "$0")"
B="$PWD/build"
V=$(grep -m1 'CURRENT_PROJECT_VERSION' ios/App/App.xcodeproj/project.pbxproj | sed 's/[^0-9]//g')
cd ios/App
xcodebuild -project App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$B/DerivedData" -clonedSourcePackagesDirPath "$B/SourcePackages" \
  -archivePath "$B/Chibimonk-b$V.xcarchive" -allowProvisioningUpdates archive
xcodebuild -exportArchive -archivePath "$B/Chibimonk-b$V.xcarchive" -exportOptionsPlist ../../ExportOptions.plist \
  -exportPath "$B/export-b$V" -allowProvisioningUpdates
