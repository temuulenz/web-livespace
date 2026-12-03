# Example photographs

All example photographs are real photographs from [Unsplash](https://unsplash.com). The [Unsplash License](https://unsplash.com/license) allows free commercial use with no attribution required. They were downloaded on 2026-11-30, cropped to the existing sizes and saved as WebP.

The site uses them only as examples. A café's own photos always come first:

1. the cover photo uploaded by the owner;
2. otherwise the first gallery photo;
3. otherwise a menu photo, in the nearby-café cards;
4. otherwise these examples.

Every example is labelled: «Жишээ зураг» or «Жишээ зураглал» on café pictures, and «Жишээ» on menu items.

## Café pictures (`js/features/home/`)

The file names and pixel sizes did not change, so layouts and code need no change.

| File | Size | Photo |
| --- | --- | --- |
| `cafe-cartoon.webp` | 1200×800 | [Cozy booth seating with warm lighting](https://unsplash.com/photos/FtZC0-cWyMc) |
| `cafe-cartoon-small.webp` | 640×427 | same as above |
| `cafe-pastry-cartoon.webp` | 900×507 | [Croissants on display](https://unsplash.com/photos/TG77ANwm3MQ) |
| `cafe-dessert.webp` | 1280×720 | [Slice of cake near cup on table](https://unsplash.com/photos/QbNaVnyMmfw) |
| `cafe-dessert-card.webp` | 560×315 | [A slice of chocolate cake on a plate](https://unsplash.com/photos/gZ7JK_wpFrY) |
| `cafe-bakery-desktop.webp` | 1200×800 | [Sliced cake near cappuccino](https://unsplash.com/photos/qFpIQMc33VM) |
| `cafe-interior-desktop.webp` | 720×480 | [Dimly lit cafe interior with tables and chairs](https://unsplash.com/photos/iuOjmlOu88o) |
| `cafe-work-desktop.webp` | 1280×720 | [People work on laptops in a cozy coffee shop](https://unsplash.com/photos/pqltPFdZaUw) |

## Menu items (`js/features/menu/photos/`, 232×176)

The kind is guessed from the category or product name (`menuPlaceholder` in `js/features/menu/menu-view.js`).

| File | Kind | Photo |
| --- | --- | --- |
| `coffee.webp` | кофе, латте, … (default) | [A cup of coffee on a saucer on a wooden table](https://unsplash.com/photos/1iqbgfUOGFM) |
| `tea.webp` | цай, tea | [White ceramic teacup on brown wooden table](https://unsplash.com/photos/3hRRT4qztzs) |
| `drink.webp` | ундаа, cold drinks | [Glass cup filled with ice latte](https://unsplash.com/photos/L-sm1B4L1Ns) |
| `dessert.webp` | амттан, бялуу, … | [Slice of cake near cup on table](https://unsplash.com/photos/QbNaVnyMmfw) |
| `food.webp` | хоол, сэндвич, … | [Sandwich served on white ceramic plate](https://unsplash.com/photos/j6AVTssusro) |
| `pastry.webp` | талх, круассан, … | [Croissants on display](https://unsplash.com/photos/TG77ANwm3MQ) |

The old file names `cafe-cartoon*` and `cafe-pastry-cartoon` were kept on purpose, so tests and other branches that reference them keep working. They now hold photographs.
