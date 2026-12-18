# Patches to sculptgl.js

`sculptgl.js` is a minified webpack 4 build of a pre-2020-11 fork of stephomi/sculptgl, and our
GLB export lives only in it, so it is never rebuilt. Each change below is a replace of a string
that occurs exactly once. To carry them onto another copy of the bundle, check the count of each
"before" string is 1, then replace.

| # | Commit | Why | Before | After |
|---|---|---|---|---|
| 1 | 94c71f0 | 16-bit depth tore the mesh under heavy inflate (upstream 22a5c09 made the same switch) | `DEPTH_COMPONENT16` | `DEPTH_STENCIL` |
| 2 | 94c71f0 | same | `DEPTH_ATTACHMENT` | `DEPTH_STENCIL_ATTACHMENT` |
| 3 | spec 337 A1 | Exposes the exporter so `js/ext/core.js` gets the SGL Blob directly, without a base64 round trip on every save | `var Er=kr,` | `var Er=window.__sgExport=kr,` |

New behavior goes in `js/ext/`, not here.
