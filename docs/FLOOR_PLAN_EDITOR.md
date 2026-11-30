# Floor-plan editor and café designs

Frontend only. No server, API, database or Cloudflare change. The engine, the frozen simulation fixtures and the original stylesheets are unchanged for existing layouts.

## Pieces

| File | Role |
| --- | --- |
| `js/simulation/catalog.js` | Object catalogue. Each type is defined in one place: size and limits, whether it turns, what blocks the walkway, its seats, and how it is drawn. It also holds the shared geometry and the resizable/rotatable order counter (`counterBox`, `counterPoint`) and the item whitelist (`sanitizeItems`). |
| `js/simulation/designs/*.js` | One file per café design: `{ id, name, cafes: { ids, names }, layout }`. `designs/index.js` lists them. |
| `js/simulation/layouts.js` | `resolveLayout` also accepts `{ design: id }` and `items`. A café listed in a design's `cafes` is drawn from that design everywhere (public page, owner dashboard, admin editor), ahead of the server template. A template given explicitly as a string still wins. |
| `js/simulation/floor-plan.js` | Small hooks: item seats, item obstacles (turned rectangles), per-layer item drawing, and the counter transform. Without items, and with the default counter, every original code path and random-number sequence is unchanged. |
| `js/features/admin-dashboard/layout-editor.js` | The editor (see below). |
| `styles/floor-editor.css` | Editor-only styles, loaded by the editor module. |

## Catalogue

Items are `{ id, type, x, y, w, h, rot, ...props }`, where `x, y` is the centre in the 800×520 world and `rot` is in degrees. Seats and drawings are defined in the item's own frame and turn with it.

The catalogue contains these types:

