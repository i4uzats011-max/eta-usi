from __future__ import annotations

import io
import os
import re
from datetime import datetime
from typing import Optional

import openpyxl
import pandas as pd
from openpyxl.drawing.image import Image as XLImage
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from PIL import Image as PILImage

from .config import ARTIFACTS_DIR, _WRITABLE_ROOT
from .llm_understanding import translate_chinese_item_nlp
from .parsers import get_warehouse_group, norm_text
from .pl_ci_engine import PL_CI_MODEL_PATH, PackingInvoiceModel
from .schemas import (
    CommercialInvoiceItemSchema,
    ContainerPackInvDocument,
    PackingListItemSchema,
    PartyDetailsSchema,
    SheetReconciliationSchema,
    SummaryLotSchema,
)

GENERATED_PL_CI_DIR = os.path.join(_WRITABLE_ROOT, "generated_pl_ci")
os.makedirs(GENERATED_PL_CI_DIR, exist_ok=True)

THIN_BORDER = Border(
    left=Side(style="thin", color="CBD5E1"),
    right=Side(style="thin", color="CBD5E1"),
    top=Side(style="thin", color="CBD5E1"),
    bottom=Side(style="thin", color="CBD5E1"),
)
HEADER_FILL_NAVY = PatternFill("solid", fgColor="1E3A8A")
HEADER_FILL_TEAL = PatternFill("solid", fgColor="0F766E")
HEADER_FILL_SLATE = PatternFill("solid", fgColor="334155")
TOTAL_FILL = PatternFill("solid", fgColor="E2E8F0")
HEADER_FONT = Font(bold=True, color="FFFFFF", size=10)
TITLE_FONT = Font(bold=True, color="0F172A", size=14)
BOLD_FONT = Font(bold=True, color="0F172A", size=10)
FILL_OK = PatternFill("solid", fgColor="DCFCE7")
FILL_WARN = PatternFill("solid", fgColor="FEF3C7")
FILL_ERR = PatternFill("solid", fgColor="FEE2E2")


def default_party_details(plan_id: str, source_file: str, lots: list[dict]) -> PartyDetailsSchema:
    """Build default Exporter & Consignee block based on warehouse group (Yiwu vs Guangzhou)."""
    wh_tokens = " ".join(l.get("warehouse_entry", "") for l in lots) + " " + os.path.basename(source_file)
    wh_group = get_warehouse_group(wh_tokens)
    if wh_group == "YIWU_GROUP":
        exporter_name = "PRECISE SOLUTIONS (HK) LIMITED"
        exporter_addr = (
            "EXPORTER: 精密解决方案（香港）有限公司\n"
            "PRECISE SOLUTIONS (HK) LIMITED\n"
            "ADD: UNIT 108, ROOM 701, BLOCK B, NEW MANDARIN CENTRE,\n"
            "14 SCIENCE MUSEUM ROAD, TSIM SHA TSUI, KOWLOON"
        )
    else:
        exporter_name = "EAST WEST TRADING COMPANY"
        exporter_addr = (
            "EXPORTER: 东西方贸易公司\n"
            "EAST WEST TRADING COMPANY\n"
            "ADDRESS: ROOM 701 UNIT 108 7/F TOWER B NEW MANDARIN PLAZA,\n"
            "14 SCIENCE MUSEUM ROAD, TSIM SHA TSUI, KOWLOON"
        )

    base_name = os.path.splitext(os.path.basename(source_file))[0]
    inv_no = f"USI-{re.sub(r'[^A-Za-z0-9_-]+', '_', plan_id).strip('_')}"
    return PartyDetailsSchema(
        exporter_name=exporter_name,
        exporter_address=exporter_addr,
        consignee_name="A S OVERSEAS",
        consignee_address=(
            "CONSIGNEE: A S OVERSEAS\n"
            "GROUND FLOOR, A-19, FIEE COMPLEX KARTAR TOWER, OKHLA\n"
            "INDUSTRIAL AREA ESTATE PHASE, NEW DELHI, SOUTH DELHI, DELHI, 110020\n"
            "GST : 07AJRPV8025C1ZV"
        ),
        consignee_gst="07AJRPV8025C1ZV",
        invoice_no=inv_no,
        date_str=datetime.now().strftime("%Y-%m-%d"),
        container_no=base_name,
    )


