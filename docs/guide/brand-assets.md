# OpenFindability brand assets

The approved eye + magnifying glass symbol is based on the original `logo.png` in the repository root. The root file is retained as the original raster reference.

## Assets

| File | Purpose |
| --- | --- |
| `public/brand/icon.svg` | Square two-color primary logo, favicon, dashboard and Store Studio |
| `public/brand/mark.svg` | Transparent mint symbol for dark backgrounds |
| `public/brand/mark-dark.svg` | Transparent charcoal symbol for light backgrounds |
| `public/brand/apple-touch-icon.png` | 180×180 opaque Apple web clip icon |

Brand colors: mint `#76F9BA`, charcoal `#16151A`. Keep the original symbol, proportions, contrast and square icon padding. Use the transparent mark when a square background is inappropriate; do not use mint alone on white at small sizes.

The Next.js root metadata applies the favicon to every dashboard route. The reusable BrandIcon is used in the sidebar and overview search result. Store Studio serves only explicitly allowed brand files from the same directory; no project artwork or export rendering is altered. The README uses the same SVG.

When editing the geometry, keep the three SVGs in sync and regenerate the Apple PNG at 180×180. Do not recolor project icons or data-source icons to match the brand.
