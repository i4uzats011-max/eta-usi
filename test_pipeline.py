"""End-to-end automated test suite for the multi-sheet Excel + image -> Instructor/Pydantic -> MongoDB pipeline.

Generates a synthetic 3-sheet `.xlsx` workbook (+ an optional 4th failing-sheet test):
- Sheet 1 (`Supplier_EN_Merged`): Merged title banner, metadata block, 2-row merged headers
  (`WEIGHT` over `NET WT` | `GROSS WT`), currency symbols (`$12.50`, `1,250.00`), DD/MM/YYYY date,
  and an embedded PNG image (`sheet._images`).
- Sheet 2 (`Yiwu_CN_LargeTable`): Completely different Chinese headers + 65 data rows (>50) to
  verify table chunking with headers preserved in EVERY chunk.
- Sheet 3 (`Marks_Summary_WeirdLayout`): Completely different English/abbreviated headers,
  total/subtotal rows to skip, and swapped net/gross weight to verify Pydantic normalization.

Verifies:
1. `parser.py` NEVER uses `pandas.read_excel()`.
2. Merged cells are unmerged cleanly and headers are preserved across all chunks.
3. Embedded images are saved to `./uploads/images/`, OCR text is appended to Markdown context,
   and MongoDB stores ONLY file paths (no raw binary blobs).
4. `instructor` client is called with `max_retries=3` and `temperature=0.0`.
5. All Pydantic validators (YYYY-MM-DD dates, numeric currency/comma cleanup, UQC, NW<=GW, totals) work.
6. MongoDB records contain `source_file`, `sheet_name`, `processed_at`, `extracted_data`,
   `raw_markdown_snapshot`, and `image_paths`, and duplicate file+sheet hash runs are skipped.
7. One failing sheet does NOT crash the rest of the workbook.
"""
from __future__ import annotations

import io
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

import openpyxl
from openpyxl.drawing.image import Image as XLImage
from PIL import Image as PILImage

from db import MongoSheetRepository
from extractor import SheetExtractor
from main import process_workbook
from parser import parse_excel_workbook
from schemas import LineItem, SheetExtraction


# ------------------------------------------------------------------ Mock MongoDB Collection
class MockUpdateResult:
    def __init__(self, upserted_id: Optional[str]) -> None:
        self.upserted_id = upserted_id


