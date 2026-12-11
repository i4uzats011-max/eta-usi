from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field, field_validator


CanonicalColumnRole = Literal[
    "sr_no",
    "image",
    "marka",
    "mark_ctn",
    "so_number",
    "item_name_en",
    "item_name_cn",
    "item_name_any",
    "description",
    "model_no",
    "material",
    "color",
    "use_for",
    "unit",
    "ctn",
    "pcs_per_ctn",
    "total_pcs",
    "qty_any",
    "l_cm",
    "b_cm",
    "h_cm",
    "dims_str",
    "unit_cbm",
    "total_cbm",
    "cbm_any",
    "unit_gw",
    "total_gw",
    "gw_any",
    "net_wt",
    "unit_net_wt",
    "rate",
    "amount",
    "hsn_code",
    "magnetic",
    "bluetooth",
    "battery",
    "logo",
    "supplier",
    "tel",
]


class SidePhotoTableSchema(BaseModel):
    """Schema for a side-by-side photo/component detail table inside a packing list sheet."""
    header_row: int = Field(..., ge=1)
    data_start_row: int = Field(..., ge=1)
    min_col: int = Field(..., ge=1)
    sr_col: Optional[int] = Field(default=None, ge=1)
    desc_col: int = Field(..., ge=1)
    img_col: int = Field(..., ge=1)
    note_col: Optional[int] = Field(default=None, ge=1)


class SheetSchemaMapping(BaseModel):
    """Pydantic-enforced column mapping for any heterogeneous user Packing List sheet."""
    sheet_name: str
    header_rows: list[int] = Field(default_factory=list)
    data_start_row: int = Field(..., ge=1)
    columns: dict[str, int] = Field(default_factory=dict)
    confidence_by_col: dict[str, float] = Field(default_factory=dict)
    method: str = Field(default="hybrid_semantic")
    side_table: Optional[SidePhotoTableSchema] = None


class LLMItemTranslation(BaseModel):
    """Structured translation & Indian Customs HSN/UQC classification returned via Instructor/Ollama."""
    idx: int
    english_name: str = Field(..., min_length=1)
    hsn_code: str = Field(default="")
    uqc: str = Field(default="PCS")


class LLMItemTranslationBatch(BaseModel):
    items: list[LLMItemTranslation] = Field(default_factory=list)


class LLMSheetSchemaResponse(BaseModel):
    """Structured sheet schema returned by Instructor + Ollama when inspecting an unknown Excel layout."""
    header_rows: list[int] = Field(default_factory=list)
    data_start_row: int = Field(..., ge=1)
    columns: dict[str, int] = Field(default_factory=dict)
    cn_name: str = ""
    en_name: str = ""
    marka: str = ""


class SummaryLotSchema(BaseModel):
    """Validated row from Sheet 1 (Container Summary / Loading Plan)."""
    row_idx: int
    warehouse_entry: str = ""
    receipt_no: str = ""
    receipt_date: Optional[str] = None
    marka: str = ""
    cn_name: str = ""
    en_name: str = ""
    packaging: str = ""
    material: str = ""
    cargo_type: str = "normal"
    ctn: float = Field(default=0.0, ge=0.0)
    weight_kg: float = Field(default=0.0, ge=0.0)
    cbm: float = Field(default=0.0, ge=0.0)
    is_pallet: bool = False


class PartyDetailsSchema(BaseModel):
    """Exporter / Consignee / Shipping header block for Packing List & Commercial Invoice."""
    exporter_name: str
    exporter_address: str
    consignee_name: str
    consignee_address: str
    consignee_gst: str = ""
    invoice_no: str
    date_str: str
    container_no: str
    bl_no: str = "PENDING"
    vessel: str = "VESSEL"
    port_of_discharge: str = "MUNDRA, INDIA"
    payment_terms: str = "AT SIGHT"
    pre_carriage_by: str = "BY SEA"
    country_of_origin: str = "CHINA"
    country_of_destination: str = "INDIA"
    final_destination: str = "KATHUWAS, RJ (CIF)"


