# Android Common Maven mirror

This repository contains deployment code only. Versioned Android Common Maven files live in GitHub Releases; each Pages deployment reconstructs the repository from the verified release assets and retains all supported versions. Nothing in `site/` is checked into Git.

Gradle repository: `https://everyonesoftware.github.io/android-common-maven/maven2/`. Use exact versions of `net.everyonesoftware.android:launcher-icons` and `net.everyonesoftware.android:updates-ui`. Check the site's `versions.json` for the source commit and hashes. The source repository and the build workflow remain private; Maven Central is still the default public distribution feed.
