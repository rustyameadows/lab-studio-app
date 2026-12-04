# Filament catalog coverage

On December 4, 2026 the offline catalog contains 387 branded material lines from the eight makers below, plus a generic entry for unlabeled material. A line represents a named product such as Panchroma Matte PLA. Standard filament, refills, older packages and different strand diameters can share that line. The catalog includes discontinued listings that help identify filament someone already owns.

| Maker | Product lines | Strand diameters recorded (mm) | Manufacturer evidence |
| --- | ---: | --- | --- |
| Bambu Lab | 48 | 1.75, 2.85 | US and global product options, color tables and technical sheets. [TPU 75A](https://us.store.bambulab.com/products/tpu-75a-2-85mm) |
| ELEGOO | 41 | 1.75 | US product options and printing data sheets. [US filament catalog](https://us.elegoo.com/collections/filaments) · [Technical sheets](https://wiki.elegoo.com/en/filaments-resins/filaments/technical-data-sheet) |
| eSUN | 76 | 1.75 | Global product charts and refill selections supplemented by official retail listings. The 2024 manual also mentions 2.85 mm across the range. The reviewed storefronts identify individual 1.75 mm products. [Filament index](https://www.esun3d.com/filaments) · [2024 manual](https://www.esun3d.com/uploads/eSUN-3D-Product-Manual2024.pdf#page=30) |
| HATCHBOX | 27 | 1.75, 3.00 | Individual product titles, shade listings, SKUs and barcodes. The product page supplies the nozzle range when recommendations vary by shade or package. [Filament index](https://www.hatchbox3d.com/collections/types?q=3d-filament) · [Black PLA](https://www.hatchbox3d.com/products/3d-pla-1kg1-75-blk) |
| OVERTURE | 26 | 1.75 | Storefront variants list the color, diameter and package. [ABS product options](https://overture3d.com/products/overture-abs-filament-1-75mm) |
| Polymaker | 80 | 1.75, 2.85 | Storefront variant combinations include product codes, package revisions and 2.85 mm lines marked for discontinuation. [PolyLite PLA](https://shop.polymaker.com/products/polylite-pla) |
| Prusament | 23 | 1.75 | Material guides link shades to their product listings and supply printer guidance. [Prusament materials](https://prusament.com/materials/) |
| SUNLU | 66 | 1.75, 2.85, 3.00 | Storefront selections identify packaged variants. Material guides also list line-wide gauges and color charts. [PLA material guide](https://www.sunlu.com/products/pla-3d-printing-filament) |

## Reading a label

Search for a manufacturer product code, SKU or UPC when the catalog includes it. For example, `56501` identifies Bambu Lab TPU 75A in Grass Green, with a 2.85 mm strand and a manufacturer color of `#7CCC6C`. Its technical sheet gives a nozzle range of 200–250 °C and a bed range of 30–35 °C. Bambu specifies the matching 2.85 mm hardware. [Bambu Lab TPU 75A](https://us.store.bambulab.com/products/tpu-75a-2-85mm)

Named retail options keep their product links and the colors offered for that diameter and package. SUNLU's PLA guide lists three diameters alongside a family color chart. For diameters without a verified retail pairing, the inspector shows the chart separately and allows the owner to enter the shade on their own label. The catalog preserves 3.00 mm and 2.85 mm as distinct nominal strand sizes. Stock and regional availability can change after this snapshot.

Display chips use a published color value, a sample from a manufacturer swatch, or a labeled estimate. A neutral preview identifies a shade for which the catalog lacks usable color data. A single preview color can only approximate effects such as gradients, translucent materials and coextrusions. The inspector includes published component colors where available. Spool shapes and measurements also distinguish published dimensions from visual estimates.

## Choosing a color and carrier

Choose a named swatch to recolor the preview. Swatches with several published color values show each component. The plus tile opens a custom color choice. The package tiles show the empty carrier. A refill with a cardboard core shows the bare tube, and a coreless refill has its own label. Generic loose filament defaults to **No packaging**. **Unknown package** records uncertainty about an owned spool.

ELEGOO package assignments follow the manufacturer's listing and variant photos. For example, PLA Matte has a kraft three-window cardboard reel and a separate white reusable spool, while PLA Basic has reusable-spool and refill options. Dark printed cardboard, clear molded reels and larger spools have separate profiles. Printed artwork and dimensions are illustrative where measurements are unavailable. [PLA Matte cardboard edition](https://us.elegoo.com/products/pla-matte-filament-1-75mm-colored-1kg) · [PLA Matte reusable edition](https://us.elegoo.com/products/pla-matte-reusable-spool) · [PLA Basic options](https://us.elegoo.com/products/pla-basic-filament-1-75mm-colored-1kg)

## Reel appearance audit

The December 4, 2026 review covers all 387 branded material lines. Each diameter and package option records a finding for each contributing manufacturer listing in `package_references`. The inspector links to a representative package photograph or to the pictured spool family and its specification. A reference can show a different filament color. Drawings approximate the photographs, including hub geometry, openings and printed graphics. Production runs can differ.

| Maker | Material lines | Diameter and package options | With a reel or refill reference | Appearance unverified |
| --- | ---: | ---: | ---: | ---: |
| Bambu Lab | 48 | 78 | 74 | 4 |
| ELEGOO | 41 | 49 | 49 | 0 |
| eSUN | 76 | 100 | 95 | 5 |
| HATCHBOX | 27 | 36 | 36 | 0 |
| OVERTURE | 26 | 45 | 45 | 0 |
| Polymaker | 80 | 161 | 161 | 0 |
| Prusament | 23 | 34 | 28 | 6 |
| SUNLU | 66 | 199 | 78 | 121 |

Of the 136 unverified options, 119 are SUNLU diameter specifications without a documented retail pairing. A filament-only preview and an explicit label identify these cases and the remaining unresolved editions. The model view, empty carrier picker, saved library and exported catalog use the same profile assignments.

Bambu's PLA Pure in-box photograph shows a light perforated reel and a separate paper-core refill. The PLA-CF gallery depicts translucent flanges. PPA-CF and PPS-CF have dark cardboard flanges with a kraft reverse. [PLA Pure packaging](https://store.bblcdn.com/s7/default/d9169957dc2f414dbbf555a00afa7ac8/In_the_Box_3.jpg) · [PLA-CF gallery](https://store.bblcdn.com/s7/default/76ac0e43dd454e57bad0a0b9c83d5b6d/Group2191.png)

For HATCHBOX, individual color listings distinguish closed-face, clear, perforated and windowed reels. Polymaker listings distinguish kraft, dark Fiberon, Panchroma, specialty editions and molded large-format spools. The 750 g cardboard reel uses Polymaker’s published 50.6 mm width. Prusament listings identify the locking OpenPrintTag design and compatible refill separately from older paper-core editions. [Polymaker spool dimensions](https://wiki.polymaker.com/polymaker-products/about-polymaker/polymaker-faq) · [Prusament spool redesign](https://blog.prusa3d.com/the-openprinttag-is-here-a-brand-new-nfc-tag-standard-for-smart-filament-is-now-shipped-with-a-new-redesigned-prusament-spool_123878/)

## Printing and ownership

The inspector links the manufacturer page or technical sheet for a product. Published nozzle and bed recommendations appear when they can be tied to the material or selected listing. Speed-dependent settings and equipment requirements can be checked in the linked guide. Printer, nozzle, build surface and the owner's calibration determine the final slicer settings.

Looking up a filament through the UI or MCP works with an empty library. Saving a new filament records ownership and preserves the material ID, shade and diameter. A printed package's nominal net weight describes a retail offering. Remaining grams and shelf location are separate, optional observations for a particular owned spool.
