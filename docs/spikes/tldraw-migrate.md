# Spike: load tldraw 3.15.6 documents in tldraw 5.6.2

Code: `spikes/tldraw-migrate/` (two separate packages, own `node_modules` each). Verified 2026-12-02, macOS. Question: if the app saves canvas documents with tldraw 3.15.6, do they load in tldraw 5.6.2 without data loss?

## Versions

- `v3/`: tldraw 3.15.6 (pinned exact)
- `v5/`: tldraw 5.6.2 (pinned exact)
- Both: react 19.3.1, react-dom 19.3.1, vitest 3.2.4, happy-dom 21.0.4, bun 1.3.13
- macOS 26.7.3

## How it was run

- Headless. Each folder runs vitest with the happy-dom environment. There is no browser and no rendering.
- `editor.ts` in each folder creates a real `Editor` the same way tldraw's own `src/test/TestEditor.ts` does: `createTLStore({ shapeUtils, bindingUtils })`, `new Editor({ store, shapeUtils, bindingUtils, tools, getContainer, initialState: 'select', ... })` with a detached `div` as container, fake text measurement (happy-dom has no layout), and `registerDefaultSideEffects(editor)`.
- `harness-card` custom shape, props `{ w, h, artifactId, title }`. Migration sequence `com.tldraw.shape.harness-card`, version 1 `AddTitle` (title default `""`), version 2 `AddArtifactId` (artifactId default `""`).
  - 3.x style (`v3/editor.ts`): `TLBaseShape<'harness-card', ...>`, `static migrations`, `indicator()`.
  - 5.x style (`v5/editor.ts`): module augmentation of `TLGlobalShapePropsMap`, `TLShape<'harness-card'>`, `static migrations`, `getIndicatorPath()`. Same ids and versions.
- `v3/make-fixture.test.ts` builds a made-up document and writes `fixtures/v3-snapshot.json` (`getSnapshot(editor.store)`, `{ document, session }`) and `fixtures/v3-store.json` (`editor.store.getStoreSnapshot()`, document records only).
- `v5/load-v3.test.ts` loads both fixtures in 5.6.2, compares every record, moves a bound shape, saves `fixtures/v5-snapshot.json`.
- `v3/load-v5.test.ts` tries to load `fixtures/v5-snapshot.json` in 3.15.6.
- `./run.sh` runs all three steps. Logs and a JSON report go to `out/` (git-ignored).

## The v3 document

Page 1 renamed "Planning board", camera `{ x: -120, y: -80, z: 0.75 }`. Second page "Archive" with one hexagon.

- geo rectangle (rich text label, dashed, solid fill, `url`, `meta`), geo ellipse (rotated, label color, align start, vertical align end)
- text: size `l`, color violet, font serif, `textAlign: middle`, `autoSize: false`, `w: 260`
- 3 notes (one with `fontSizeAdjustment: 14`; the fake text measurement made the other two 14 as well)
- line (cubic spline, 3 points)
- 2 draw shapes (12 + 2 points; 400 + 2 points, with a straight segment of length about 1537), 1 highlight (8 points)
- frame with a geo and a note inside
- arrow with label `leads to`, bound at both ends (rect and ellipse); loose arrow with label; arrow bound at the start only (to a note)
- group of 2 geo shapes
- image asset (1x1 PNG data URL) and image shape
- `harness-card` `{ w: 300, h: 180, artifactId: 'artifact-0001', title: 'Draft plan' }`

## Load results

All three load paths work without an error:

- A: `loadSnapshot(editor.store, v3Snapshot)` (document and session)
- B: `createTLStore({ shapeUtils, bindingUtils, snapshot: v3Store })`, then an Editor on that store. Same document as A (index keys ignored in the compare).
- C: `loadSnapshot(editor.store, v3Store)` (store-only snapshot)

Record counts, v3 and v5: arrow 3, geo 6, note 3, draw 2, highlight 1, line 1, text 1, frame 1, group 1, image 1, harness-card 1, binding 3, page 2, asset 1, document 1. No record is missing. The only new record is one `user` record that 5.x adds (new record type in 5.x).

For every shape: `id`, `type`, `parentId`, `index`, `x`, `y`, `rotation`, `isLocked`, `opacity` and `meta` are the same. Child order under each parent is the same. Bindings, the asset, pages and the document record are equal (JSON compare).

| Shape type   | Result                         | Prop changes                                                                                                                         |
| ------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| geo          | migrated                       | added `flipX: false`, `flipY: false`. Rich text, `url`, `meta`, align, label color unchanged                                         |
| text         | ok                             | none (`textAlign`, `font`, `size`, `color`, `autoSize: false`, `w` all kept)                                                         |
| note         | migrated                       | added `textLastEditedBy: null`; `fontSizeAdjustment` 14 becomes `null` (see below)                                                   |
| arrow        | migrated                       | `text: string` removed, `richText` added with the same plain text (`"leads to"`; `""` becomes an empty paragraph)                    |
| draw         | migrated, small precision loss | `segments[].points` (array of `{x,y,z}`) becomes `segments[].path` (base64 string); added `scaleX: 1`, `scaleY: 1`. Point count kept |
| highlight    | migrated, small precision loss | same as draw                                                                                                                         |
| line         | ok                             | none                                                                                                                                 |
| frame        | ok                             | none; children kept                                                                                                                  |
| group        | ok                             | none; children kept                                                                                                                  |
| image        | ok                             | none; `assetId`, `altText` kept                                                                                                      |
| harness-card | ok                             | none; `artifactId` and `title` kept                                                                                                  |

