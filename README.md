# Android Common Maven mirror

This repository contains deployment code only. Versioned Android Common Maven files live in GitHub Releases; each Pages deployment reconstructs the repository from the verified release assets and retains all supported versions. Nothing in `site/` is checked into Git.

Gradle repository: `https://everyonesoftware.github.io/android-common-maven/maven2/`. Use exact versions in the `net.everyonesoftware.android` group. Check the site's `versions.json` for the source commit and hashes, including which coordinates exist at each version. The source repository and the build workflow remain private; Maven Central is still the default public distribution feed.

Pages accepts exactly three release inventories: legacy `updates-ui` only; `updates-ui` and `launcher-icons`; or both plus `apk-transfer`. Each listed coordinate must have its AAR, POM, Gradle module metadata, sources JAR, and javadoc JAR. Releases are not backfilled. The publisher requires `updates-ui` and `launcher-icons` and includes `apk-transfer` only when its exact-version directory is present and complete. The Android Common producer requires all three for builds where `updates-ui` depends on `apk-transfer`.
