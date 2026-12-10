"""Validated canonical schemas for variable-format supplier packing workbooks."""
from __future__ import annotations

from typing import Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


CANONICAL_FIELDS = (
    "description", "chinese_name", "mark", "receipt", "material", "model_no",
    "ctn", "qty_per_ctn", "qty", "uqc", "net_wt_kg", "gross_wt_kg", "cbm",
    "unit_price_usd", "amount_usd", "hsn_code",
)


class HeaderMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")

    header_row: int = Field(ge=0)
    columns: Dict[str, Optional[int]]
    confidence: float = Field(ge=0, le=1)

    @field_validator("columns")
    @classmethod
    def validate_column_indices(cls, value: Dict[str, Optional[int]]) -> Dict[str, Optional[int]]:
        unknown = set(value) - set(CANONICAL_FIELDS)
        if unknown:
            raise ValueError(f"Unknown canonical fields: {sorted(unknown)}")
        if any(index is not None and index < 0 for index in value.values()):
            raise ValueError("Column indices must be zero-based non-negative integers")
        return value


class PackingListItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    source_sheet: str
    source_row: int = Field(ge=1)
    mark: str = ""
    receipt: str = ""
    description: str = ""
    chinese_name: str = ""
    material: str = ""
    model_no: str = ""
    ctn: float = Field(default=0, ge=0)
    qty_per_ctn: float = Field(default=0, ge=0)
    qty: float = Field(default=0, ge=0)
    uqc: str = "PCS"
    net_wt_kg: float = Field(default=0, ge=0)
    gross_wt_kg: float = Field(default=0, ge=0)
    cbm: float = Field(default=0, ge=0)
    unit_price_usd: float = Field(default=0, ge=0)
    amount_usd: float = Field(default=0, ge=0)
    hsn_code: str = ""
    needs_review: bool = False
    review_reason: str = ""

    @field_validator("uqc", mode="before")
    @classmethod
    def normalize_unit(cls, value: object) -> str:
        raw = str(value or "PCS").strip().upper()
        if raw in {"PC", "PCS", "PIECE", "PIECES", "个", "件", "只"}:
            return "PCS"
        if raw in {"KG", "KGS", "公斤"}:
            return "KGS"
        if raw in {"DOZ", "DOZEN", "打"}:
            return "DOZ"
        return raw or "PCS"


class SheetSummary(BaseModel):
    sheet_name: str
    item_count: int = Field(ge=0)
    marka_names: List[str] = Field(default_factory=list)
    total_ctn: float = Field(default=0, ge=0)
    total_qty: float = Field(default=0, ge=0)
    total_net_wt_kg: float = Field(default=0, ge=0)
    total_gross_wt_kg: float = Field(default=0, ge=0)
    total_cbm: float = Field(default=0, ge=0)
    total_amount_usd: float = Field(default=0, ge=0)
    confidence: float = Field(default=0, ge=0, le=1)
    needs_review: bool = False
    review_reason: str = ""


class WorkbookExtraction(BaseModel):
    source_file: str
    packing_list_items: List[PackingListItem] = Field(default_factory=list)
    sheet_summaries: List[SheetSummary] = Field(default_factory=list)
    total_ctn: float = Field(default=0, ge=0)
    total_qty: float = Field(default=0, ge=0)
    total_net_wt_kg: float = Field(default=0, ge=0)
    total_gross_wt_kg: float = Field(default=0, ge=0)
    total_cbm: float = Field(default=0, ge=0)
    total_amount_usd: float = Field(default=0, ge=0)
    review_sheets: List[str] = Field(default_factory=list)
    skipped_sheets: List[str] = Field(default_factory=list)
    shipment_meta: Dict[str, str] = Field(default_factory=dict)
    declared_items: List[Dict[str, str]] = Field(default_factory=list)  # rows of the client's own packing list: mark, description, ctn
    declared_ctn_by_mark: Dict[str, float] = Field(default_factory=dict)
    declared_totals: Dict[str, float] = Field(default_factory=dict)  # container/client figures: ctn, cbm, gross_wt_kg