def _calibrate_invoice_rate(
    customs_name: str,
    uqc: str,
    net_wt_kg: float,
    quantity: float,
    sheet_rate: Optional[float],
    pl_ci_model: Optional[PackingInvoiceModel],
) -> tuple[float, str, float]:
    """
    Determine realistic USD Customs unit rate from trained `PackingInvoiceModel` (STOF ground truth),
    sheet unit price (bounded), or weight-calibrated fallback.
    Returns (unit_rate_usd, rate_source, confidence).
    """
    def _rate_ok(val: float) -> bool:
        if not (0.05 <= val <= 180.0):
            return False
        return uqc == "KGS" or quantity <= 5000 or (val * quantity) <= max(6000.0, max(net_wt_kg, 50.0) * 35.0)

    if pl_ci_model is not None:
        pred = pl_ci_model.predict_item(raw_en=customs_name)
        r = pred.get("final_rate_usd")
        if r and _rate_ok(float(r)):
            return round(float(r), 4), "LEARNED_STOF_MODEL", 0.95
        for s in pred.get("suggestions", []):
            if s.get("field") == "unit_rate_usd" and s.get("suggested"):
                sr = float(s["suggested"])
                if _rate_ok(sr):
                    return round(sr, 4), "SUGGESTED_STOF_MEDIAN", float(s.get("confidence", 0.7))

    if sheet_rate and _rate_ok(float(sheet_rate)):
        return round(float(sheet_rate), 4), "SHEET_CONVERTED_RATE", 0.75

    # Weight-calibrated customs valuation fallback (~$1.35/kg effective customs value floor)
    if uqc == "KGS" or quantity <= 0:
        return 1.35, "WEIGHT_CALIBRATED_FALLBACK", 0.60
    est = (max(net_wt_kg, 1.0) * 1.35) / max(quantity, 1.0)
    est = max(0.08, min(est, 45.0))
    return round(est, 4), "WEIGHT_RATIO_ESTIMATE", 0.60


def _club_repeating_receipt_items(items: list[PackingListItemSchema]) -> list[PackingListItemSchema]:
    """
    Club repeating box-by-box rows WITHIN the same (sheet_name, receipt_no, marka) bunch when they share
    the same (customs_name, hsn_code, uqc) — e.g. 17 boxes of PROXIMITY SWITCH ACCESSORIES in NK 17 or
    66 model rows of TEMPERED GLASS SCREEN GUARD in AYUSH PRO 331 — while keeping distinct items in a
    multi-item receipt bunch separate for customs clearance & stock audit.
    """
    if len(items) <= 1:
        return items

    grouped: dict[tuple, PackingListItemSchema] = {}
    models_by_key: dict[tuple, list[str]] = {}
    imgs_by_key: dict[tuple, list[str]] = {}
    formulas_by_key: dict[tuple, list[str]] = {}
    counts_by_key: dict[tuple, int] = {}
    order: list[tuple] = []

    for it in items:
        # Never club across different shared_package_groups if they are distinct pallet sub-items with different names
        key = (
            it.sheet_name.strip().upper(),
            it.receipt_no.strip().upper(),
            it.marka.strip().upper(),
            it.customs_name.strip().upper(),
            it.hsn_code.strip(),
            it.uqc.strip().upper(),
        )
        all_imgs = list(it.all_image_paths)
        if it.web_image_path and it.web_image_path not in all_imgs:
            all_imgs.insert(0, it.web_image_path)

        if key not in grouped:
            grouped[key] = it.model_copy(deep=True)
            models_by_key[key] = [it.model_no] if it.model_no else []
            imgs_by_key[key] = all_imgs
            formulas_by_key[key] = [it.cbm_calc_formula] if it.cbm_calc_formula else []
            counts_by_key[key] = 1
            order.append(key)
        else:
            g = grouped[key]
            counts_by_key[key] += 1
            g.party_ctn = round(g.party_ctn + it.party_ctn, 2)
            g.loaded_ctn_alloc = round(g.loaded_ctn_alloc + it.loaded_ctn_alloc, 2)
            g.total_pcs = round(g.total_pcs + it.total_pcs, 2)
            g.billing_qty = round(g.billing_qty + it.billing_qty, 2)
            g.net_wt_kg = round(g.net_wt_kg + it.net_wt_kg, 2)
            g.gross_wt_kg = round(g.gross_wt_kg + it.gross_wt_kg, 2)
            g.loaded_net_wt_alloc = round(g.loaded_net_wt_alloc + it.loaded_net_wt_alloc, 2)
            g.loaded_gross_wt_alloc = round(g.loaded_gross_wt_alloc + it.loaded_gross_wt_alloc, 2)
            g.total_cbm = round(g.total_cbm + it.total_cbm, 4)
            g.loaded_cbm_alloc = round(g.loaded_cbm_alloc + it.loaded_cbm_alloc, 4)
            if g.loaded_ctn_alloc > 0:
                g.pcs_per_ctn = round(g.total_pcs / g.loaded_ctn_alloc, 2)
            if not g.saved_image_path and it.saved_image_path:
                g.saved_image_path = it.saved_image_path
            if not g.image_embed_path and it.image_embed_path:
                g.image_embed_path = it.image_embed_path
            if not g.web_image_path and it.web_image_path:
                g.web_image_path = it.web_image_path
            if it.model_no and it.model_no not in models_by_key[key] and len(models_by_key[key]) < 6:
                models_by_key[key].append(it.model_no)
            for im in all_imgs:
                if im and im not in imgs_by_key[key] and len(imgs_by_key[key]) < 12:
                    imgs_by_key[key].append(im)
            if it.cbm_calc_formula and it.cbm_calc_formula not in formulas_by_key[key] and len(formulas_by_key[key]) < 3:
                formulas_by_key[key].append(it.cbm_calc_formula)

    out: list[PackingListItemSchema] = []
    for idx, key in enumerate(order, start=1):
        g = grouped[key]
        g.sr_no = idx
        if models_by_key[key]:
            g.model_no = ", ".join(models_by_key[key])[:80]
        g.all_image_paths = imgs_by_key[key]
        if not g.web_image_path and imgs_by_key[key]:
            g.web_image_path = imgs_by_key[key][0]
        if formulas_by_key[key]:
            g.cbm_calc_formula = " ; ".join(formulas_by_key[key])
        if counts_by_key[key] > 1:
            g.remarks.append(f"CLUBBED_{counts_by_key[key]}_BOX_ROWS")
        out.append(g)
    return out


