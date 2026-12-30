# brand/ — share and home-screen images

Committed PNGs that `share_assets.py` copies into both builds. Nothing draws them at build time.

| File | Size | Used as |
|---|---|---|
| `apple-touch-icon.png` | 180×180 | iOS "Add to Home Screen" |
| `icon-192.png`, `icon-512.png` | 192, 512 | `site.webmanifest` icons (maskable-safe: glyph inside the centre 60%) |
| `og-ms3.png`, `og-res.png` | 1200×630 | link-preview card, shipped as `/og-card.png` |
| `podcast-ms3.png`, `podcast-res.png` | 1400×1400, no transparency | podcast cover, shipped as `/podcast/cover.png` (`podcast_feed.py`) |

Colors are the light Front Door tokens: teal `#1f6f5f` (`--fd-teal`), ground `#f4f8f7`
(`--fd-bg`), ink `#14211e` (`--fd-text`). The card text is Hanken Grotesk (`../fonts/`); the ψ is
the Georgia wordmark.

To change one: render the replacement at exactly the size above (headless Chromium screenshot of
a small HTML page is how these were made; last redrawn 2026-12-25), overwrite the file, and rebuild.
`share_assets.install()` refuses a PNG of the wrong pixel size.