Schema versions that changed (v3 to v5): store 4 to 5, instance 25 to 26, user new (1), asset.image 5 to 6, text 3 to 4, bookmark 2 to 4, draw 2 to 5, geo 10 to 14, note 9 to 15, arrow 6 to 8, highlight 1 to 4, image 5 to 7, video 4 to 6. `harness-card` stays at 2.

### Draw and highlight precision

5.x stores points as base64: the first point as Float32, each next point as a Float16 delta from the previous point (`b64Vecs.encodePoints`, migration `com.tldraw.shape.draw/3` `Base64`). Decoded and compared with the v3 points:

| Segment                          | Points | Max error (canvas units) |
| -------------------------------- | ------ | ------------------------ |
| highlight, free                  | 8      | 0.0048                   |
| draw, free                       | 12     | 0.0079                   |
| draw, free                       | 400    | 0.036                    |
| draw, straight, short            | 2      | 0                        |
| draw, straight, delta about 1500 | 2      | 0.37                     |

Errors add up along a stroke because each delta is rounded on its own. Large steps lose more: a direct `b64Vecs` round trip gives 100.37 to 100.375, 1500.37 to 1500, 5000.37 to 5000, and 70000 to `null` (Float16 overflow, `Infinity`). A step that big in one draw segment is unlikely, but it would break the stroke. New strokes drawn in 5.x use the same encoding.

### Note fontSizeAdjustment

Migration `com.tldraw.shape.note/12` (`MakeFontSizeAdjustmentRatio`) changes the meaning from an absolute font size to a ratio. `0` becomes `1`; any other value becomes `null`. In 3.x every note with text stores its font size here (for example 22 for size `m`, read from `getNoteLabelSize`), so every such note gets `null`. 5.x renders `(fontSizeAdjustment ?? 1) * labelFontSize`, so a note that 3.x shrank to fit shows at full size until the note is changed again (`onBeforeUpdate` computes it again). The text itself is kept. This is from the code; rendering was not observed.

## Custom shape

- The 5.x util with the same sequence id and versions loads the 3.x card with all props.
- Saving in 5.x records `com.tldraw.shape.harness-card: 2` in the schema.
- Migrations run in 5.x: a copy of the fixture with the card at version 0 (no `title`, no `artifactId`) loads as `title: ""`, `artifactId: ""`; at version 1 (no `artifactId`) it keeps `title: "Draft plan"` and gets `artifactId: ""`.
- Without the `harness-card` util registered, 5.x refuses the whole document: `ValidationError: At shape.type: Expected one of "group" or "text" ... got "harness-card"`.

## Session state

- Current page and the page 1 camera `{ x: -120, y: -80, z: 0.75 }` load, with and without `forceOverwriteSessionState`.
- The camera is session state. It is in `getSnapshot()` (the `session` part), not in `store.getStoreSnapshot()`.

## Bindings after migration

The arrow bound to the rectangle and the ellipse was checked with `getArrowInfo` in page space. Moving the rectangle down by 300 moved the arrow start from y 189.4 to y 413.3. The end moved a little (bend). Both bindings still exist and point to the same shapes. Bindings work after migration.

## Reverse: 5.x snapshot in 3.x

Refused. Nothing is loaded.

```
loadSnapshot(editor.store, v5Snapshot)  -> Error: Failed to migrate snapshot: migration-error
createTLStore({ snapshot: v5.document }) -> Error: Failed to migrate store snapshot: migration-error
console.error: Error migrating store Incompatible schema?
```

3.x cannot find the 5.x migration ids (for example `com.tldraw.store/5`) in its own sequences (`StoreSchema.getMigrationsSince`). After an upgrade, an older app build cannot open documents that the new build saved.

## Not tested

- Rendering. All checks are headless (store, Editor, geometry). Text measurement is fake.
- Index keys that end in `0` (store migration `FixIndexKeys` replaces the last digit with 3 random digits). No key in the fixture ends in `0`.
- Bookmark, embed and video shapes; links with protocols that 5.x blocks (`BlockMoreLinkProtocols` empties invalid `url` values on geo, note, image, video, bookmark).
- Documents written by tldraw versions before 3.15.6.

## Conclusions

- A 3.15.6 document loads in 5.6.2 with all records, ids, positions, parents, order, bindings, assets, pages, camera and custom shape props. Loading does not throw.
- Changes are format migrations (arrow `text` to `richText`, draw points to base64 `path`, new default props). No user text, shape, binding or asset is lost.
- Two small losses: draw and highlight points lose precision (0.005 to 0.04 units on normal strokes; 0.37 on one straight step of 1500; Float16 spacing is 1 between 1024 and 2048 and 4 between 4096 and 8192); note `fontSizeAdjustment` is reset to `null` and is computed again on the next change.
- The custom shape must keep its sequence id and versions, and must be registered, or the whole document fails to load.
- Downgrade is not possible: 3.x refuses a 5.x snapshot. Keep the 3.x data until the 5.x write is done (repo rule), and do not let an older build open newer documents.

## Run

```sh
cd spikes/tldraw-migrate && ./run.sh
```