def build_pack_inv_document(
    analysis: dict,
    pl_ci_model: Optional[PackingInvoiceModel] = None,
    party_details: Optional[PartyDetailsSchema] = None,
    include_unmatched_lp_lots: bool = True,
) -> ContainerPackInvDocument:
    """
    Transform raw workbook `analysis` into a Pydantic-validated `ContainerPackInvDocument`
    ready for Packing List & Commercial Invoice export.
    """
    if pl_ci_model is None:
        pl_ci_model = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()

    lots = analysis.get("loading_plan", [])
    party = party_details or default_party_details(analysis["plan_id"], analysis["source_file"], lots)

    summary_lots = [SummaryLotSchema(**lot) for lot in lots]
    recons = [SheetReconciliationSchema(**sr) for sr in analysis.get("sheet_reconciliation", [])]

    raw_pl_items: list[PackingListItemSchema] = []
    matched_lp_row_set = {r_idx for sr in recons for r_idx in sr.matched_lp_rows}
    matched_receipt_tokens = {
        tok.strip()
        for sr in recons
        for tok in (sr.receipt_no or "").split(",")
        if tok.strip()
    }

    sr_counter = 1
    for it in analysis.get("items", []):
        if it.get("cbm_source") == "SIDE_PHOTO_COMPONENT" or it.get("load_match_status") == "NOT_LOADED_IN_CONTAINER":
            continue
        alloc_ctn = float(it.get("loaded_ctn_alloc") or 0.0)
        party_ctn = float(it.get("ctn") or 0.0)
        shared_grp = str(it.get("shared_package_group") or "").strip()
        has_qty_or_wt = float(it.get("loaded_wt_alloc") or 0.0) > 0 or float(it.get("total_pcs") or 0.0) > 0
        if alloc_ctn <= 0 and not shared_grp and not has_qty_or_wt:
            continue

        scale = (alloc_ctn / party_ctn) if (party_ctn > 0 and alloc_ctn > 0 and abs(alloc_ctn - party_ctn) > 0.01 and not it.get("is_pallet")) else 1.0
        alloc_gross = round(float(it.get("loaded_wt_alloc") or (it.get("gross_wt_kg", 0.0) * scale)), 2)
        alloc_net = round(float(it.get("net_wt_kg", 0.0) * scale), 2)
        if alloc_gross > 0 and (alloc_net <= 0 or alloc_net > alloc_gross):
            alloc_net = round(alloc_gross * 0.90, 2)
        alloc_cbm = round(float(it.get("loaded_cbm_alloc") or (it.get("total_cbm", 0.0) * scale)), 4)
        alloc_pcs = round(float(it.get("total_pcs", 0.0) * scale), 2)
        if alloc_pcs <= 0 and alloc_ctn > 0:
            alloc_pcs = round(alloc_ctn * max(float(it.get("pcs_per_ctn") or 1.0), 1.0), 2)

        uqc = norm_text(it.get("uqc")) or "PCS"
        if uqc == "KGS":
            billing_qty = alloc_net
        elif uqc == "DOZ":
            billing_qty = round(alloc_pcs / 12.0, 2)
        else:
            billing_qty = alloc_pcs

        web_img = str(it.get("web_image_path") or "").strip()
        all_imgs = list(it.get("all_image_paths") or [])
        if web_img and web_img not in all_imgs:
            all_imgs.insert(0, web_img)

        raw_pl_items.append(
            PackingListItemSchema(
                sr_no=sr_counter,
                plan_id=analysis["plan_id"],
                sheet_name=it.get("sheet_name", ""),
                row_idx=int(it.get("row_idx", sr_counter)),
                marka=it.get("marka", ""),
                receipt_no=it.get("receipt_no", ""),
                wh_cn_name=it.get("wh_cn_name", ""),
                raw_name=it.get("raw_name", ""),
                cn_name=it.get("cn_name", ""),
                description=it.get("description", ""),
                customs_name=it.get("ai_customs_name") or it.get("raw_name") or "GENERAL MERCHANDISE",
                hsn_code=it.get("hsn_code", ""),
                uqc=uqc,
                model_no=it.get("model_no", ""),
                material=it.get("material", ""),
                use_for=it.get("use_for", ""),
                l_cm=it.get("l_cm"),
                b_cm=it.get("b_cm"),
                h_cm=it.get("h_cm"),
                calc_unit_cbm=float(it.get("calc_unit_cbm") or 0.0),
                party_ctn=party_ctn,
                loaded_ctn_alloc=round(alloc_ctn, 2),
                pcs_per_ctn=float(it.get("pcs_per_ctn") or 0.0),
                total_pcs=alloc_pcs,
                billing_qty=round(billing_qty, 2),
                net_wt_kg=float(it.get("net_wt_kg") or 0.0),
                gross_wt_kg=float(it.get("gross_wt_kg") or 0.0),
                loaded_net_wt_alloc=alloc_net,
                loaded_gross_wt_alloc=alloc_gross,
                total_cbm=float(it.get("total_cbm") or 0.0),
                loaded_cbm_alloc=alloc_cbm,
                cbm_source=it.get("cbm_source", ""),
                cbm_calc_formula=it.get("cbm_calc_formula", ""),
                load_match_status=it.get("load_match_status", ""),
                is_pallet=bool(it.get("is_pallet", False)),
                shared_package_group=shared_grp,
                saved_image_path=it.get("saved_image_path", ""),
                image_embed_path=it.get("image_embed_path", ""),
                web_image_path=web_img,
                all_image_paths=all_imgs,
                ai_confidence=float(it.get("ai_confidence") or 0.0),
                remarks=list(it.get("remarks") or []),
            )
        )
        sr_counter += 1

    # Add unmatched Summary lots by exact Master row_idx (NEVER skip duplicate Markas across distinct receipts!)
    if include_unmatched_lp_lots:
        for lot in summary_lots:
            if lot.row_idx in matched_lp_row_set:
                continue
            if not matched_lp_row_set and lot.receipt_no and lot.receipt_no in matched_receipt_tokens:
                continue
            pred = pl_ci_model.predict_item(raw_en=lot.en_name, cn_name=lot.cn_name, marka=lot.marka, gross_wt=lot.weight_kg, ctn=lot.ctn)
            nlp_en, nlp_hsn, nlp_uqc, nlp_conf = translate_chinese_item_nlp(lot.cn_name, lot.en_name)
            customs_name = pred["final_customs_name"] if pred["name_confidence"] >= 0.70 else (nlp_en or lot.en_name or "GENERAL MERCHANDISE")
            if re.search(r"[\u4e00-\u9fff]", customs_name):
                customs_name = nlp_en if (nlp_en and not re.search(r"[\u4e00-\u9fff]", nlp_en)) else "GENERAL MERCHANDISE"
            hsn_code = pred["final_hsn"] or nlp_hsn or "84798999"
            uqc = pred["final_uqc"] or nlp_uqc or "PCS"
            net_wt = round(lot.weight_kg * 0.90, 2)
            qty = net_wt if uqc == "KGS" else max(lot.ctn, 1.0)
            raw_pl_items.append(
                PackingListItemSchema(
                    sr_no=sr_counter,
                    plan_id=analysis["plan_id"],
                    sheet_name="SUMMARY_FALLBACK",
                    row_idx=lot.row_idx,
                    marka=lot.marka,
                    receipt_no=lot.receipt_no,
                    wh_cn_name=lot.cn_name,
                    raw_name=lot.en_name,
                    cn_name=lot.cn_name,
                    description=lot.cn_name,
                    customs_name=customs_name,
                    hsn_code=hsn_code,
                    uqc=uqc,
                    material=lot.material,
                    party_ctn=lot.ctn,
                    loaded_ctn_alloc=lot.ctn,
                    pcs_per_ctn=1.0,
                    total_pcs=qty,
                    billing_qty=qty,
                    net_wt_kg=net_wt,
                    gross_wt_kg=lot.weight_kg,
                    loaded_net_wt_alloc=net_wt,
                    loaded_gross_wt_alloc=lot.weight_kg,
                    total_cbm=lot.cbm,
                    loaded_cbm_alloc=lot.cbm,
                    cbm_source="SUMMARY_LOT_FALLBACK",
                    load_match_status="SUMMARY_LOT_FALLBACK",
                    is_pallet=lot.is_pallet,
                    ai_confidence=max(pred["name_confidence"], nlp_conf),
                    remarks=["ADDED_FROM_SUMMARY_LOT: no matching per-marka sheet found"],
                )
            )
            sr_counter += 1

    pl_items = _club_repeating_receipt_items(raw_pl_items)

    # Aggregate into Commercial Invoice items via pandas
    inv_items: list[CommercialInvoiceItemSchema] = []
    if pl_items:
        raw_rate_map = {}
        for it in analysis.get("items", []):
            if it.get("sheet_unit_rate_usd"):
                raw_rate_map[norm_text(it.get("ai_customs_name"))] = float(it["sheet_unit_rate_usd"])

        df_pl = pd.DataFrame([p.model_dump() for p in pl_items])
        grouped = (
            df_pl.groupby(["customs_name", "hsn_code", "uqc"], dropna=False, sort=False)
            .agg(
                marka=("marka", lambda s: ", ".join(dict.fromkeys(x for x in s if x))[:40]),
                cn_name=("cn_name", lambda s: next((x for x in s if x), "")),
                ctn=("loaded_ctn_alloc", "sum"),
                net_wt_kg=("loaded_net_wt_alloc", "sum"),
                gross_wt_kg=("loaded_gross_wt_alloc", "sum"),
                cbm=("loaded_cbm_alloc", "sum"),
                quantity=("billing_qty", "sum"),
            )
            .reset_index()
        )
        for idx, row in grouped.iterrows():
            cname = str(row["customs_name"])
            uqc = str(row["uqc"] or "PCS")
            qty = round(float(row["quantity"]), 2)
            net_wt = round(float(row["net_wt_kg"]), 2)
            rate_usd, rate_src, r_conf = _calibrate_invoice_rate(
                customs_name=cname,
                uqc=uqc,
                net_wt_kg=net_wt,
                quantity=qty,
                sheet_rate=raw_rate_map.get(norm_text(cname)),
                pl_ci_model=pl_ci_model,
            )
            amt = round(qty * rate_usd, 2)
            inv_items.append(
                CommercialInvoiceItemSchema(
                    sr_no=len(inv_items) + 1,
                    marka=str(row["marka"]),
                    product_name=cname,
                    cn_name=str(row["cn_name"]),
                    hsn_code=str(row["hsn_code"]),
                    uqc=uqc,
                    ctn=round(float(row["ctn"]), 2),
                    net_wt_kg=net_wt,
                    gross_wt_kg=round(float(row["gross_wt_kg"]), 2),
                    cbm=round(float(row["cbm"]), 4),
                    quantity=qty,
                    unit_rate_usd=rate_usd,
                    amount_usd=amt,
                    rate_source=rate_src,
                    confidence=r_conf,
                )
            )

    tot_ctn = round(sum(p.loaded_ctn_alloc for p in pl_items), 2)
    tot_cbm = round(sum(p.loaded_cbm_alloc for p in pl_items), 4)
    tot_net = round(sum(p.loaded_net_wt_alloc for p in pl_items), 2)
    tot_gross = round(sum(p.loaded_gross_wt_alloc for p in pl_items), 2)
    tot_usd = round(sum(i.amount_usd for i in inv_items), 2)

    return ContainerPackInvDocument(
        plan_id=analysis["plan_id"],
        source_file=analysis["source_file"],
        party_details=party,
        summary_lots=summary_lots,
        packing_list_items=pl_items,
        invoice_items=inv_items,
        sheet_reconciliations=recons,
        total_ctn=tot_ctn,
        total_cbm=tot_cbm,
        total_net_wt_kg=tot_net,
        total_gross_wt_kg=tot_gross,
        total_invoice_usd=tot_usd,
    )


