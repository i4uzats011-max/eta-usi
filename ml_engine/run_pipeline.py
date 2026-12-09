import os
import json
import openpyxl
from openpyxl.styles import Font, PatternFill

from .config import ARTIFACTS_DIR
from .parsers import parse_warehouse_stock, parse_chinese_loading_plans
from .pl_ci_engine import PackingInvoiceModel
from .loading_engine import LoadingListModel


def export_excel_report(pl_ci_results, gz_plan, yw_plan, out_path):
    wb = openpyxl.Workbook()

    # Sheet 1: Perfected PL & CI Predictions
    ws1 = wb.active
    ws1.title = "PL_CI_Predictions"
    headers1 = [
        "Source", "Marka", "Chinese Name", "Raw English",
        "Predicted Customs Name", "HSN Code", "UQC", "Rate (USD)", "Net Wt (KG)",
        "Status (Gate >=95% & <=4%)", "Name Conf %", "Name Err %", "HSN Conf %", "HSN Err %",
        "Auto Remarks (Why Changed)", "Pending Suggestions"
    ]
    ws1.append(headers1)
    for cell in ws1[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="1E3A8A")

    for item in pl_ci_results:
        sugs = " | ".join(
            f"{s['field']}: '{s['current']}' -> '{s['suggested']}' (Conf {s['confidence']*100:.1f}%, Err {s['error_rate']*100:.1f}%)"
            for s in item["suggestions"]
        )
        ws1.append([
            item.get("source", ""),
            item["marka"],
            item["cn_name"],
            item["raw_en"],
            item["final_customs_name"],
            item["final_hsn"],
            item["final_uqc"],
            item["final_rate_usd"],
            item["final_net_wt"],
            item["status"],
            round(item["name_confidence"] * 100, 1),
            round(item["name_error_rate"] * 100, 1),
            round(item["hsn_confidence"] * 100, 1),
            round(item["hsn_error_rate"] * 100, 1),
            " | ".join(item["remarks"]),
            sugs,
        ])

    # Sheet 2 & 3: Predicted 40ft Loading Plans (GZ & YIWU)
    for title, plan in [("Predicted_GZ_RS21", gz_plan), ("Predicted_YIWU_AS14_YW55", yw_plan)]:
        ws = wb.create_sheet(title)
        hdr = [
            "S.No", "Warehouse Group", "Warehouse", "Receipt No", "Receipt Date", "FIFO Age (Days)",
            "Marka", "Chinese Name", "English Name", "Cargo Type",
            "Available CTN", "Planned CTN", "Partial Split", "Planned CBM", "Planned Wt (KG)",
            "Status", "Confidence %", "Error %", "Remark"
        ]
        ws.append(hdr)
        for cell in ws[1]:
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="0F766E")

        for idx, it in enumerate(plan["selected_items"], 1):
            ws.append([
                idx,
                it["warehouse_group"],
                it["warehouse_entry"],
                it["receipt"],
                it["receipt_date"],
                it["fifo_age_days"],
                it["marka"],
                it["cn_name"],
                it["en_name"],
                it["cargo_type"],
                it["available_ctn"],
                it["planned_ctn"],
                "YES" if it["is_partial_split"] else "NO",
                it["planned_cbm"],
                it["planned_weight_kg"],
                it["status"],
                round(it["confidence"] * 100, 1),
                round(it["error_rate"] * 100, 1),
                it["remark"],
            ])

    wb.save(out_path)


