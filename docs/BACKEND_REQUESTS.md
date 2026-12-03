# Backend-д хүсэх өөрчлөлтүүд

Эзэмшигчийн самбар болон хамтрах маягтын UX-ийн ажлыг зөвхөн frontend дээр хийсэн. Сервер,
мэдээллийн сан, API-д ямар ч өөрчлөлт ороогүй. Доорх зүйлсийг backend талаас хийвэл маягт
богиносож, эзэмшигчийн самбар илүү хялбар болно. Эхний 4 нь хамгийн чухал.

## Phase 13.5 — төлөв

| # | Backend төлөв |
|---|---|
| 1–2 | Хийгдсэн. `email`, `description` сонголттой. Өгсөн и-мэйл шалгагдана. |
| 3 | Хийгдсэн. Өргөдөлд 0–4 зураг. Эзэмшигч дараа нь нэг нэгээр нэмнэ. Нийт 4-өөс хэтрэхгүй. Зургийн URL ба хувийн хандалт хэвээр. |
| 4 | Хийгдсэн. `category` байхгүй буюу хоосон бол «Кафе». |
| 5 | Хийгдсэн. Эзэмшигч `address`, `district`-г засна. GPS хэвээр. |
| 6 | Байгаа. Төхөөрөмжийн `label`-г админ бүртгэх, засах үед хадгалдаг. Эзэмшигчийн API-аар харагдана. |
| 7 | Хийгдсэн. `GET /api/v1/owner/cafes/:id/report` нь `today\|yesterday\|week` хүрээний цагийн дундаж, хамгийн ачаалалтай цаг, өгөгдөлгүй төлөв буцаана. |
| 8 | Хүлээгдэж байна. `devices.id` ба v2 `plans[].id`-г ашиглана. Доорх оноолт, түүхийн дүрмийг зөвшөөрч, админ оноолт ба газрын зураглалын UI-г шийдэх шаардлагатай. Одоогийн Android v1 гэрээ болон кафены түвшний хэмжилт хэвээр. |
| 9–10 | Хийгдсэн. Буруу `layout` бүх төлөвт 400. Өмнөх зураглал, төлөв, тэмдэглэл хадгалагдана. Layout 256 KiB, хүсэлт 272 KiB. |
| 11 | Үйлдвэрлэлийн зөвшөөрөл хүлээгдэж байна. Node файл, Worker KV, суурь загвар ба KV-гүй үеийн 503 хэвээр. [Тохируулах заавар](CLOUDFLARE_DEPLOYMENT.md#phase-135-trial-configuration-and-templates). |
| 12 | Хийгдсэн. Түүхэн recovery config-уудыг идэвхгүй болгосон. [R2 ба KV-г хадгалсан сэргээх заавар](R2_MEDIA_RUNBOOK.md#rollback). |

Frontend зөвшөөрөл хүлээгдэж буй ажлууд: хамтрах маягтын `required` ба `MIN_PHOTOS`, дараа нь зураг нэмэх болон хаяг/дүүрэг засах UI, тайланг шинэ endpoint-д холбох, trial бүртгэл хаалттай үед бүртгэлийн товч/тайлбар, GPS байхгүй кафены SVG байрлалыг ойролцоо гэж тэмдэглэх, байрлалгүй кафены чиглэл холбоосыг нуух. Газрын зургийн нээлттэй/хаалттай төлөвийг `open`-оор, мэдрэгчийн бэлэн байдлыг `live`-аар харуулна. Байршлын шинэчлэл одоогийн SSE, WebSocket, polling мэдээлэлд багтана. Үйлдвэрлэлийн GPS, медиа, өгөгдөлд өөрчлөлт хийгээгүй.

### Final review and release gates

The complete checked-in browser E2E suite passed all 19 checks after the approved waiting-state assertion update. The assertion checks that the scheduled-open café displays both its opening status and the absence of sensor readings. The following checks still submit measurements and verify live updates and the owner dashboard. The local review verdict is PASS. Requirement 8, frontend integration, production TEMPLATES provisioning and rollout remain pending their respective approvals.

The review fixed four backend defects. Owner signup and claim now commit together. Hourly reports select a device with an eligible people observation, including historical café assignments. An omitted floor plan or notes preserve the most recent save, and a conflicting Worker write fails without changing it. An oversized Node application-photo request now receives 413. The exact Ulaanbaatar midnight boundary was also verified.

Phase 13.5 initially passed 253 Node and 33 Cloudflare checks. The final review passed all 18 affected Node tests, all 4 follow-up checks after the upload fix, and all 34 Cloudflare checks. Fresh D1 initialization, historical gallery row retention through migration `0020`, and the obsolete recovery build guards were checked locally. Production verification is pending authorization. Follow the [rollout and templates checklist](CLOUDFLARE_DEPLOYMENT.md#phase-135-trial-configuration-and-templates) and [rollback procedure](R2_MEDIA_RUNBOOK.md#rollback).

### Requirement 8 proposal

- Give each plan a stable ID scoped to its café. Renaming or reordering a plan keeps its ID. Retire plan IDs with history and keep them reserved. Deleting an assigned plan requires an explicit unassignment or reassignment.
- Allow admin assignment only when both the device and plan belong to the same café. Record the actor and effective time with the change. Keep non-overlapping assignment intervals per device and end its current interval when the device moves cafés or the plan is retired.
- Resolve each accepted observation against those intervals using its validated observation time and the café recorded on the measurement. Store the resulting association with the durable measurement in the same transaction. Preserve the first accepted association on replay. Rows without an applicable assignment remain unassigned. Historic assignments and plan labels remain readable after moves or retirement.
- Keep Android v1 and the existing café-level views compatible. A plan-specific view should use one designated source per metric where sensors overlap, preserve real and simulated separation, and return no data when coverage is unknown. Seat availability requires an explicit seat observation. Approve the backend data model and the admin and plan UI before implementation.

[API гэрээ](PHASE11_API_CONTRACT.md#phase-135-backend-contract) · [OpenAPI](openapi.yaml)

Доорх хэсгүүд нь анхны хүсэлт ба өмнөх хэрэгжүүлэлтийн түүх.

## 1. Хамтрах маягт (`POST /api/v1/applications`)

Одоо `server/routes/partner.mjs` болон `cloudflare/partner.mjs` хоёулаа дараах талбаруудыг заавал
шаарддаг: `cafe_name`, `contact_name`, `phone`, `email`, `district`, `category`, `address`, `hours`,
`description`, мөн 3–4 зураг. Тиймээс frontend эдгээр талбарыг бүгдийг нь хэвээр асууж байна.
Шалгалтыг тойрохын тулд хуурамч утга автоматаар бөглөхгүй.

| # | Хүсэлт | Яагаад |
|---|---|---|
| 1 | **`email` заавал биш болгох.** Утасны дугаар хангалттай. Ирсэн бол формат нь шалгагдсан хэвээр байна. | Ихэнх эзэмшигч утсаар холбогддог; и-мэйл нь маягтыг удаашруулна. `cafes.email` багана аль хэдийн `NOT NULL DEFAULT ''` тул схем өөрчлөх шаардлагагүй. |
| 2 | **`description` заавал биш болгох.** | Эзэмшигч тайлбарыг дараа нь самбараас (`PATCH /owner/cafes/:id` → `description`) нэмж чадна. |
| 3 | **Зургийг 0–4 болгох** (одоо 3–4). Мөн дараа нь нэмэх зам гаргах: жишээ нь `POST /owner/cafes/:id/application-photos`. | Утсаар маягт бөглөж байхад 3 зураг заавал авах нь саад болдог. Зураглалын баг зургийг дараа нь хүсэж болно. |
| 4 | **`category` ирээгүй үед `'Кафе'`-г анхдагч болгох.** | Одоогоор зөвхөн кафетай ажиллаж байна. Frontend «Кафе»-г урьдчилан сонгосон боловч сервер талд мөн анхдагч утга байвал аюулгүй. |

Эдгээр өөрчлөгдвөл frontend-д хийх зүйл: `js/features/partner/partner-form.js`-ийн `required` болон
`MIN_PHOTOS`-ийг тааруулах. Тест: `tests/browser.mjs` («partner form validation…»), `tests/e2e.mjs`.

## 2. Эзэмшигчийн самбар (`GET /api/v1/owner/cafes`)

| # | Хүсэлт | Яагаад |
|---|---|---|
| 5 | Эзэмшигч хаяг, дүүргээ засах боломж: `PATCH /owner/cafes/:id` нь `address`, `district`-г хүлээж авах. | Хаяг хоосон үед «Хаяг оруулаагүй — нэмэх» гэж засах газар руу чиглүүлэх боломжгүй байгаа тул одоогоор зүгээр нууж байна. |
| 6 | Төхөөрөмж бүрт `kind`-аас гадна энгийн нэр (жишээ нь «Лангууны утас») хадгалах. Одоо `label` хоосон үед frontend «Утас» гэж харуулж байна. | Эзэмшигчид ойлгомжтой. |
| 7 | Цагийн тайлангийн тусгай endpoint (`/owner/cafes/:id/report?range=today|yesterday|week`): цаг бүрийн дундаж хүн, хамгийн ачаалалтай цаг. | Одоо frontend нь `sensor-history?interval=60&since&until`-ийг ашиглан өөрөө тооцдог. Энэ нь ажилладаг ч 7 хоногийн хүсэлт том болох магадлалтай. |

## 3. Тэмдэглэл

- «Ирэх зочид», «захиалга» нь одоогоор `js/services/customer-adapter.js`-ийн **mock** адаптераас
  ирдэг. Тиймээс эзэмшигчийн дээрх картууд дээр **ДЕМО** гэж тэмдэглэсэн. Бодит API
  (`docs/PHASE11_API_CONTRACT.md`) холбогдсоны дараа шошго өөрөө алга болно.
- **Хийгдсэн** (§5-ыг үз): хөдөлгөөнт зураглалын өрөөний тохиргоо (орц, цонх, тайрсан булан, VIP өрөө,
  шинэ загвар) одоо `sanitizeLayout`-аар хадгалагдана. `overrides.door`, `overrides.windows`,
  `overrides.cuts`, `overrides.vip` болон `layout.look`-ийг зөвшөөрсөн. Шалгах дүрэм: хана дээр байх,
  шал дотор байх, өнгө `#rrggbb` хэлбэртэй байх.

## 4. Хөдөлгөөнт зураглал: чөлөөт объект, лангууны хэмжээ, кафены дизайн — хийгдсэн

> **Хийгдсэн.** Доорх хүсэлтүүдийг §5-д хийсэн. Доорх текстийг түүх болгон үлдээв.

Frontend одоо зураглалд чөлөөт объект (`layout.items`), захиалгын лангууны хэмжээ ба эргэлт
(`overrides.counter.w`, `.h`, `.rot`) болон кафе тус бүрийн дизайн файлыг (`js/simulation/designs/`)
дэмждэг. Backend-д хүрээгүй тул `sanitizeLayout` эдгээрийг хадгалахгүй. Одоогоор эдгээр нь дизайн
файлаар (засагчийн «Дизайн файл (JSON)») хадгалагдана. Админ сайтаас шууд хадгалдаг болгохын тулд:

- `layout.items`-ийг зөвшөөрөх. Шалгах дүрэм нь `js/simulation/catalog.js`-ийн `sanitizeItems`-тэй
  ижил: зөвхөн `CATALOG`-д байгаа `type`, `x` 0–800, `y` 0–520, `w`/`h` төрлийн min–max дотор,
  `rot` −180–180 бүхэл тоо, төрлийн `props` (int хязгаартай, select сонголтоос, text ≤ 30 тэмдэгт,
  өнгө `#rrggbb`), нийт ≤ 300 объект. Бусад түлхүүрийг хаях.
- `overrides.counter`-т `w`, `h` (100–360) ба `rot` (−180–180)-ийг зөвшөөрөх.
- Хэрэв серверт хадгалах бол дээрх 3-р хэсгийн `door`, `windows`, `cuts`, `vip`, `look`-ийг хамт зөвшөөрөх.
- Node ба Cloudflare (`cloudflare/worker.mjs`) хоёулаа ижил `sanitizeLayout` ашигладаг тул нэг
  өөрчлөлт хоёуланд нь хүрнэ. Хуучин `{ preset, overrides }` өгөгдөл хэвээр ажиллах ёстой.

## 5. Нэг кафед хэд хэдэн зураглал — хийгдсэн

Нэг кафед 1–6 тусдаа зураглал (жишээ нь «1-р давхар · Hall A», «1-р давхар · Hall B»,
«2-р давхар · Upstairs») хадгалах боломжтой болсон. Backend-ийн өөрчлөлт зөвхөн
`server/services/visualization.mjs`-д орсон. Шалгах дүрэм нь шинэ, DOM-гүй
`js/simulation/layout-sanitize.js` модульд байгаа бөгөөд Node, Cloudflare Worker, админ засагч гурвуулаа
үүнийг ашиглана.

- Route, auth, мэдээллийн сангийн схем, migration, seed, `wrangler*.jsonc`, `cloudflare/`, мэдрэгч, realtime-д
  өөрчлөлт ороогүй. Node (`server/routes/admin.mjs`) болон Worker (`cloudflare/worker.mjs`) хоёулаа
  `sanitizeLayout`-ийг өмнөх шигээ дууддаг.
- Хэлбэр: `{ version: 2, plans: [{ id, name, floor, order, layout }] }`. Зураглал бүрийн `layout` нь хуучин
  нэг зураглалын хэлбэр. Хязгаар:
  - 1–6 зураглал
  - `id` нь `[a-z0-9-]{1,24}`, давтагдахгүй
  - нэр ≤ 40 тэмдэгт
  - давхар −1…9 бүхэл тоо
  - нийт ≤ 256 KB
- Хязгаараас гарсан өгөгдлийг бүхэлд нь буцаана (`null`). Админ хадгалалт бүх төлөвт 400 авна (Phase 13.5).
- Нэг зураглалтай кафе хуучин хэлбэрээрээ хадгалагдана. Хуучин өгөгдлийг migration-гүйгээр, дахин
  бичихгүйгээр ашиглана. Хуучин `sanitizeLayout`-ийн хөлдөөсөн хуулбартай харьцуулсан тест
  (`tests/layout-sanitize.test.mjs`) хуучин өгөгдлийн үр дүн яг ижил гэдгийг баталдаг.

Цаашид backend-ээс хүсэх зүйлс:

| # | Хүсэлт | Яагаад |
|---|---|---|
| 8 | **Зураглал тус бүрийн мэдрэгч.** Төхөөрөмжийг (`devices`) кафены аль зураглалд (`plan_id`) байгаагаар нь холбож, хэмжилтийг зураглалаар нь гаргах. | Одоо хүний тоо зөвхөн кафены түвшинд байгаа. Зураглал дотор кафены тоог суудлын тоогоор хувааж дүрсэлдэг бөгөөд үүнийг «Нийт кафены хэмжилтээр» гэж бичдэг. Бодит хуваарилалт хийгээгүй. |
| 9 | `PUT /admin/cafes/:id/visualization`: `layout` ирсэн ч `sanitizeLayout` `null` буцаасан бол **үргэлж 400** буцаах. | Одоо 400 зөвхөн «Бэлэн» төлөвт гардаг. «Бэлтгэж байна» төлөвт буруу `layout` ирвэл хадгалсан зураглалыг `null` болгоно. Энэ нь өмнө нь ч ийм байсан. Админ засагч буруу өгөгдөл илгээдэггүй. |
| 10 | Зураглалын хүсэлтийн хэмжээний хязгаарыг (одоо Node ба Worker дээр 64 KB) 256 KB болгох. | 6 том зураглал (тус бүр 300 объект) 64 KB-аас давж магадгүй. Туршилтын кафены 3 зураглал 2.9 KB, Sunny Day-ийн дизайн 5 KB орчим байна. |

## 6. Зураглалын загварын сан (Cloudflare KV) — хийгдсэн

Админ «Загварын сан»-аас загвар нэмж, засаж, хуулж, устгах боломжтой болсон. Загварыг Cloudflare KV
(`TEMPLATES` binding) эсвэл локал Node сервер дээр `data/templates.json` файлд хадгална. Суурь «Минимал»,
«Артистик» загварууд `layouts.js`-д хэвээр үлдэж, KV байхгүй, хоосон эсвэл алдаатай үед нөөц болно.

Backend-ийн өөрчлөлт:
- **Шинэ модуль, route:**
  - `server/services/templates.mjs`: хадгалах модуль. Нэг модуль, KV эсвэл файл гэсэн хоёр backend-тэй.
  - `server/routes/templates.mjs` (Node) ба `cloudflare/templates.mjs` (Worker): ижил хариутай route-ууд.
  - `js/simulation/template-sanitize.js`: шалгах дүрэм.
- **Одоо байгаа файлд жижиг холболт:**
  - `server/app.mjs`: route бүртгэл, 2 мөр.
  - `cloudflare/worker.mjs`: route холболт, 3 мөр.
  - `server/services/visualization.mjs`: заавал биш `templateId` (≤ 40 тэмдэгт) хадгалах. Хуучин өгөгдлийн үр дүн яг ижил.
- **Хүрээгүй зүйлс:** auth, session, D1/SQLite схем, migration, мэдрэгч, WebSocket/SSE, Durable Objects,
  `package.json`.

KV namespace-ийг орчин бүрт тусад нь тохируулна:

| Орчин | Тохиргоо | `TEMPLATES` namespace |
|---|---|---|
| Локал хөгжүүлэлт, тест | `wrangler.dev.jsonc` (хөгжүүлэгчийн аккаунт `6888b98e…`, worker `livespace-dev`) | `802c68b8a7d64f11a5d7257e8da3b5a7`. `--local` үед зөвхөн `.wrangler/` доторх локал хуулбар хэрэглэгдэнэ |
| `npm run test:cloudflare` | `wrangler.jsonc` + локал stub (`unstable_dev({ kv })`) | бодит ID ашиглахгүй |
| Production | `wrangler.jsonc` (аккаунт `9e5256db…`) | **одоогоор байхгүй**. Binding нэмээгүй тул зөвхөн суурь загвар харагдана, бичих хүсэлт 503 буцаана |
| Recovery | `wrangler.recovery.jsonc`, `wrangler.phase72-recovery.jsonc` | Phase 13.5-аас ашиглахгүй. KV ба R2 binding-тэй баталгаажсан хувилбарыг сонгоно. |

| # | Хүсэлт | Яагаад |
|---|---|---|
| 11 | **Production аккаунтад (`9e5256db…`) `TEMPLATES` namespace үүсгэх** (`npx wrangler kv namespace create TEMPLATES`). Гарсан ID-г `wrangler.jsonc`-ийн `kv_namespaces`-д нэмэх. | Worker зөвхөн өөрийн аккаунтын KV-г холбож чадна. Хөгжүүлэлтийн namespace (`802c68b8…`) өөр аккаунтад байгаа тул production-д ашиглах боломжгүй. |
| 12 | Хэрэв `wrangler.phase72-recovery.jsonc` нь ижил route-уудыг deploy хийдэг хэвээр бол түүнд ямар ID өгөхийг шийдэх. | Энэ PR recovery тохиргоонд хүрээгүй. |

## 7. Админ кафег урьдчилан бүртгэх — хийгдсэн

Ихэнх кафе «Хамтран ажиллах» маягтаар (`POST /api/v1/applications`) өөрөө бүртгүүлдэг. Энэ зам хэвээр.
Үүнээс гадна LiveSpace баг кафег эхлээд бүртгээд, эзэмшигчийг нь дараа оноох боломжтой боллоо.

- **Шинэ route:** `POST /api/v1/admin/cafes`, Node (`server/routes/admin.mjs`) ба Worker (`cloudflare/worker.mjs`)
  дээр ижил дүрэм, ижил хариутай.
  - Хандах эрх: зөвхөн админ.
  - Заавал талбар: зөвхөн `name`.
  - Бусад талбарыг кафе засах үеийн дүрмээр (`cleanEdit` / `cleanCafe`) шалгана.
  - Эхлэх шат: `submitted`, `under_review`, `contacting` (анхдагч) эсвэл `visualization`.
    `active` болгохоос өмнө байршил, мэдрэгч хэрэгтэй тул шууд идэвхжүүлэх боломжгүй.
  - `status_history`-д «Админ бүртгэсэн» гэж бичигдэнэ.
  - `owner_email` заавал биш. Эзэмшигч оноох нь одоо байгаа `cafe-ownership` дүрмээр явна. Амжилтгүй бол кафе
    бүртгэгдсэн хэвээр үлдэж, шалтгаан нь `owner_error`-д ирнэ. Дараа нь `PUT …/owner`-оор оноож болно.
- **Хүрээгүй зүйлс:** схем, migration, auth, session, мэдрэгч, realtime. `cafes` хүснэгтийн бусад багана анхдагч утгатай тул
  migration шаардлагагүй.
- **UI:** админ → Кафенууд → «＋ Шинэ кафе бүртгэх» (`js/features/admin-dashboard/new-cafe.js`).
- **Тест:**
  - `tests/admin-cafes.test.mjs`
  - `tests/cloudflare.mjs`
  - `tests/e2e.mjs` («admin registers a café…»)

## 8. Админ кафены цэсийг засах — хийгдсэн

Админ дурын кафены цэсийг (ангилал, бүтээгдэхүүн, сонголт, бүтээгдэхүүний зураг) эзэмшигчтэй адилхан засаж чаддаг боллоо.
Өөр кафены эзэмшигч өмнөх шигээ хандаж чадахгүй (404).

- **`shared/business/write-authorization.mjs`:** шинэ `manage` эрхийн хүрээ нэмсэн. Энэ нь «кафены эзэмшигч эсвэл админ»
  гэсэн үг. Мөн өөрчлөлттэй нэг batch дотор шалгагддаг.
- **`shared/business/menu.mjs`, `menu-media.mjs`:** `owner` хүрээний оронд `manage` хүрээг ашигладаг болсон. Кафег шалгахдаа админыг
  зөвшөөрнө. Node ба Worker нэг сервисийг ашигладаг тул хоёуланд нь үйлчилнэ.
- **Хүрээгүй зүйлс:** урамшуулал, нөөц, сэтгэгдэл (`shared/business/common.mjs`). Тэдгээр нь эзэмшигчийнх хэвээр.
  Админы самбар дээр бусдын кафены «Урамшуулал» таб харагдахгүй.
- **UI:**
  - Админ → кафе → «Цэс» хэсэгт эзэмшигчийн цэс засагч нээгдэнэ.
  - Бүтээгдэхүүн бүр зурагтай карт хэлбэрээр харагдана: зураг, үнэ, ангилал, төлөв.
    Зураггүй бол «Засах, зураг нэмэх» гэсэн товч гарна.
- **Тест:**
  - `tests/admin-cafes.test.mjs`
  - `tests/e2e.mjs` («owner menu …» — зурагтай карт)