def _style_header_row(ws, row_idx: int, fill, height: int = 26):
    for cell in ws[row_idx]:
        cell.font = HEADER_FONT
        cell.fill = fill
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = THIN_BORDER
    ws.row_dimensions[row_idx].height = height


def _write_party_header_block(ws, title: str, doc: ContainerPackInvDocument, max_col: int = 10):
    p = doc.party_details
    ws.append([])
    ws.append([title])
    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=max_col)
    ws.cell(2, 1).font = TITLE_FONT
    ws.cell(2, 1).alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[2].height = 24

    info_rows = [
        (p.exporter_address, "Invoice No", p.invoice_no),
        ("", "Date", p.date_str),
        ("", "Container No.", p.container_no),
        ("", "BL No.", p.bl_no),
        (p.consignee_address, "Vessel", p.vessel),
        ("", "Port of Discharged", p.port_of_discharge),
        ("", "Payment Terms", f"{p.payment_terms}   |   CTNS: {doc.total_ctn:g}"),
        ("", "Pre Carriage By:", p.pre_carriage_by),
    ]
    for idx, (left_txt, k, v) in enumerate(info_rows, start=3):
        ws.cell(idx, 1, left_txt if left_txt else None)
        ws.cell(idx, 6, k)
        ws.cell(idx, 7, v)
        ws.merge_cells(start_row=idx, start_column=7, end_row=idx, end_column=max_col)
        ws.cell(idx, 6).font = BOLD_FONT
        ws.cell(idx, 1).alignment = Alignment(vertical="top", wrap_text=True)

    ws.merge_cells("A3:E6")
    ws.merge_cells("A7:E10")
    ws.row_dimensions[3].height = 24
    ws.row_dimensions[7].height = 24

    bottom_meta = [
        ("Country of Origin", p.country_of_origin, "Price", "IN $ (USD)"),
        ("Country of Final Destination", p.country_of_destination, "GROSS WEIGHT (KG)", doc.total_gross_wt_kg),
        ("Final Destination", p.final_destination, "TOTAL CBM", doc.total_cbm),
    ]
    for offset, (lk, lv, rk, rv) in enumerate(bottom_meta, start=11):
        ws.cell(offset, 1, lk).font = BOLD_FONT
        ws.cell(offset, 2, lv)
        ws.cell(offset, 6, rk).font = BOLD_FONT
        ws.cell(offset, 7, rv)


