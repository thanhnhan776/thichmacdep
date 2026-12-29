# XLSX catalog import contract

This contract describes the Misa workbook import and reconciliation. The source workbook is sensitive: never commit it, reproduce its product values, or use it as a test fixture. Documentation and fixtures use synthetic values only. The inspected export contained 275 populated rows with 275 unique codes, 204 parent references, and one obvious shipping/exchange-fee row. These are observations of that export, not guarantees for future files.

## Misa rows and columns

The Misa sheet has a title row, a header row, and data beginning on spreadsheet row 3. Merged cells are allowed only when confined to the title row; merged headers or data cells are rejected. Trailing blank rows are ignored. The importer reads the following columns by position:

| Column | Meaning |
| --- | --- |
| A | Mã hàng hóa (product code) |
| B | Mã hàng hóa cha (parent product code) |
| G | Tên hàng hóa |
| H | Nhóm hàng hóa (category) |
| I | Đơn vị tính |
| J | Giá bán |
| L | Thương hiệu |
| Z | Mô tả |
| AC | Hình ảnh |

Codes must be nonempty text; preserve their spelling and leading zeroes. Identity is the normalized Mã hàng hóa code, not name similarity or row number. Normalization applies Unicode NFC, trims surrounding whitespace, and compares case-insensitively using Vietnamese locale rules. Duplicate normalized codes are errors. Price must be a nonnegative safe-integer VND amount; exact decimal text with only zero fractional digits is accepted. Invalid values block the preview.

The H-column `Nhóm hàng hóa` value is a Misa category **code**, not a category name or customer-facing label. The importer accepts only this explicit mapping:

| Misa code (source value) | Customer-facing category label |
| --- | --- |
| `NHH000001` | Áo khoác |
| `NHH000002` | Sơ mi |
| `NHH000003` | Áo kiểu |
| `NHH000004` | Chân váy |
| `NHH000005` | Quần dài |
| `NHH000006` | Áo dài |
| `NHH000007` | Đầm |

Codes are used for import identity and mapping only; show the mapped name as the category label. Unknown codes, invalid or ambiguous mapping input, and conflicting parent/child category codes are visible validation errors. Do not guess a mapping or expose a code as a label.

## Cleanup and parent-child variants

The known PSDH shipping/exchange-fee row and the exact Misa product codes `CKTM` and `CPMH` are cleanup candidates, not catalog products. The importer flags the exact configured codes (case-insensitively) and recognizable shipping/exchange-fee names, and excludes those rows from mapped products. Operators must review candidates in preview; matching existing catalog records are not automatically deleted. Do not encode or publish other private workbook values.

Column B explicitly determines parent-child relationships. Codes, not similar names, define the group. A parent row has no parent code; child rows point to its code. Missing parents, self-parenting, nested parent chains, and ambiguous normalized codes are errors. A child name whose final ` - SIZE` segment has a prefix matching its parent's name supplies a size label (for example synthetic `Demo Shirt - M`); otherwise the child remains a variant without an inferred size. Duplicate recognized sizes are errors. A parent with children becomes one product with child variants; a parent without children is represented as a product with a single variant using the parent code. Do not infer additional children or groups from name resemblance.

## Images

Image values may contain multiple URLs separated by commas, semicolons, or newlines. Each URL must be HTTPS and use an approved Misa host: `misa.vn` or a subdomain of it, or the exact host `eshopappg3.misacdn.net`. Credentials, non-default ports, fragments, host lookalikes, and unsafe query parameters are rejected. `misa.vn` hosts must have no query string. The Misa CDN endpoint must have exactly `type=3`, `dbId=<UUID>`, and `name=<UUID>.jpg`, each once; arbitrary extra or duplicate parameters are rejected. URLs are validated locally only: the importer never fetches an image from the server. Stored source URLs can expire, and browser display requests disclose viewer network information to the image host.

## Ownership and reconciliation

Misa owns imported source fields: source code/SKU, product and variant names, brand, active status, and Misa image links from parent and child rows. The exact Misa brand value `THÍCH MẶC ĐẸP` is displayed as `Thích Mặc Đẹp`; other brand casing is preserved. Misa prices and inferred size attributes are used when creating new products or variants, but existing product and variant price/size fields are preserved on update. Website/editorial ownership remains separate: website settings (SEO, visibility, marketing, featured status, and ordering), editorial descriptions/custom names, and stable slugs/IDs are preserved on updates. Existing product and variant IDs are retained when identity matches. When Misa provides one or more image URLs, obsolete XLSX-owned URLs (including prior KiotViet URLs) are removed safely. When Misa provides no image URLs, existing images and their ownership links are left unchanged. Editorial/shared images, R2-backed images, and images assigned to variants are preserved.

Reconciliation first matches the Misa product-code mapping. A unique existing SKU/code match may establish a mapping when no Misa mapping exists; conflicting or non-unique identity matches fail closed for manual resolution. Variant identity uses the child code, with parent code for a standalone product. Never relink an unrelated product or silently split/merge a group. Reimporting unchanged input is idempotent.

Mapped categories are reconciled by normalized name. When exactly one existing category has the mapped name, its category ID and slug are retained; otherwise a new category is created. Ambiguous existing matches or conflicting category data fail visibly rather than selecting or duplicating a category.

For a matched product with a resolved Misa category, apply replaces that product's existing `product_category` links with the resolved category link. The schema has no ownership provenance for those links, so the approved Misa source migration treats the links on matched products as replaceable; it cannot distinguish or promise to preserve links created by another source. Products without a resolved category do not get a guessed assignment.

## Preview and stale candidates

An authorized administrator must review a read-only preview before applying. Preview resolves category codes to mapped names and reports proposed category and product-category relationship changes, alongside validation errors, cleanup candidates, proposed products and variants, and `added`, `updated`, `unchanged`, or stale/deleted-candidate states. Unknown, ambiguous, or conflicting category input is a visible error; validation or identity errors block the entire import, with no partial writes. Preview carries a catalog snapshot, and apply rejects a changed/stale snapshot and rechecks after acquiring the import lock.

Existing source-owned products absent from an authoritative input, and products explicitly excluded as cleanup candidates, are reported as stale candidates for **manual review only**. They are not deleted, deactivated, or otherwise changed automatically. Missing workbook rows are not deletion instructions. Confirmation applies only validated source-owned changes; failures leave catalog and settings unchanged.

## File safety

Formula cells, including cached formula results, are unsupported and must be reported rather than evaluated or trusted. Missing/ambiguous columns, unsupported workbook structures, invalid cell types, unreadable files, and resource-limit violations are file-level errors. Parsed values and row numbers remain untrusted: the server independently enforces limits and revalidates input and authorization. Do not log workbook contents or expose sensitive rows to unauthorized users.
