WC-1 error-log.ts:47 catalog token logged in clear (request log, errors sink, client errors); redaction regex lacks catalog and /shop/. RS-668 high
WC-2 publicCatalog.ts:184 photo route serves original bytes with EXIF (GPS) when no ?w (viewer uses 1600/3200 -> bare URL) or resize fails. RS-670/673 medium
WC-3 ShopApp.tsx:39 setLang(systemLang()) persists to /api/me for signed-in manager (race). RS-668 low
WC-4 publicCatalog.ts:239 anonymous offer linked to existing customer by email alone; alert says Customer (existing). RS-670 low
WC-5 publicCatalog.ts:180 photo route memory pinning DoS (buffer before semaphore). RS-673 low
WC-6 publicCatalog.ts:178 listed photos refused by mime check (image/jpg, .jfif) -> broken thumbnails. RS-673 low
WC-7 catalogLink.ts:39 enable/rotate read-modify-write race can restore revoked token; first-mint race. RS-668 low
