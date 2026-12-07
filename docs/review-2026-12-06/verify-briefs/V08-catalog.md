# Batch V08: public buyer catalog (RS-668 7b40170b, RS-669 a694c6dc, RS-670 9a798f06, RS-673 915dfcaf; on main)
Context: unauthenticated routes in apps/backend/src/routes/publicCatalog.ts (/api/public/catalog/:token, /:token/photos/:tag, /:token/offer); link in apps/backend/src/lib/catalogLink.ts (workspace_settings key public_catalog = {enabled, token}); shop UI apps/frontend/src/ShopApp.tsx, lib/shop.ts.

## WC-1  apps/backend/src/lib/error-log.ts:47, 73; callers index.ts ~150 (request log path), ~566 (error sink), routes/clientErrors.ts ~45
Claim: the catalog token is logged in clear: PUBLIC_SECRET_PREFIX covers only /api/public/(vendor|shippo|shipping)/ and PORTAL_PATH_RE only /v/ and /s/, not /api/public/catalog/<token> or /shop/<token>. Every catalog read/photo/offer request line and client-error hrefs carry the token to stdout (Railway logs) and errors.jsonl. Rotation is the only revocation.
Proposed fix: add catalog to the prefix and shop to the portal regex; tests.

## WC-2  apps/backend/src/routes/publicCatalog.ts:166-185; apps/frontend/src/lib/shop.ts:60; ShopApp.tsx ~458; lib/image-shrink.ts ~65, ~101; routes/scan.ts ~107; routes/webSubmissions.ts ~375-379
Claim: the photo route returns stored bytes verbatim when ?w is absent or not 320/800 (the shop's full-screen viewer requests 1600/3200, for which photoUrl returns the bare URL) or when resize fails/times out. Stored originals keep EXIF (uploads under the size cap are stored untouched; label scans never re-encoded; ram4cash seller photos copied onto PO lines) -> GPS location, capture time, device of staff/seller photos exposed to anyone with the link, cached public 1 day.
Proposed fix: always re-encode (sharp .rotate(), strip metadata); add a large width; 503 instead of original on failure.

## WC-3  apps/frontend/src/ShopApp.tsx:39; lib/i18n.tsx ~6855 (setLang persists when user loaded); lib/auth.tsx ~168; main.tsx ~36 AuthProvider; ShareCatalogButton.tsx ~81
Claim: opening the shop in a signed-in tab (Share catalog > Open catalog) runs setLang(systemLang()) which PATCHes /api/me {language} if the user has loaded -> the manager's profile language is overwritten (race with chunk load).

## WC-4  apps/backend/src/routes/publicCatalog.ts:239-244; lib/catalogCustomer.ts:12-14; lib/webLeadAlert.ts ~59; DesktopWebSubmissions.tsx ~399
Claim: an anonymous offer is linked to an existing customer purely by the email typed; alert says "Customer: <name> (existing)" and the inbox hides Save as customer -> a stranger can pose as a known buyer.

## WC-5  publicCatalog.ts:126, 162, 180, 185; lib/r2.ts ~154; image-shrink.ts ~30-32
Claim: photo route buffers the whole R2 object before waiting for the 2-slot resize semaphore (10 s wait) and copies it again; rate limit is 600 req/min per address with no concurrency cap -> a few addresses can pin GBs and OOM the single backend container.

## WC-6  publicCatalog.ts:157-160, 178-179; lib/publicCatalog.ts ~88-94; lib/settings.ts ~43/52 ('image/jpg' allowed); evidence.ts ~406/451
Claim: the catalog lists photos the photo route then 404s: stored mime 'image/jpg' (allowed at upload) or label-scan keys with .jfif/no extension aren't in SERVED_MIME -> broken thumbnails (often images[0]).

## WC-7  apps/backend/src/lib/catalogLink.ts:26-47
Claim: set enabled / rotate token / first-use mint are read-then-blind-overwrite without lock; concurrent Turn off + New link can restore the revoked token; two first GETs mint two tokens.

## WX-3  deploy/railway-sync/scrub.sql (whole file) vs lib/catalogLink.ts ~25-31, ~52-55
Claim: the nightly prod->dev restore copies workspace_settings.public_catalog {enabled, token} (plaintext) to dev and scrub.sql never clears it, so anyone with dev DB access gets prod's live catalog token (valid against prod). scrub.sql's header says every live credential is cleared there. Check scrub.sql and sync.sh for any workspace_settings handling.
