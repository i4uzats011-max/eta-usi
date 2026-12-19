# 01 — China Warehouse Sync & Excel Upload Auto-Recovery Audit

**Date:** 2026-12-18  
**Scope:** Uncommitted working-tree changes in `git status`:
- `app/api/upload/route.ts`
- `components/LoaderHub.tsx`
- `lib/chinaSyncEngine.ts`
- `lib/chinaWarehouseClient.ts`

---

## Summary of Changes Observed

1. **IPv4 HTTP/HTTPS Client (`lib/chinaWarehouseClient.ts`)**
   - Added `requestIpv4Once` using Node's `http` / `https` modules with `keepAlive: true` agents (`ipv4HttpsAgent`, `ipv4HttpAgent`, `maxSockets: 12`) to replace/wrap standard `fetch` calls in `fetchWithRetry`.

2. **Cross-Account Fallback in Single Receipt Fetch (`lib/chinaSyncEngine.ts`)**
   - Updated `fetchSingleReceiptFromChina` to check the requested warehouse(s) first, and if no match is found and `targetWh !== 'ALL'`, automatically fall back to the remaining portal warehouses (`['RS-21', 'KS-29', 'AS-14', 'YW-55']`).
   - Updated the not-found error message to explicitly list all four portal accounts (`RS-21 (GZ)`, `KS-29`, `AS-14 (YW)`, `YW-55`).

3. **Auto-Recovery & Auto-Inward on Excel Upload (`app/api/upload/route.ts`)**
   - Added `autoInwardMissing` form field handling (`formData.get('autoInwardMissing') === 'true'`).
   - Before throwing `"Receipt Not in DB Stock"`, if there are 1–15 missing receipts (`missingReceiptMetas.length > 0 && missingReceiptMetas.length <= 15`), `POST` runs `fetchSingleReceiptFromChina(m.receipt, 'ALL')` in parallel and registers any newly fetched `WarehouseReceipt` documents.
   - If `autoInwardMissing` is enabled, creates missing `WarehouseReceipt` entries directly from the uploaded Excel row data (inferring date from `rawDateVal` or receipt code pattern, translating Chinese commodity/marks, and populating quantity/weight/volume).

4. **LoaderHub UI Controls (`components/LoaderHub.tsx`)**
   - Updated `handleQuickFetchFromChina` to pass `'ALL'` instead of `undefined` when no specific warehouse is selected.
   - Updated `handleConfirmExcelUpload` to accept `forceAutoInwardArg` and append `autoInwardMissing: 'true'` when triggered.
   - Added a `✅ Inward from Sheet & Upload` button next to `⚡ Fetch from China` when `err.errorType === 'Receipt Not in DB Stock'`.

---

## Audit Notes & Checks Needed

- **Batch limit:** Auto-fetch in `app/api/upload/route.ts` only runs when `missingReceiptMetas.length <= 15`. Larger sheets with >15 missing receipts will skip live China portal lookup and rely on manual fetch or `autoInwardMissing`.
- **Verification:** TypeScript (`tsc --noEmit`) and runtime upload tests have not yet been executed in this audit step.