def main():
    print("1) Training Packing List + Commercial Invoice + BOE Perfection Model (STOF 90 containers + Rama CN/EN)...")
    pl_ci = PackingInvoiceModel()
    pl_ci_stats = pl_ci.train_from_datasets()
    pl_ci.save()
    print("   PL/CI Stats:", json.dumps(pl_ci_stats, indent=2))

    print("\n2) Training 40ft Loading List Prediction Model (Rama + Extra Plans + Warehouse Stock)...")
    loader = LoadingListModel()
    load_stats = loader.train_from_datasets()
    loader.save()
    print("   Loading Stats:", json.dumps(load_stats, indent=2))

    print("\n3) Testing PL/CI Predictions on real samples (USI-98 raw items + Rama USI-354 Chinese items)...")
    test_cases = [
        {"source": "USI-98", "marka": "AYUSH UVG", "raw_en": "UV TEMPERED GLASS", "cn_name": "", "gross_wt": 1738.0, "ctn": 110},
        {"source": "USI-98", "marka": "world vision/pkm", "raw_en": "WIFI CAMERA", "cn_name": "", "gross_wt": 84.3, "ctn": 7},
        {"source": "USI-98", "marka": "VIP-1", "raw_en": "SOLAR CONTROLLER", "cn_name": "", "gross_wt": 686.0, "ctn": 60},
        {"source": "USI-98", "marka": "GTG262417", "raw_en": "REBORN DOLL", "cn_name": "", "gross_wt": 353.0, "ctn": 17},
        {"source": "STOF-FREQ", "marka": "MKSSS", "raw_en": "IRON FITTING FOR HAND BAG ACCESSORIES", "cn_name": "", "gross_wt": 500.0, "ctn": 20},
        {"source": "STOF-FREQ", "marka": "SR", "raw_en": "TYRE VALVE", "cn_name": "气门嘴", "gross_wt": 3200.0, "ctn": 550},
        {"source": "RAMA-354", "marka": "SMA", "raw_en": "OPTICAL PLASTIC FRAME", "cn_name": "光学塑料架", "gross_wt": 135.2, "ctn": 13},
        {"source": "RAMA-354", "marka": "MR", "raw_en": "THERMOS FLASKS", "cn_name": "保温杯", "gross_wt": 2890.0, "ctn": 165},
    ]
    pl_ci_results = []
    for tc in test_cases:
        res = pl_ci.predict_item(
            raw_en=tc["raw_en"],
            cn_name=tc["cn_name"],
            marka=tc["marka"],
            gross_wt=tc["gross_wt"],
            ctn=tc["ctn"],
        )
        res["source"] = tc["source"]
        pl_ci_results.append(res)
        print(
            f"   [{tc['source']}] {tc['raw_en'] or tc['cn_name']} -> {res['final_customs_name']} | "
            f"HSN: {res['final_hsn'] or '-'} | Status: {res['status']} "
            f"(NameConf={res['name_confidence']*100:.1f}%, HSNConf={res['hsn_confidence']*100:.1f}%)"
        )

    print("\n4) Generating 40ft Predicted Loading Plans from live Warehouse Stock...")
    stock = parse_warehouse_stock()
    gz_plan = loader.predict_loading_list(stock, warehouse_group="GUANGZHOU_GROUP", plan_alias="ML-GZ-NEXT")
    yw_plan = loader.predict_loading_list(stock, warehouse_group="YIWU_GROUP", plan_alias="ML-YW-NEXT")
    print("   GZ (RS-21) Totals:", json.dumps(gz_plan["totals"]))
    print("   YIWU (AS-14 + YW-55) Totals:", json.dumps(yw_plan["totals"]))

    out_xlsx = os.path.join(ARTIFACTS_DIR, "ML_Training_And_Prediction_Output.xlsx")
    export_excel_report(pl_ci_results, gz_plan, yw_plan, out_xlsx)

    report = {
        "pl_ci_stats": pl_ci_stats,
        "loading_stats": load_stats,
        "gz_plan_totals": gz_plan["totals"],
        "yw_plan_totals": yw_plan["totals"],
        "output_excel": out_xlsx,
    }
    report_path = os.path.join(ARTIFACTS_DIR, "training_report.json")
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    print(f"\nSaved Excel Report: {out_xlsx}")
    print(f"Saved JSON Report:  {report_path}")


if __name__ == "__main__":
    main()
