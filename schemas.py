"""Strict Pydantic v2 schemas for multi-sheet Excel & image customs extraction.

Enforces:
- ISO dates (`YYYY-MM-DD`) via custom field validators
- Numeric cleanup (stripping currency symbols, commas, units, parentheses)
- Standardized Indian Customs UQC units (`PCS`, `KGS`, `DOZ`, `SET`, `PAIR`, `MTR`, `CTN`)
- Net weight <= Gross weight sanity normalization
"""
from __future__ import annotations

import math
import re
from datetime import date, datetime
from typing import Any, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


_CURRENCY_AND_NOISE_RE = re.compile(r"[^\d.\-()]")
_ISO_DATE_RE = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})")
_DMY_DATE_RE = re.compile(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})")
_YMD_COMPACT_RE = re.compile(r"^(\d{4})(\d{2})(\d{2})$")


_ACCOUNTING_NEG_RE = re.compile(r"^\s*\(\s*([^\(\)]+)\s*\)\s*$")
_UNIT_EXPONENT_RE = re.compile(r"\b(?:m3|cm3|mm3|ft3|m2|cm2)\b", re.IGNORECASE)


def clean_numeric(value: Any, default: float = 0.0) -> float:
    """Strip currency symbols ($, ¥, ￥, ₹, €, RMB, USD), commas, and unit suffixes into a clean float."""
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        if math.isnan(value) or math.isinf(value):
            return default
        return float(value)

    raw = str(value).strip()
    if not raw or raw.lower() in {"nan", "none", "null", "n/a", "-", "--"}:
        return default

    # Detect accounting negative format like "($1,250.50)"
    negative = False
    acct_m = _ACCOUNTING_NEG_RE.match(raw)
    if acct_m:
        negative = True
        raw = acct_m.group(1)

    # Remove volume/area exponent units like "m3", "cm3" before extracting the numeric token
    raw = _UNIT_EXPONENT_RE.sub("", raw).replace(",", "")
    match = re.search(r"-?\d+(?:\.\d+)?", raw)
    if not match:
        return default
    try:
        num = float(match.group(0))
        if math.isnan(num) or math.isinf(num):
            return default
        return -abs(num) if negative else num
    except ValueError:
        return default