- **Furniture:** `table` (square/round, chairs per side), `chair`, `sofa`, `bench`, `bar` (with stools), `shelf`, `display`.
- **Children's corner:** `kids-mat`, `kids-table`, `kids-books`, `toys`.
- **Room:** `floor` (an area with its own floor style), `wall` (inner wall or framed glass partition with an opening), `panel` (wooden wall cladding), `mural` (painted bookshelf or children's drawings), `stairs`.
- **Decoration:** `plant`, `rug`, `lamp`, `label`.

Layers are drawn in this order: `floor0` → `floor` → `wall` → `object` → `overhead`.

To add a type, add one entry to `CATALOG`. The engine and the editor need no change.

## Editor

Existing controls and selectors are unchanged (templates, looks, `data-le-add`, `data-le-act`, keyboard). The editor adds:

- Handles on the selected object. Corner and edge handles change width and length separately, with the opposite edge held in place. The round knob turns the object; Shift snaps to 15°. Sizes snap to 5 and moves to 10 while «Сүлжээнд наалдах» is on.
- A side panel with exact X/Y, width, length, angle, name and the type's own settings.
- The order counter can be resized and turned. The queue spot, barista walk, steam and walkway follow it.
- Classic objects that cannot turn by themselves (round/long table, sofa, chair, shelf, plant, rug, window bar) become equivalent free-form items when turned.
- Undo/redo (Ctrl+Z, Ctrl+Y), duplicate (Ctrl+D), zoom with drag-to-pan, and «Бүгдийг томсгох/жижигрүүлэх».
- «Кафены дизайн» lists the design files. «Дизайн файл (JSON)» exports and imports a whitelisted config. An unsaved draft is kept per café in `localStorage` and can be restored.
- The walkway warning covers the new shapes, because it reads the same grid the visitors use.

## Saving: what goes where

«Хадгалах» sends the layout to the existing API (`PUT /api/v1/admin/cafes/:id/visualization`). The server's `sanitizeLayout` now keeps the whole plan: the classic objects with their old rules, plus the room (entrance, windows, corners, VIP), the counter's size and angle, the look and free-form items. The rules are in `js/simulation/layout-sanitize.js`, shared by Node, the Cloudflare Worker and the editor. A layout without these fields is saved exactly as before.

A café drawn from a design file still shows its design (design files take precedence over a saved one-plan layout). To change a design file itself:

1. Arrange the café in the editor and open «Дизайн файл (JSON)» → «JSON гаргах».
2. Save it as `js/simulation/designs/<name>.js`:

   ```js
   export default {
     id: '<name>',
     name: '…',
     cafes: { ids: ['<café id>'], names: [] },
     layout: <JSON>
   };
   ```

   Then add it to `designs/index.js`.

The server whitelist is described in [BACKEND_REQUESTS.md](BACKEND_REQUESTS.md) §4–5.

## Several plans per café

A café can have up to six separate floor plans, for example «1-р давхар · Hall A», «1-р давхар · Hall B» and «2-р давхар · Upstairs». The format and the public page are described in [LIVE_VISUALIZATION.md](LIVE_VISUALIZATION.md#several-floor-plans-per-café).

| File | Role |
| --- | --- |
| `js/simulation/layout-sanitize.js` | Shared checks (DOM-free): the multi-plan limits, room, look, counter size, items. |
| `js/simulation/plans.js` | Pure helpers: `plansOf`, `planLabel`, `toLayout`, `withPlan`, `addPlan`, `removePlan`, `renamePlan`, `movePlan`. |
| `js/features/admin-dashboard/plan-tabs.js` | `PlanEditor`: the plan bar above `LayoutEditor`, one editor per plan. |
| `js/features/cafe/plan-tabs.js` | Tabs on the public café page and the owner dashboard. |

In the admin editor:

- «＋ Зураглал нэмэх» asks for a name, a floor (−1…9) and a start: «Хоосон», «Минимал», «Артистик» or «Одоогийнхыг хуулах».
- With two or more plans, the selected plan can be renamed, moved to another floor, moved left or right within its floor, or deleted. Deleting asks for confirmation, and the last plan cannot be deleted.
- Each plan has its own editor, so unsaved changes and undo/redo stay with that plan when switching tabs. Other plans have their own draft key (`layout-draft:<café id>~<plan id>`).
- One «Хадгалах» saves all plans in one request. With one plan the old format is saved, so existing cafés do not change until a second plan is added.
- «Бүх зураглал (JSON)» exports and imports all plans. It is checked with the same rules as the server.

## Sunny Day Coffee Shop

`designs/sunny-day.js` was drawn from the café's photographs. Positions are approximate; refine them in the editor.

- **Front room:** dark wooden floor; shop-front glass with the entrance; a window bar with three stools and a snake plant; the counter with a cake display; long tables with a bench; wooden wall panels; stairs; basket lamps.
- **Back room:** light tiles; two windows with plants; five dark square tables; bulb lamps.
- **Partition:** a green-framed glass partition with an opening separates the rooms.
- **Children's corner:** puzzle mat, drawing table, low book shelf, puzzle box, the painted-bookshelf mural and the children's drawings.

The design is matched by café name («Sunny Day», «Sunny Day Coffee», «Sunny Day Coffee Shop»). Put the real café id into `cafes.ids` once it is known.

## Tests

- `tests/floor-catalog.test.mjs` (part of `npm test`) covers:
  - catalogue completeness and the whitelist
  - turned geometry and seats
  - glass partition walkway and decorative vs solid objects
  - the resized/rotated counter
  - unchanged default paths and the server keeping only the classic part
  - design matching and export round trip
  - Sunny Day reachability, seat spacing and the simulation
- `tests/layout-sanitize.test.mjs` and `tests/plans.test.mjs` (part of `npm test`) cover several plans:
  - a frozen copy of the old `sanitizeLayout` (`tests/fixtures/visualization-sanitize-v1.mjs`) proves old layouts give the same output
  - the v2 limits
  - `plans.js`
  - save → read on the Node server
- `tests/browser.mjs`, `tests/e2e.mjs` and `tests/cloudflare.mjs` cover the tabs, the admin flow with three plans, and a v2 save on the Worker.
- `node tests/floor-editor.mjs` runs a real Chromium/Edge check of the editor: handles, angle snap, undo/redo, panel, counter, conversion, duplicate/grow/delete, zoom/scale, JSON import/export, draft, design list, phone width. Screenshots go to `.artifacts/floor-editor/`. Set `BROWSER_PATH` if Edge is not at its default path.