class InMemoryMongoCollection:
    """Drop-in mock matching the `pymongo.collection.Collection` surface used by `db.py`."""

    def __init__(self) -> None:
        self.docs: List[Dict[str, Any]] = []

    def create_index(self, *args: Any, **kwargs: Any) -> None:
        return None

    def find_one(self, query: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        for doc in self.docs:
            if all(doc.get(k) == v for k, v in query.items()):
                return doc
        return None

    def update_one(self, filter_q: Dict[str, Any], update: Dict[str, Any], upsert: bool = False) -> MockUpdateResult:
        payload = update.get("$set", {})
        existing = self.find_one(filter_q)
        if existing is not None:
            existing.update(payload)
            return MockUpdateResult(upserted_id=None)
        if upsert:
            new_doc = {**filter_q, **payload, "_id": f"doc_{len(self.docs) + 1}"}
            self.docs.append(new_doc)
            return MockUpdateResult(upserted_id=new_doc["_id"])
        return MockUpdateResult(upserted_id=None)

    def find(self, query: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
        if not query:
            return list(self.docs)
        return [d for d in self.docs if all(d.get(k) == v for k, v in query.items())]


# ------------------------------------------------------------------ Mock Instructor Client
class _MockCompletions:
    """Simulates `instructor`-patched `client.chat.completions.create(...)` deterministically.

    Parses the actual Markdown table sent in `messages` (proving the parser produced valid
    Markdown with headers attached to every chunk) and validates output through `response_model`
    (real Pydantic `SheetExtraction`), recording every call's `max_retries` and `temperature`.
    """

    def __init__(self, fail_sheet: Optional[str] = None) -> None:
        self.calls: List[Dict[str, Any]] = []
        self.fail_sheet = fail_sheet

    def create(
        self,
        *,
        model: str,
        response_model: Any,
        max_retries: int,
        temperature: float,
        messages: List[Dict[str, str]],
        **kwargs: Any,
    ) -> SheetExtraction:
        user_msg = messages[-1]["content"]
        self.calls.append(
            {
                "model": model,
                "max_retries": max_retries,
                "temperature": temperature,
                "user_msg": user_msg,
            }
        )
        sheet_m = re.search(r"Worksheet:\s*(.+)", user_msg)
        sheet_name = sheet_m.group(1).strip() if sheet_m else "Unknown"
        if self.fail_sheet and sheet_name == self.fail_sheet:
            raise RuntimeError(f"Simulated LLM failure on sheet {sheet_name}")

        # Parse metadata block
        doc_date: Optional[str] = None
        invoice_no = ""
        container_no = ""
        consignee = ""
        for line in user_msg.splitlines():
            if "Invoice No" in line:
                m = re.search(r"Invoice No\s*\|\s*([^\|\n]+)", line)
                if m:
                    invoice_no = m.group(1).strip()
            if "Container" in line:
                m = re.search(r"Container[^\|]*\|\s*([^\|\n]+)", line)
                if m:
                    container_no = m.group(1).strip()
            if "Date" in line:
                m = re.search(r"Date\s*\|\s*([^\|\n]+)", line)
                if m:
                    doc_date = m.group(1).strip()
            if "Consignee" in line:
                m = re.search(r"Consignee\s*\|\s*([^\|\n]+)", line)
                if m:
                    consignee = m.group(1).strip()

        # Parse Markdown table lines
        table_lines = [ln.strip() for ln in user_msg.splitlines() if ln.strip().startswith("|") and ln.strip().endswith("|")]
        items: List[Dict[str, Any]] = []
        if len(table_lines) >= 3:
            headers = [h.strip().lower() for h in table_lines[0].strip("|").split("|")]
            for row_line in table_lines[2:]:
                cols = [c.strip() for c in row_line.strip("|").split("|")]
                row_map = {headers[i]: (cols[i] if i < len(cols) else "") for i in range(len(headers))}
                joined = " ".join(cols).lower()
                if any(tok in joined for tok in ("grand total", "subtotal", "合计", "总计")) or (cols and cols[0].lower() == "total"):
                    continue

                def pick(*keys: str, exclude: tuple[str, ...] = ()) -> str:
                    for h, v in row_map.items():
                        if exclude and any(ex in h for ex in exclude):
                            continue
                        if any(k in h for k in keys) and v:
                            return v
                    return ""

                raw_name = pick("goods description", "cargo particulars", "品名", "item", "product")
                if not raw_name:
                    continue
                cn_name = raw_name if re.search(r"[\u4e00-\u9fff]", raw_name) else ""
                en_name = "LED WORK LIGHT" if "灯" in raw_name else raw_name.upper()
                items.append(
                    {
                        "mark": pick("mark", "customer code", "唛头"),
                        "item_name": en_name,
                        "chinese_name": cn_name,
                        "ctn": pick("ctn", "pkgs", "箱数", "carton"),
                        "qty_per_ctn": pick("per ctn", "每箱数量"),
                        "qty": pick("total pcs", "pcs", "qty", "数量", exclude=("每箱", "per ctn")),
                        "unit": pick("uqc", "unit", "单位") or "PCS",
                        "net_weight_kg": pick("net wt", "net", "净重"),
                        "gross_weight_kg": pick("gross wt", "wt (kg)", "毛重"),
                        "cbm": pick("cbm", "vol", "总体积"),
                        "unit_price_usd": pick("unit price", "单价", "price"),
                        "amount_usd": pick("amount", "total usd", "金额"),
                        "item_date": pick("date"),
                    }
                )

        ocr_m = re.search(r"### Embedded Image OCR Context\n([\s\S]+)$", user_msg)
        ocr_notes = ocr_m.group(1).strip() if ocr_m else ""

        # Validate strictly through the real Pydantic response_model!
        return response_model.model_validate(
            {
                "sheet_name": sheet_name,
                "document_date": doc_date,
                "invoice_no": invoice_no,
                "container_no": container_no,
                "consignee_name": consignee,
                "items": items,
                "ocr_notes": ocr_notes,
            }
        )


class MockInstructorClient:
    def __init__(self, fail_sheet: Optional[str] = None) -> None:
        self.completions = _MockCompletions(fail_sheet=fail_sheet)
        self.chat = type("Chat", (), {"completions": self.completions})()


# ------------------------------------------------------------------ Synthetic 3-Sheet (+1 optional) Workbook Generator
def create_synthetic_workbook(output_path: Path, include_failing_sheet: bool = False) -> Path:
    wb = openpyxl.Workbook()

    # ---- Sheet 1: Merged title banner + Metadata + 2-row merged header + currency symbols + embedded PNG image ----
    ws1 = wb.active
    ws1.title = "Supplier_EN_Merged"
    ws1.merge_cells("A1:I1")
    ws1["A1"] = "SHENZHEN BRIGHT EXPORT CO., LTD — PACKING & COMMERCIAL SHEET"
    ws1["A2"], ws1["B2"], ws1["D2"], ws1["E2"] = "Invoice No", "INV-2026-881", "Date", "25/08/2026"
    ws1["A3"], ws1["B3"], ws1["D3"], ws1["E3"] = "Container No", "MSCU9928174", "Consignee", "SHARMA IMPORTS DELHI"

    # 2-row merged header: WEIGHT spans F4:G4 over NET WT (F5) and GROSS WT (G5)
    ws1.merge_cells("A4:A5")
    ws1.merge_cells("B4:B5")
    ws1.merge_cells("C4:C5")
    ws1.merge_cells("D4:D5")
    ws1.merge_cells("E4:E5")
    ws1.merge_cells("F4:G4")
    ws1.merge_cells("H4:H5")
    ws1.merge_cells("I4:I5")
    ws1["A4"] = "Shipping Mark"
    ws1["B4"] = "Goods Description"
    ws1["C4"] = "CTN"
    ws1["D4"] = "Total PCS"
    ws1["E4"] = "Unit"
    ws1["F4"] = "WEIGHT (KG)"
    ws1["F5"] = "NET WT"
    ws1["G5"] = "GROSS WT"
    ws1["H4"] = "CBM"
    ws1["I4"] = "Unit Price"

    ws1.append(["MGS-01", "Car Door Handle", "12", "1,200", "PCS", "180.5 KG", "210.0 KG", "1.85", "$2.50"])
    ws1.append(["MGS-02", "Silicone Kitchen Mat", "20", "2,000", "PCS", "240.0", "275.5", "2.40", "USD 1.15"])
    ws1.append(["", "GRAND TOTAL", "32", "3,200", "", "420.5", "485.5", "4.25", ""])

    # Create a real PNG image in memory and embed into Sheet 1 (`ws1._images`)
    pil_img = PILImage.new("RGB", (120, 60), color=(23, 54, 93))
    img_buf = io.BytesIO()
    pil_img.save(img_buf, format="PNG")
    img_buf.seek(0)
    xl_img = XLImage(img_buf)
    ws1.add_image(xl_img, "K4")

    # ---- Sheet 2: Completely different Chinese headers + 65 rows (>50 -> must split into 2 chunks with headers!) ----
    ws2 = wb.create_sheet("Yiwu_CN_LargeTable")
    ws2.merge_cells("A1:H1")
    ws2["A1"] = "义乌仓库出货明细表 (YIWU LOADING LIST)"
    ws2.append(["唛头", "品名", "箱数", "每箱数量", "单位", "毛重", "总体积", "单价(USD)"])
    for i in range(1, 66):
        ws2.append([f"KGL-{i:02d}", f"LED工作灯 型号{i}", 2, 25, "个", 18.5, 0.24, "$3.20"])

    # ---- Sheet 3: Completely different English/abbreviated headers + swapped NW/GW + total row ----
    ws3 = wb.create_sheet("Marks_Summary_WeirdLayout")
    ws3.merge_cells("A1:G1")
    ws3["A1"] = "CONSOLIDATED MARKA SUMMARY — ICD DADRI"
    ws3.append(["Customer Code", "Cargo Particulars", "Pkgs", "Pcs", "Net Wt", "Wt (KG)", "Vol(m3)", "Amount", "Date"])
    # Intentionally put Net Wt (150) > Gross Wt (120) so Pydantic validator swaps them cleanly!
    ws3.append(["ZAID-17", "Ladies Shoulder Bag", "10", "120", "150.0", "120.0", "1.65", "$1,440.00", "2026/08/26"])
    ws3.append(["SJG", "Plastic Storage Box", "15", "300", "195.0", "220.0", "2.90", "$900.00", "26-08-2026"])
    ws3.append(["TOTAL", "", "25", "420", "345.0", "340.0", "4.55", "$2,340.00", ""])

    if include_failing_sheet:
        ws4 = wb.create_sheet("Broken_Sheet_Test")
        ws4.append(["Item", "CTN", "QTY"])
        ws4.append(["Trigger Error Item", "1", "10"])

    wb.save(output_path)
    wb.close()
    return output_path


def run_all_tests() -> None:
    # 1. Verify via AST that parser.py NEVER imports pandas or calls read_excel()
    import ast

    parser_tree = ast.parse((Path(__file__).resolve().parent / "parser.py").read_text(encoding="utf-8"))
    imported = [
        alias.name
        for node in ast.walk(parser_tree)
        if isinstance(node, ast.Import)
        for alias in node.names
    ] + [
        node.module or ""
        for node in ast.walk(parser_tree)
        if isinstance(node, ast.ImportFrom)
    ]
    called_attrs = [
        node.attr for node in ast.walk(parser_tree) if isinstance(node, ast.Attribute)
    ]
    assert not any(m.startswith("pandas") for m in imported), f"Rule 1 violation: pandas imported in parser.py ({imported})"
    assert "read_excel" not in called_attrs, "Rule 1 violation: parser.py must NOT call read_excel()"
    print("[PASS] Rule 1: parser.py uses openpyxl with unmerging and zero pandas.read_excel()")

    # 2. Verify Pydantic schema validators directly
    li = LineItem(
        mark="TEST",
        item_name="LED LIGHT",
        ctn="5",
        qty_per_ctn="20",
        net_weight_kg="80.0 kg",
        gross_weight_kg="65.0 kg",  # swapped -> must normalize so net <= gross
        cbm="1.25 m3",
        unit_price_usd="$4.50",
        unit="公斤",
        item_date="25/08/2026",
    )
    assert li.qty == 100.0, f"Expected qty=100.0 from 5*20, got {li.qty}"
    assert li.net_weight_kg == 65.0 and li.gross_weight_kg == 80.0, "Expected swapped NW/GW normalization"
    assert li.unit == "KGS", f"Expected KGS, got {li.unit}"
    assert li.unit_price_usd == 4.5 and li.cbm == 1.25
    assert li.item_date == "2026-08-25", f"Expected ISO date 2026-08-25, got {li.item_date}"
    print("[PASS] Schema validators: YYYY-MM-DD dates, currency/comma cleanup, UQC, qty inference, NW<=GW")

    # 3. Run full end-to-end pipeline on synthetic 3-sheet workbook + 4th failing sheet
    tmp_dir = Path(tempfile.mkdtemp(prefix="excel_pipeline_test_"))
    upload_img_dir = Path("./uploads/images")
    created_images: List[Path] = []
    try:
        wb_path = create_synthetic_workbook(tmp_dir / "synthetic_3sheet.xlsx", include_failing_sheet=True)

        # Inspect parser output directly first (chunking + merged headers + image extraction + OCR)
        def fake_ocr(img_path: Path) -> str:
            return f"STAMP: BIS R-41098765 VERIFIED ({img_path.name})"

        parsed_sheets = parse_excel_workbook(wb_path, max_rows_per_chunk=50, image_output_dir=upload_img_dir, ocr_fn=fake_ocr)
        assert len(parsed_sheets) == 4, f"Expected 4 parsed sheets, got {len(parsed_sheets)}"

        s1 = parsed_sheets[0]
        assert len(s1.image_paths) == 1, f"Expected 1 extracted image on Sheet 1, got {s1.image_paths}"
        img_file = Path(s1.image_paths[0])
        created_images.append(img_file)
        assert img_file.exists(), f"Extracted image file missing on disk: {img_file}"
        assert "BIS R-41098765" in s1.chunks[0].markdown, "OCR text must be appended to Sheet 1 Markdown"
        assert "WEIGHT (KG) / NET WT" in s1.chunks[0].markdown and "WEIGHT (KG) / GROSS WT" in s1.chunks[0].markdown, (
            "Merged 2-row header must be unmerged and preserved in Markdown"
        )
        print(f"[PASS] Rule 1 & 3: Merged headers unmerged & image extracted to {s1.image_paths[0]} with OCR context")

        s2 = parsed_sheets[1]
        assert len(s2.chunks) == 2, f"Expected 65 rows split into 2 chunks (50+15), got {len(s2.chunks)}"
        for chunk in s2.chunks:
            assert "| 唛头 | 品名 | 箱数 |" in chunk.markdown, f"Header missing on Sheet 2 chunk {chunk.chunk_index}"
        print("[PASS] Rule 2: 65-row sheet split into 2 chunks with detected header rows attached to EVERY chunk")

        # Run full pipeline with mocked instructor client + mocked MongoDB collection
        mock_client = MockInstructorClient(fail_sheet="Broken_Sheet_Test")
        mock_collection = InMemoryMongoCollection()
        extractor = SheetExtractor(client=mock_client, max_retries=3, temperature=0.0)
        repo = MongoSheetRepository(collection=mock_collection)

        summary = process_workbook(
            input_path=wb_path,
            extractor=extractor,
            repository=repo,
            max_rows_per_chunk=50,
            image_output_dir=upload_img_dir,
            ocr_fn=fake_ocr,
        )

        # Verify fault isolation: 3 sheets succeeded, 1 failing sheet logged without crashing
        assert summary["sheets_succeeded"] == 3, f"Expected 3 succeeded sheets, got {summary}"
        assert summary["sheets_failed"] == 1, f"Expected 1 isolated failed sheet, got {summary}"
        assert summary["errors"][0]["sheet_name"] == "Broken_Sheet_Test"
        print("[PASS] Fault isolation: 1 failing sheet logged without crashing the other 3 sheets")

        # Verify Instructor call parameters (Rule 4)
        for call in mock_client.completions.calls:
            assert call["max_retries"] == 3, f"Expected max_retries=3, got {call['max_retries']}"
            assert call["temperature"] == 0.0, f"Expected temperature=0.0, got {call['temperature']}"
        print(f"[PASS] Rule 4: All {len(mock_client.completions.calls)} Instructor calls enforced max_retries=3 & temperature=0")

        # Verify MongoDB records (Rule 5)
        stored_docs = mock_collection.find()
        assert len(stored_docs) == 3, f"Expected 3 MongoDB records, got {len(stored_docs)}"
        by_sheet = {d["sheet_name"]: d for d in stored_docs}

        for name in ("Supplier_EN_Merged", "Yiwu_CN_LargeTable", "Marks_Summary_WeirdLayout"):
            doc = by_sheet[name]
            for req_key in ("source_file", "sheet_name", "content_hash", "processed_at", "extracted_data", "raw_markdown_snapshot", "image_paths"):
                assert req_key in doc, f"Missing required MongoDB key {req_key!r} on {name}"
            # Ensure no raw bytes anywhere in stored document
            assert not any(isinstance(v, (bytes, bytearray)) for v in doc.values()), "Raw binary must NOT be stored in MongoDB"

        d1 = by_sheet["Supplier_EN_Merged"]["extracted_data"]
        assert d1["document_date"] == "2026-08-25"
        assert d1["invoice_no"] == "INV-2026-881"
        assert d1["container_no"] == "MSCU9928174"
        assert d1["consignee_name"] == "SHARMA IMPORTS DELHI"
        assert len(d1["items"]) == 2
        assert d1["total_ctn"] == 32.0
        assert d1["total_qty"] == 3200.0
        assert d1["total_amount_usd"] == 5300.0  # 1200*2.50 + 2000*1.15
        assert len(by_sheet["Supplier_EN_Merged"]["image_paths"]) == 1
        assert "BIS R-41098765" in d1["ocr_notes"]

        d2 = by_sheet["Yiwu_CN_LargeTable"]["extracted_data"]
        assert len(d2["items"]) == 65, f"Expected all 65 merged items from 2 chunks, got {len(d2['items'])}"
        assert d2["total_ctn"] == 130.0
        assert d2["total_qty"] == 3250.0  # 65 * (2 * 25)

        d3 = by_sheet["Marks_Summary_WeirdLayout"]["extracted_data"]
        assert len(d3["items"]) == 2
        assert d3["items"][0]["net_weight_kg"] == 120.0 and d3["items"][0]["gross_weight_kg"] == 150.0
        assert d3["items"][0]["item_date"] == "2026-08-26"
        assert d3["items"][1]["item_date"] == "2026-08-26"
        assert d3["total_amount_usd"] == 2340.0
        print("[PASS] Rule 5: All 3 sheets verified in MongoDB with clean Pydantic dumps, totals, audit Markdown, and image paths")

        # Verify duplicate file+sheet hash skip on re-run
        summary_rerun = process_workbook(
            input_path=wb_path,
            extractor=extractor,
            repository=repo,
            max_rows_per_chunk=50,
            image_output_dir=upload_img_dir,
            ocr_fn=fake_ocr,
            force=False,
        )
        statuses = [r["db"]["status"] for r in summary_rerun["results"]]
        assert statuses == ["skipped_duplicate", "skipped_duplicate", "skipped_duplicate"], f"Expected duplicate skips, got {statuses}"
        print("[PASS] Duplicate check: Re-running identical workbook cleanly skipped all 3 duplicate file+sheet hashes")

        print("\nALL PIPELINE TESTS PASSED SUCCESSFULLY!")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        for img in created_images:
            try:
                img.unlink(missing_ok=True)
            except OSError:
                pass


if __name__ == "__main__":
    run_all_tests()
