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
| 4 | spec 337 B1 | Exposes the per-tool yagui controls (radius, intensity, toggleNegative) so the tool bar sets them the way the Sculpting panel does | `var wi=yi,Ci=wi.tools,` | `var wi=window.__sgToolGui=yi,Ci=wi.tools,` |
| 5 | spec 337 B4 | Lets the stroke stabilizer move the brush point after `onDeviceMove` reads the pointer and before it sculpts | `this.setMousePosition(e);var t=this._mouseX,r=this._mouseY,i=this._action,n=this.getSpeedFactor();` | `this.setMousePosition(e),window.__sgSteady&&window.__sgSteady(this);var t=this._mouseX,r=this._mouseY,i=this._action,n=this.getSpeedFactor();` |
| 6 | spec 337 C1 | Exposes the Multimesh class so new starter shapes are wrapped the way `addCube` wraps its mesh (sculptable, subdividable) | `,zr=Nr` | `,zr=window.__sgMulti=Nr` |
| 7 | spec 337 C2 | Exposes the Mesh class so a boolean or mirror result is built the way the importers build one (vertices, faces, colors, materials, then init) | `gt=Array.prototype.slice;ot.createGrid=` | `gt=Array.prototype.slice;window.__sgMesh=Pe;ot.createGrid=` |
| 8 | spec 342 F | Exposes the tool class list, which the sculpt manager and the GUI both loop over, so Snake Hook and Clay Strips (`js/ext/tools.js`) become real tools | `var St=Et,` | `var St=window.__sgTools=Et,` |
| 9 | spec 342 F | Exposes the string tables, so the two new tools have their names in the Sculpting menu instead of a "No TR found" error | `u.languages={english:a,` | `u.languages=window.__sgTR={english:a,` |
| 10 | spec 342 H2 | The UV shader binds a shape's own painted texture (`mesh._sgxTex`, set by `js/ext/texpaint.js`) instead of the one shared checker picture, and leaves the point colors out of it | `r.bindTexture(r.TEXTURE_2D,this.getOrCreateTexture0(r,F.texPath,t)\|\|this.getDummyTexture(r)),r.uniform1i(i.uTexture0,0),r.uniform3fv(i.uAlbedo,e.getAlbedo())` | `r.bindTexture(r.TEXTURE_2D,e._sgxTex\|\|this.getOrCreateTexture0(r,F.texPath,t)\|\|this.getDummyTexture(r)),r.uniform1i(i.uTexture0,0),r.uniform3fv(i.uAlbedo,e._sgxTex?[1,1,1]:e.getAlbedo())` |
| 11 | spec 342 H2 | The UV shader had no light at all, so a textured sculpt read as a flat cutout and its shape could not be seen while sculpting; a light from over the viewer's shoulder and a faint highlight | `"  vec3 color = sRGBToLinear(texture2D(uTexture0, vTexCoord).rgb) * sRGBToLinear(vColor);",` | the same line, then `"  vec3 sgxN = getNormal();","  color *= 0.3 + 0.7 * max(dot(sgxN, normalize(vec3(0.3, 0.5, 1.0))), 0.0);","  color += 0.06 * pow(max(dot(sgxN, normalize(vec3(0.15, 0.25, 1.5))), 0.0), 24.0);",` |
| 12 | spec 342 H2, Mac pass 18a | A painted texture on a shape that was on a matcap looked plain white under patch 11's light; the UV shader takes the shape's matcap as a second picture (unit 1) when `mesh._sgxMatcap` is set, the same lookup the Matcap shader does (normalize(vVertex) gives its direction), and keeps patch 11's light otherwise. Four replaces | `F.uniformNames=["uTexture0","uAlbedo"]`; `"uniform sampler2D uTexture0;","varying vec3 vVertex;","varying vec3 vNormal;","varying vec3 vColor;","varying vec2 vTexCoord;"`; patch 11's two light lines; `r.uniform3fv(i.uAlbedo,e._sgxTex?[1,1,1]:e.getAlbedo()),` | the names plus `"uTexture1","uSgxCap"`; the same with `"uniform sampler2D uTexture1;","uniform float uSgxCap;"` after the first; `if (uSgxCap > 0.5)` the matcap from `uTexture1`, `else` the two light lines; the same, then binds `D.textures[e.getMatcap()]` to unit 1 when `e._sgxTex&&e._sgxMatcap` and sets `uSgxCap` |

New behavior goes in `js/ext/`, not here.
