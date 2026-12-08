# Customs ML Cost Tagging & Volumetric (KG + CBM) Calculation Specification

## 1. Per-KG & Per-CBM Rate Extraction (`ml_customs/tag_shipments_db.py`, `ml_customs/predict_engine.py`)
For each historical BOE item under a given 8-digit HSN code:
- **Per-KG Cost Rate**: `cost_per_kg = total_duty_inr / qty_kgs`
- **Cargo Volumetric Density**: `density_kg_per_cbm = clamp(shipment_gross_wt / shipment_cbm, 60.0, 950.0)` (default `245.0 kg/m³` when container CBM is missing)
- **Per-CBM Cost Rate**: `cost_per_cbm = cost_per_kg * density_kg_per_cbm` (or `actual_boe_total_duty / shipment_cbm` for settled BOE shipments)

## 2. Historical Benchmarks & Touch Frequency
For both **Weight (`KG`)** and **Volume (`CBM`)**, the engine computes across matching historical records:
- **Minimum Rate & Touch Count**: `pastMinPerKg` (`minTouchCount`), `pastMinPerCbm` (`minCbmTouchCount`)
- **Average Rate & Sample Count**: `pastAvgPerKg` (`avgSampleCount`), `pastAvgPerCbm` (`avgCbmSampleCount`)
- **Maximum Rate & Touch Count**: `pastMaxPerKg` (`maxTouchCount`), `pastMaxPerCbm` (`maxCbmTouchCount`)
- **Estimated ML Rate (Always Shown — Never Expose Actual BOE Externally)**:
  - Both Delivered containers/receipts AND Undelivered warehouse receipts display `ESTIMATED_ML` (`todayEstimatedPerKg`, `todayEstimatedPerCbm`, `estimatedTotalDutyInr`), with `deliveryStatus: "DELIVERED"` when delivered. Historical BOE duty records stay strictly internal for ML training.

## 3. Total Amount Calculation (MIN, AVG, MAX Multiplied by Weight & CBM)
For each receipt/item with weight `W_kg` and volume `V_cbm`:
- **KG-Wise Totals**:
  - `minTotalKgInr = pastMinPerKg * W_kg` (Minimum multiplied by weight)
  - `avgTotalKgInr = pastAvgPerKg * W_kg` (Average multiplied by weight)
  - `maxTotalKgInr = pastMaxPerKg * W_kg` (Maximum multiplied by weight)
  - `estimatedTotalDutyInr = displayCostPerKg * W_kg`
- **CBM-Wise Totals**:
  - `minTotalCbmInr = pastMinPerCbm * V_cbm` (Minimum multiplied by CBM)
  - `avgTotalCbmInr = pastAvgPerCbm * V_cbm` (Average multiplied by CBM)
  - `maxTotalCbmInr = pastMaxPerCbm * V_cbm` (Maximum multiplied by CBM)
  - `todayTotalCbmInr = displayCostPerCbm * V_cbm`

All metrics (`KG` + `CBM`, `MIN` / `AVG` / `MAX`, Total Amounts, and Ratios) are synced to MongoDB (`shipments`, `warehousereceipts`, `customs_ml_cost_tags`), cached in `ml_customs/data/item_cost_tags.json`, computed live for brand-new receipts in `lib/costTagLookup.ts`, and rendered directly inside the Sales Head & Operations Head Remarks columns (`components/RemarkTagsStrip.tsx`).