def normalize_date_str(value: Any) -> Optional[str]:
    """Normalize arbitrary date values (datetime, Excel strings, DD/MM/YYYY, YYYY/MM/DD) to YYYY-MM-DD."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d")

    raw = re.sub(r"\s+", " ", str(value)).strip()
    if not raw or raw.lower() in {"nan", "none", "null", "n/a", "-"}:
        return None

    m = _ISO_DATE_RE.match(raw)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1900 <= year <= 2100 and 1 <= month <= 12 and 1 <= day <= 31:
            return f"{year:04d}-{month:02d}-{day:02d}"

    m2 = _DMY_DATE_RE.match(raw)
    if m2:
        first, second, year = int(m2.group(1)), int(m2.group(2)), int(m2.group(3))
        # Prefer DD/MM/YYYY (India/China standard), swap if month > 12
        day, month = (first, second) if second <= 12 else (second, first)
        if 1900 <= year <= 2100 and 1 <= month <= 12 and 1 <= day <= 31:
            return f"{year:04d}-{month:02d}-{day:02d}"

    m3 = _YMD_COMPACT_RE.match(raw)
    if m3:
        year, month, day = int(m3.group(1)), int(m3.group(2)), int(m3.group(3))
        if 1900 <= year <= 2100 and 1 <= month <= 12 and 1 <= day <= 31:
            return f"{year:04d}-{month:02d}-{day:02d}"

    for fmt in ("%d-%b-%Y", "%d %b %Y", "%b %d, %Y", "%B %d, %Y", "%Y年%m月%d日"):
        try:
            return datetime.strptime(raw, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue

    raise ValueError(f"Invalid date format (expected YYYY-MM-DD or parseable date): {value!r}")


class LineItem(BaseModel):
    """Single normalized packing-list / commercial-invoice line item."""

    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    mark: str = Field(default="", description="Shipping mark / Marka / Customer code")
    receipt_no: str = Field(default="", description="Warehouse receipt or entry number")
    item_name: str = Field(..., min_length=1, description="Clean English item description for Indian customs")
    chinese_name: str = Field(default="", description="Original Chinese item description if present")
    material: str = Field(default="", description="Material composition if present")
    model_no: str = Field(default="", description="Product model / style / SKU number")
    hsn_code: str = Field(default="", description="6-digit or 8-digit HSN / HS tariff code")
    ctn: float = Field(default=0.0, ge=0.0, description="Total number of cartons / packages")
    qty_per_ctn: float = Field(default=0.0, ge=0.0, description="Units per carton")
    qty: float = Field(default=0.0, ge=0.0, description="Total quantity in UQC")
    unit: str = Field(default="PCS", description="Standardized UQC unit: PCS, KGS, DOZ, SET, PAIR, MTR, CTN")
    net_weight_kg: float = Field(default=0.0, ge=0.0, description="Total net weight in kilograms")
    gross_weight_kg: float = Field(default=0.0, ge=0.0, description="Total gross weight in kilograms")
    cbm: float = Field(default=0.0, ge=0.0, description="Total volume in cubic meters (CBM)")
    unit_price_usd: float = Field(default=0.0, ge=0.0, description="Unit price in USD")
    amount_usd: float = Field(default=0.0, ge=0.0, description="Line total amount in USD")
    item_date: Optional[str] = Field(default=None, description="Item or receipt date in YYYY-MM-DD format")

    @field_validator(
        "ctn",
        "qty_per_ctn",
        "qty",
        "net_weight_kg",
        "gross_weight_kg",
        "cbm",
        "unit_price_usd",
        "amount_usd",
        mode="before",
    )
    @classmethod
    def _validate_numeric(cls, v: Any) -> float:
        return max(0.0, clean_numeric(v, default=0.0))

    @field_validator("item_date", mode="before")
    @classmethod
    def _validate_item_date(cls, v: Any) -> Optional[str]:
        return normalize_date_str(v)

    @field_validator("unit", mode="before")
    @classmethod
    def _normalize_unit(cls, v: Any) -> str:
        raw = str(v or "PCS").strip().upper()
        if any(k in raw for k in ("DOZ", "DOZEN", "打")):
            return "DOZ"
        if any(k in raw for k in ("KG", "KGS", "KILO", "公斤", "千克")):
            return "KGS"
        if any(k in raw for k in ("SET", "套")):
            return "SET"
        if any(k in raw for k in ("PAIR", "PRS", "双", "对")):
            return "PAIR"
        if any(k in raw for k in ("MTR", "METER", "米")):
            return "MTR"
        if any(k in raw for k in ("CTN", "CARTON", "BOX", "箱")):
            return "CTN"
        return "PCS"

    @field_validator("hsn_code", mode="before")
    @classmethod
    def _clean_hsn(cls, v: Any) -> str:
        if v is None:
            return ""
        digits = re.sub(r"\D", "", str(v))
        return digits[:8] if len(digits) >= 4 else ""

    @model_validator(mode="after")
    def _enforce_consistency(self) -> "LineItem":
        # Infer missing total qty from ctn * qty_per_ctn
        if self.qty == 0.0 and self.ctn > 0.0 and self.qty_per_ctn > 0.0:
            self.qty = round(self.ctn * self.qty_per_ctn, 4)

        # Ensure Net Weight never exceeds Gross Weight when both are supplied
        if self.net_weight_kg > 0.0 and self.gross_weight_kg > 0.0 and self.net_weight_kg > self.gross_weight_kg:
            self.net_weight_kg, self.gross_weight_kg = self.gross_weight_kg, self.net_weight_kg

        # Compute line amount if missing
        if self.amount_usd == 0.0 and self.unit_price_usd > 0.0:
            billing_qty = self.net_weight_kg if (self.unit == "KGS" and self.net_weight_kg > 0.0) else self.qty
            if billing_qty > 0.0:
                self.amount_usd = round(billing_qty * self.unit_price_usd, 2)

        return self


class SheetExtraction(BaseModel):
    """Normalized extraction result for one Excel worksheet (or merged chunks of one worksheet)."""

    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    sheet_name: str = Field(..., description="Source worksheet name")
    document_date: Optional[str] = Field(default=None, description="Document / invoice / receipt date (YYYY-MM-DD)")
    invoice_no: str = Field(default="", description="Invoice or reference number if present")
    container_no: str = Field(default="", description="Container number if present")
    exporter_name: str = Field(default="", description="Shipper / exporter name if present")
    consignee_name: str = Field(default="", description="Indian consignee / buyer / customer name if present")
    consignee_gstin: str = Field(default="", description="Indian consignee GSTIN if present")
    port_of_discharge: str = Field(default="", description="Indian destination port if present")
    currency: str = Field(default="USD", description="Invoice currency code (USD, RMB, INR, etc.)")
    items: List[LineItem] = Field(default_factory=list, description="Validated line items extracted from this sheet")
    ocr_notes: str = Field(default="", description="Relevant text extracted from embedded images")
    image_paths: List[str] = Field(default_factory=list, description="Local relative paths to extracted embedded images")
    total_ctn: float = Field(default=0.0, ge=0.0)
    total_qty: float = Field(default=0.0, ge=0.0)
    total_net_weight_kg: float = Field(default=0.0, ge=0.0)
    total_gross_weight_kg: float = Field(default=0.0, ge=0.0)
    total_cbm: float = Field(default=0.0, ge=0.0)
    total_amount_usd: float = Field(default=0.0, ge=0.0)

    @field_validator("document_date", mode="before")
    @classmethod
    def _validate_doc_date(cls, v: Any) -> Optional[str]:
        return normalize_date_str(v)

    @field_validator("currency", mode="before")
    @classmethod
    def _normalize_currency(cls, v: Any) -> str:
        raw = str(v or "USD").strip().upper()
        if any(k in raw for k in ("RMB", "CNY", "¥", "￥")):
            return "RMB"
        if any(k in raw for k in ("INR", "₹")):
            return "INR"
        return "USD"

    @model_validator(mode="after")
    def _recompute_totals(self) -> "SheetExtraction":
        if self.items:
            self.total_ctn = round(sum(i.ctn for i in self.items), 4)
            self.total_qty = round(sum(i.qty for i in self.items), 4)
            self.total_net_weight_kg = round(sum(i.net_weight_kg for i in self.items), 4)
            self.total_gross_weight_kg = round(sum(i.gross_weight_kg for i in self.items), 4)
            self.total_cbm = round(sum(i.cbm for i in self.items), 4)
            self.total_amount_usd = round(sum(i.amount_usd for i in self.items), 2)
        return self
