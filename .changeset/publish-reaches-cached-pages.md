---
"@better-i18n/core": patch
"@better-i18n/next": patch
---

A publish now reaches pages Next.js has already cached. CDN requests carry the `i18n-messages` tag the webhook revalidates, and the Next.js adapter no longer keeps its own in-memory copy of the manifest in production, so a page rebuilt after the webhook gets the new version. In `core`, `manifestCacheTtlMs: 0` now also turns off request sharing.