def _make_xl_thumbnail(image_path: str, max_px: int = 64) -> XLImage | None:
    if not image_path or not os.path.exists(image_path):
        return None
    try:
        with PILImage.open(image_path) as im:
            rgb = im.convert("RGBA") if im.mode in ("P", "LA", "RGBA") else im.convert("RGB")
            rgb.thumbnail((max_px, max_px))
            buf = io.BytesIO()
            rgb.save(buf, format="PNG")
            buf.seek(0)
            xl_img = XLImage(buf)
            xl_img.width, xl_img.height = rgb.size
            return xl_img
    except Exception:
        return None


def export_pl_ci_workbooks(
    doc: ContainerPackInvDocument,
    out_dir: str = GENERATED_PL_CI_DIR,
) -> dict[str, str]:
    """
    Write `*_PL_CI_NORMAL.xlsx` and `*_PL_CI_WITH_IMAGE.xlsx` using `openpyxl` + `pandas`.
    """
    os.makedirs(out_dir, exist_ok=True)
    base = re.sub(r"[^\w\-]+", "_", os.path.splitext(os.path.basename(doc.source_file))[0]).strip("_")
    paths = {
        "normal": os.path.join(out_dir, f"{base}_PL_CI_NORMAL.xlsx"),
        "with_image": os.path.join(out_dir, f"{base}_PL_CI_WITH_IMAGE.xlsx"),
    }

    for mode, out_path in paths.items():
        with_img = (mode == "with_image")
        wb = openpyxl.Workbook()

        # 1. Packing List sheet
        ws_pl = wb.active
        ws_pl.title = "PL_WITH_IMAGE" if with_img else "DETAILED PACKING LIST"
        max_c = 16 if with_img else 13
        _write_party_header_block(ws_pl, "PACKING LIST (WITH PRODUCT IMAGES)" if with_img else "DETAILED PACKING LIST", doc, max_col=max_c)

        if with_img:
            hdr_pl = [
                "SR.NO", "RECEIPT NO", "MARK", "PRODUCT IMAGE", "DESCRIPTION (CUSTOMS)", "CHINESE NAME",
                "HSN CODE", "MODEL NO", "MATERIAL", "UNIT", "NET WT (KG)", "GROSS WT (KG)",
                "CBM", "CBM CALCULATION (L×W×H)", "TOTAL CTN", "TOTAL QTY",
            ]
        else:
            hdr_pl = [
                "SR.NO", "RECEIPT NO", "MARK", "DESCRIPTION (CUSTOMS)", "HSN CODE", "UNIT",
                "NET WT (KG)", "GROSS WT (KG)", "CBM", "CBM CALCULATION (L×W×H)",
                "TOTAL CTN", "BILLING QTY", "TOTAL QTY IN PCS",
            ]
        ws_pl.append(hdr_pl)
        _style_header_row(ws_pl, 14, HEADER_FILL_NAVY)

        ctn_col_idx = 15 if with_img else 11
        for it in doc.packing_list_items:
            ctn_disp = f"{it.loaded_ctn_alloc:g} PLT" if (it.is_pallet and it.loaded_ctn_alloc > 0) else it.loaded_ctn_alloc
            if with_img:
                ws_pl.append([
                    it.sr_no, it.receipt_no, it.marka, "", it.customs_name, it.cn_name,
                    it.hsn_code, it.model_no, it.material, it.uqc,
                    it.loaded_net_wt_alloc, it.loaded_gross_wt_alloc,
                    it.loaded_cbm_alloc, it.cbm_calc_formula, ctn_disp, it.total_pcs,
                ])
                r_num = ws_pl.max_row
                thumb = _make_xl_thumbnail(it.image_embed_path or it.saved_image_path)
                if thumb is not None:
                    ws_pl.row_dimensions[r_num].height = 54
                    ws_pl.add_image(thumb, f"D{r_num}")
                else:
                    ws_pl.row_dimensions[r_num].height = 20
            else:
                ws_pl.append([
                    it.sr_no, it.receipt_no, it.marka, it.customs_name, it.hsn_code, it.uqc,
                    it.loaded_net_wt_alloc, it.loaded_gross_wt_alloc,
                    it.loaded_cbm_alloc, it.cbm_calc_formula, ctn_disp, it.billing_qty, it.total_pcs,
                ])

        # Vertically merge TOTAL CTN / 1 PLT across consecutive items sharing the same outer package!
        merge_start = -1
        merge_grp = ""
        n_pl = len(doc.packing_list_items)
        for i in range(n_pl + 1):
            grp = doc.packing_list_items[i].shared_package_group if i < n_pl else ""
            if grp and grp == merge_grp:
                continue
            if merge_grp and merge_start >= 0 and (i - 1) > merge_start:
                top_r = 15 + merge_start
                bot_r = 15 + i - 1
                ws_pl.merge_cells(start_row=top_r, start_column=ctn_col_idx, end_row=bot_r, end_column=ctn_col_idx)
                ws_pl.cell(top_r, ctn_col_idx).alignment = Alignment(horizontal="center", vertical="center")
            merge_start = i if grp else -1
            merge_grp = grp

        # Packing List TOTAL row
        if with_img:
            ws_pl.append([
                "", "", "", "", "TOTAL", "", "", "", "", "",
                doc.total_net_wt_kg, doc.total_gross_wt_kg, doc.total_cbm, "",
                doc.total_ctn, round(sum(p.total_pcs for p in doc.packing_list_items), 2),
            ])
            ws_pl.column_dimensions["D"].width = 13
            ws_pl.column_dimensions["E"].width = 34
            ws_pl.column_dimensions["N"].width = 28
        else:
            ws_pl.append([
                "", "", "", "TOTAL", "", "",
                doc.total_net_wt_kg, doc.total_gross_wt_kg, doc.total_cbm, "",
                doc.total_ctn, round(sum(p.billing_qty for p in doc.packing_list_items), 2),
                round(sum(p.total_pcs for p in doc.packing_list_items), 2),
            ])
            ws_pl.column_dimensions["D"].width = 34
            ws_pl.column_dimensions["J"].width = 28
        tot_r = ws_pl.max_row
        for c_i in range(1, max_c + 1):
            ws_pl.cell(tot_r, c_i).font = BOLD_FONT
            ws_pl.cell(tot_r, c_i).fill = TOTAL_FILL
        ws_pl.append([])
        ws_pl.append(["", "", "", "", "", "Authorized Signatory & Company Seal"])

        # 2. Commercial Invoice sheet
        ws_ci = wb.create_sheet("COMMERCIAL INVOICE")
        _write_party_header_block(ws_ci, "COMMERCIAL INVOICE", doc, max_col=9)
        ws_ci.append(["S.NO.", "PRODUCT NAME", "HSN CODE", "MARKA", "NET WT", "UNIT", "QUANTITY", "PER UNIT (USD)", "AMOUNT (USD)"])
        _style_header_row(ws_ci, 14, HEADER_FILL_TEAL)
        ws_ci.column_dimensions["B"].width = 34
        ws_ci.column_dimensions["D"].width = 18

        for ci in doc.invoice_items:
            ws_ci.append([
                ci.sr_no, ci.product_name, ci.hsn_code, ci.marka,
                ci.net_wt_kg, ci.uqc, ci.quantity, ci.unit_rate_usd, ci.amount_usd,
            ])
        ws_ci.append([
            "", f"{doc.total_ctn:g} CTNS AS PER PACKING LIST", "", "",
            doc.total_net_wt_kg, "", round(sum(i.quantity for i in doc.invoice_items), 2), "", doc.total_invoice_usd,
        ])
        ci_tot_r = ws_ci.max_row
        for c_i in range(1, 10):
            ws_ci.cell(ci_tot_r, c_i).font = BOLD_FONT
            ws_ci.cell(ci_tot_r, c_i).fill = TOTAL_FILL
        ws_ci.append(["Declaration:", "We declare that this invoice shows actual price of the goods described and that all particulars are true"])
        ws_ci.append(["", "", "", f"for and on behalf of {doc.party_details.exporter_name}"])
        ws_ci.append([])
        ws_ci.append(["", "", "", "", "", "Authorized Signatory & Company Seal"])

        # 3. Summary Reconciliation (Warehouse Receipt <-> Container Load <-> Party PL Stock Audit)
        ws_rec = wb.create_sheet("SUMMARY_RECONCILIATION")
        ws_rec.append([
            "PARTY PL SHEET", "MARKA", "RECEIPT NO", "WH ENTRY COMMODITY", "AUDIT STATUS", "ITEMS IN BUNCH",
            "WH / LOADED CTN", "PARTY PL CTN", "LOADED ALLOC CTN", "CTN DIFF (PL-WH)",
            "WH / LOADED CBM", "PARTY PL CBM", "LOADED ALLOC CBM", "CBM DIFF (PL-WH)",
            "WH / LOADED WT (KG)", "PARTY PL WT (KG)", "LOADED ALLOC WT (KG)", "WT DIFF (PL-WH)",
        ])
        _style_header_row(ws_rec, 1, HEADER_FILL_SLATE)
        for sr in doc.sheet_reconciliations:
            ws_rec.append([
                sr.sheet_name, sr.marka, sr.receipt_no, sr.wh_cn_name, sr.match_status, sr.item_rows,
                sr.lp_ctn, sr.pl_ctn, sr.allocated_ctn, sr.ctn_delta,
                sr.lp_cbm, sr.pl_cbm, sr.allocated_cbm, sr.cbm_delta,
                sr.lp_wt, sr.pl_wt, sr.allocated_wt, sr.wt_delta,
            ])
            r_num = ws_rec.max_row
            st = sr.match_status
            row_fill = (
                FILL_OK if st in ("EXACT_MATCH", "ALLOCATED_ROWS_MATCH", "PALLET_BOX_MATCH")
                else FILL_ERR
            )
            ws_rec.cell(r_num, 5).fill = row_fill
            if abs(sr.ctn_delta) > 0.5 and st != "PALLET_BOX_MATCH":
                ws_rec.cell(r_num, 8).fill = FILL_ERR
                ws_rec.cell(r_num, 10).fill = FILL_ERR
            if abs(sr.cbm_delta) > 0.25:
                ws_rec.cell(r_num, 12).fill = FILL_ERR
                ws_rec.cell(r_num, 14).fill = FILL_ERR
            if abs(sr.wt_delta) > 15.0:
                ws_rec.cell(r_num, 16).fill = FILL_ERR
                ws_rec.cell(r_num, 18).fill = FILL_ERR

        # 4. Marka Clubbed Summary via pandas
        ws_mk = wb.create_sheet("MARKA_CLUBBED_SUMMARY")
        ws_mk.append(["GROUPING BASIS", "NAME / MARKA", "LINE ITEMS", "TOTAL CTN", "TOTAL CBM", "GROSS WT (KG)", "NET WT (KG)"])
        _style_header_row(ws_mk, 1, HEADER_FILL_NAVY)
        if doc.packing_list_items:
            df_mk = pd.DataFrame([p.model_dump() for p in doc.packing_list_items])
            for basis, col in [("MARKA / PARTY", "marka"), ("ITEM NAME", "customs_name")]:
                grp = (
                    df_mk.groupby(col, dropna=False, sort=False)
                    .agg(
                        lines=("sr_no", "count"),
                        ctn=("loaded_ctn_alloc", "sum"),
                        cbm=("loaded_cbm_alloc", "sum"),
                        gw=("loaded_gross_wt_alloc", "sum"),
                        nw=("loaded_net_wt_alloc", "sum"),
                    )
                    .reset_index()
                )
                for _, row in grp.iterrows():
                    ws_mk.append([
                        basis, row[col] or "UNMARKED", int(row["lines"]),
                        round(float(row["ctn"]), 2), round(float(row["cbm"]), 4),
                        round(float(row["gw"]), 2), round(float(row["nw"]), 2),
                    ])

        wb.save(out_path)
    return paths