class PackingListItemSchema(BaseModel):
    """Validated canonical Packing List line item enforced by Pydantic."""
    sr_no: int = Field(..., ge=1)
    plan_id: str
    sheet_name: str
    row_idx: int
    marka: str = ""
    receipt_no: str = ""
    raw_name: str = ""
    cn_name: str = ""
    description: str = ""
    customs_name: str = Field(..., min_length=1)
    hsn_code: str = ""
    uqc: str = "PCS"
    model_no: str = ""
    material: str = ""
    use_for: str = ""
    l_cm: Optional[float] = Field(default=None, ge=0.0)
    b_cm: Optional[float] = Field(default=None, ge=0.0)
    h_cm: Optional[float] = Field(default=None, ge=0.0)
    calc_unit_cbm: float = Field(default=0.0, ge=0.0)
    party_ctn: float = Field(default=0.0, ge=0.0)
    loaded_ctn_alloc: float = Field(default=0.0, ge=0.0)
    pcs_per_ctn: float = Field(default=0.0, ge=0.0)
    total_pcs: float = Field(default=0.0, ge=0.0)
    billing_qty: float = Field(default=0.0, ge=0.0)
    net_wt_kg: float = Field(default=0.0, ge=0.0)
    gross_wt_kg: float = Field(default=0.0, ge=0.0)
    loaded_net_wt_alloc: float = Field(default=0.0, ge=0.0)
    loaded_gross_wt_alloc: float = Field(default=0.0, ge=0.0)
    total_cbm: float = Field(default=0.0, ge=0.0)
    loaded_cbm_alloc: float = Field(default=0.0, ge=0.0)
    cbm_source: str = ""
    cbm_calc_formula: str = ""
    load_match_status: str = ""
    is_pallet: bool = False
    shared_package_group: str = ""
    wh_cn_name: str = ""
    saved_image_path: str = ""
    image_embed_path: str = ""
    web_image_path: str = ""
    all_image_paths: list[str] = Field(default_factory=list)
    ai_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    remarks: list[str] = Field(default_factory=list)

    @field_validator("uqc", mode="before")
    @classmethod
    def _clean_uqc(cls, v):
        s = str(v or "PCS").strip().upper()
        return s or "PCS"


class CommercialInvoiceItemSchema(BaseModel):
    """Validated Commercial Invoice line item with calibrated USD rate & amount."""
    sr_no: int = Field(..., ge=1)
    marka: str = ""
    product_name: str = Field(..., min_length=1)
    cn_name: str = ""
    hsn_code: str = ""
    uqc: str = "PCS"
    ctn: float = Field(default=0.0, ge=0.0)
    net_wt_kg: float = Field(default=0.0, ge=0.0)
    gross_wt_kg: float = Field(default=0.0, ge=0.0)
    cbm: float = Field(default=0.0, ge=0.0)
    quantity: float = Field(default=0.0, ge=0.0)
    unit_rate_usd: float = Field(default=0.0, ge=0.0)
    amount_usd: float = Field(default=0.0, ge=0.0)
    rate_source: str = "ESTIMATED"
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)


class SheetReconciliationSchema(BaseModel):
    """Links each heterogeneous user sheet to 1+ lots/markas in the Summary sheet."""
    sheet_name: str
    marka: str = ""
    receipt_no: str = ""
    wh_cn_name: str = ""
    match_status: str
    has_mismatch: bool = False
    item_rows: int = Field(default=0, ge=0)
    images_linked: int = Field(default=0, ge=0)
    lp_ctn: float = Field(default=0.0, ge=0.0)
    lp_cbm: float = Field(default=0.0, ge=0.0)
    lp_wt: float = Field(default=0.0, ge=0.0)
    pl_ctn: float = Field(default=0.0, ge=0.0)
    pl_cbm: float = Field(default=0.0, ge=0.0)
    pl_wt: float = Field(default=0.0, ge=0.0)
    allocated_ctn: float = Field(default=0.0, ge=0.0)
    allocated_cbm: float = Field(default=0.0, ge=0.0)
    allocated_wt: float = Field(default=0.0, ge=0.0)
    cbm_delta: float = 0.0
    ctn_delta: float = 0.0
    wt_delta: float = 0.0
    matched_lp_rows: list[int] = Field(default_factory=list)


class ContainerPackInvDocument(BaseModel):
    """Complete Pydantic-enforced container Packing List + Commercial Invoice package."""
    plan_id: str
    source_file: str
    party_details: PartyDetailsSchema
    summary_lots: list[SummaryLotSchema] = Field(default_factory=list)
    packing_list_items: list[PackingListItemSchema] = Field(default_factory=list)
    invoice_items: list[CommercialInvoiceItemSchema] = Field(default_factory=list)
    sheet_reconciliations: list[SheetReconciliationSchema] = Field(default_factory=list)
    total_ctn: float = Field(default=0.0, ge=0.0)
    total_cbm: float = Field(default=0.0, ge=0.0)
    total_net_wt_kg: float = Field(default=0.0, ge=0.0)
    total_gross_wt_kg: float = Field(default=0.0, ge=0.0)
    total_invoice_usd: float = Field(default=0.0, ge=0.0)
