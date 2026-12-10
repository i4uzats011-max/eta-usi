from __future__ import annotations

import base64
import json
import os
import sys
import tempfile
from http.server import BaseHTTPRequestHandler

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from ml_engine.excel_image_extractor import extract_workbook_images
from ml_engine.llm_understanding import get_active_llm_providers
from ml_engine.pl_ci_engine import PL_CI_MODEL_PATH, PackingInvoiceModel
from ml_engine.pl_ci_generator import build_pack_inv_document, export_pl_ci_workbooks
from ml_engine.semantic_schema_matcher import SCHEMA_MODEL_PATH, SemanticSchemaMatcher
from ml_engine.sheet_ai_analyzer import analyze_chinese_workbook


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status_code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/health"):
            matcher = SemanticSchemaMatcher.load(SCHEMA_MODEL_PATH, enable_sbert=False)
            model_loaded = os.path.exists(PL_CI_MODEL_PATH)
            self._send_json(200, {
                "status": "ok",
                "learned_headers": len(matcher.learned_headers),
                "pl_ci_model_present": model_loaded,
                "active_llm_providers": get_active_llm_providers(),
            })
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if not self.path.startswith("/api/process"):
            self._send_json(404, {"error": "Not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length)
            payload = json.loads(raw_body.decode("utf-8"))
            filename = os.path.basename(payload.get("filename") or "workbook.xlsx")
            file_b64 = payload.get("file_base64") or ""
            if not file_b64:
                self._send_json(400, {"error": "Missing file_base64"})
                return

            # Optional per-request LLM key overrides
            for env_k in ("GEMINI_API_KEY", "NVIDIA_API_KEY", "GROQ_API_KEY", "XAI_API_KEY"):
                val = (payload.get(env_k.lower()) or "").strip()
                if val:
                    os.environ[env_k] = val

            with tempfile.TemporaryDirectory() as tmpdir:
                in_path = os.path.join(tmpdir, filename)
                with open(in_path, "wb") as f:
                    f.write(base64.b64decode(file_b64))

                img_idx = extract_workbook_images(in_path, output_dir=os.path.join(tmpdir, "imgs"))
                pl_ci = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()
                analysis = analyze_chinese_workbook(in_path, image_index=img_idx, pl_ci_model=pl_ci)
                doc = build_pack_inv_document(analysis, pl_ci_model=pl_ci)
                exported = export_pl_ci_workbooks(doc, out_dir=os.path.join(tmpdir, "out"))

                with open(exported["normal"], "rb") as fn:
                    normal_b64 = base64.b64encode(fn.read()).decode("ascii")
                with open(exported["with_image"], "rb") as fi:
                    with_img_b64 = base64.b64encode(fi.read()).decode("ascii")

            self._send_json(200, {
                "plan_id": doc.plan_id,
                "total_ctn": doc.total_ctn,
                "total_cbm": doc.total_cbm,
                "total_net_wt_kg": doc.total_net_wt_kg,
                "total_gross_wt_kg": doc.total_gross_wt_kg,
                "total_invoice_usd": doc.total_invoice_usd,
                "active_llm_providers": get_active_llm_providers(),
                "sheet_reconciliations": [sr.model_dump() for sr in doc.sheet_reconciliations],
                "packing_list_preview": [p.model_dump(exclude={"remarks"}) for p in doc.packing_list_items[:80]],
                "invoice_preview": [i.model_dump() for i in doc.invoice_items[:80]],
                "downloads": {
                    "normal_filename": os.path.basename(exported["normal"]),
                    "normal_base64": normal_b64,
                    "with_image_filename": os.path.basename(exported["with_image"]),
                    "with_image_base64": with_img_b64,
                },
            })
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})
