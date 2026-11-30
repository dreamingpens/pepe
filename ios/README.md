# Pepe for iPhone and iPad

A native SwiftUI/PDFKit companion to the Mac library, targeting iOS 17+. Open `Pepe.xcodeproj`; no third-party Swift packages or generated project step is required. `PepeCore` is a local Swift package.

## What works in this version

- Connect a folder from Files, including an iCloud Drive folder exported by Pepe on Mac.
- Browse folders, search titles/authors, and sort by citations then date.
- Read PDFs with native selection, zoom, continuous scrolling, page navigation, in-document search, and the system share sheet.
- Read exported summaries, citation counts, ratings, and reviews.
- Keep a full offline copy and restore the last page per paper after restarting.
- Refresh the exported snapshot without overwriting the local library on corrupt/missing PDF failures.

This is **Mac-to-iPhone snapshot transfer**, not bidirectional synchronization. Refresh imports the latest Mac export. Reading positions stay on the iPhone. Mac highlights, chats, AI generation, mobile editing, and CloudKit synchronization are not included in this version. The original PDFs are unmodified; Mac highlights stored separately do not appear in the mobile reader.

## Install and connect

1. Install full Xcode on the Mac. Command Line Tools alone lack the iOS SDK and simulator.
2. Open `ios/Pepe.xcodeproj`, select the **Pepe** target → **Signing & Capabilities**, choose your development team, and change `app.pepe.reader` to a unique bundle ID if needed.
3. Select your connected iPhone, enable Developer Mode if requested, and Run. You can also use an iPhone simulator first. Device provisioning requires your Apple development account. App Store/TestFlight distribution is not configured here.
4. Run the updated Mac app (`npm run build`, then `npm start`). Choose **Export for iPhone** in the library sidebar and select a dedicated folder, e.g. `iCloud Drive/Pepe Mobile`.
5. Wait for iCloud Drive to finish uploading. On the iPhone, choose **Connect library folder**, then select that same folder in Files. Keep the app open until import finishes.
6. After Mac library changes, export again; on iPhone pull to refresh or choose **Refresh from Mac**.

The app uses the Files document picker and a security-scoped folder bookmark. This does not require a custom CloudKit container or iCloud app entitlement. The source is read under `NSFileCoordinator`; the reader displays local copies, not live uncoordinated provider files. If a provider file has not downloaded yet, import reports an error and keeps the old offline snapshot; download the folder in Files and retry. Revoked folder access requires reconnecting.

Exports contain PDFs, titles/authors/folders, summaries, citation counts, and personal ratings/reviews. They omit absolute paths, conversations, indexes, and authentication data. Use a private folder. Export does not change the Mac library root or delete source files. PDFs removed from the Mac library disappear from the next manifest/mobile snapshot; old exported PDF files remain in the export folder to avoid destructive cleanup. Recreate the export in a new folder if you want a clean archive.

## Validation

With Xcode installed:

```sh
xcodebuild -project ios/Pepe.xcodeproj -scheme Pepe \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
swift test --package-path ios/PepeCore
```

From the repository root, with macOS Command Line Tools only:

```sh
npm run test:backend
npm run build
npx playwright test tests/library-actions.spec.ts
swift build --package-path ios/PepeCore
swiftc -frontend -parse ios/Pepe/*.swift
swiftc ios/PepeCore/Sources/PepeCore/LibrarySnapshot.swift scripts/validate-mobile.swift -o /tmp/pepe-mobile-schema
/tmp/pepe-mobile-schema

mkdir -p /tmp/pepe-mobile-validation
swiftc -emit-module -emit-library -module-name PepeCore \
  ios/PepeCore/Sources/PepeCore/LibrarySnapshot.swift \
  -o /tmp/pepe-mobile-validation/libPepeCore.dylib \
  -emit-module-path /tmp/pepe-mobile-validation/PepeCore.swiftmodule
swiftc -I /tmp/pepe-mobile-validation -L /tmp/pepe-mobile-validation -lPepeCore \
  -Xlinker -rpath -Xlinker /tmp/pepe-mobile-validation \
  ios/Pepe/LibraryStore.swift scripts/validate-mobile-store.swift \
  -o /tmp/pepe-mobile-validation/validate-store
/tmp/pepe-mobile-validation/validate-store public/attention-is-all-you-need.pdf
```

Verified here: Mac export integration, snapshot validation, Swift core compilation, store type checking on macOS, actual PDF imports/replacement, offline restart, page persistence, corrupt-PDF rollback, Swift source parsing, and project/plist syntax. **Not yet verified:** iOS SDK compilation, simulator UI, device signing/install, or real iCloud transfer. Full Xcode is absent on the implementation machine; XCTest is also unavailable under its Command Line Tools. macOS storage tests do not substitute for device testing.
