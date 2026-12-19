import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export type LoadingRiskTier = 'SAFE' | 'MODERATE' | 'HIGH_RISK';
export type LoadingZone = 'FRONT_SAFE' | 'MID_MODERATE' | 'DOOR_RISKY';
export type SplitPreferenceMode = 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
export type GoodsOrderMode = 'BALANCED' | 'LIFO_RECENT' | 'FIFO_OLDEST';

export interface ILoadingSequenceItem {
  sequence_no: number;
  zone: LoadingZone;
  zone_label: string;
  receipt_id: string;
  receipt: string;
  warehouse: string;
  warehouse_entry: string;
  date: string;
  china_raw_date: string;
  party: string;
  phone: string;
  main_marka: string;
  sub_marka: string;
  packaging: string;
  commodity: string;
  chinese: string;
  english: string;
  item_category: string;
  item_use: string;
  cargo_type: string;
  hsn_code: string;
  gst_rate: number;
  rate: string;
  warehouse_notes: string;
  warehouse_remarks: string;
  sales_remarks: string;
  is_labbler_goods: boolean;
  warehouse_status: string;
  stock_status: string;
  china_customs_remarks: string;
  india_customs_remarks: string;
  customer_description: string;
  why_loading: string;
  document_remarks: string;
  other_remarks: string;
  why_risky: string;
  china_export_tax_flag: boolean;
  china_export_tax_reason: string;
  ai_clearance_summary: string;
  risk_score: number; // 0.0 .. 1.0
  risk_tier: LoadingRiskTier;
  risk_reasons: string[];
  bis_required: boolean;
  received_cartons: number;
  received_cbm: number;
  received_weight_kg: number;
  loaded_cartons: number;
  available_cartons: number;
  available_cbm: number;
  loaded_cbm: number;
  available_weight_kg: number;
  loaded_weight_kg: number;
  density_kg_per_cbm: number;
  is_partial_split: boolean;
  split_reason: string;
  mandatory_included: boolean;
}

export interface IOptimizedContainerManifest {
  container_index: number;
  container_no: string;
  warehouse: string;
  warehouses_included: string[];
  is_mixed_warehouse: boolean;
  target_cbm: number;
  max_weight_kg: number;
  total_cbm: number;
  cbm_utilization_pct: number;
  total_weight_kg: number;
  weight_utilization_pct: number;
  total_cartons: number;
  item_count: number;
  risk_ratio_pct: number;
  safe_cbm: number;
  safe_cbm_pct: number;
  moderate_cbm: number;
  moderate_cbm_pct: number;
  high_risk_cbm: number;
  high_risk_cbm_pct: number;
  symmetry_status: 'OPTIMAL_68_CBM' | 'PARTIAL_REMAINDER' | 'WEIGHT_BALANCED';
  loading_sequence: ILoadingSequenceItem[];
}

export interface IUnassignedWarehouseItem {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  warehouse_entry: string;
  party: string;
  phone: string;
  main_marka: string;
  sub_marka: string;
  packaging: string;
  commodity: string;
  chinese: string;
  english: string;
  hsn_code: string;
  date: string;
  warehouse_remarks: string;
  china_customs_remarks: string;
  india_customs_remarks: string;
  remaining_cartons: number;
  remaining_cbm: number;
  remaining_weight_kg: number;
  risk_score: number;
  risk_tier: LoadingRiskTier;
  excluded_by_user: boolean;
  reason: string;
}

export interface IDraftLoadingPlan extends Document {
  plan_key: string;
  trigger_source: string;
  include_receipts: string[];
  exclude_receipts: string[];
  include_markas?: string[];
  exclude_markas?: string[];
  container_overrides?: Array<{
    container_no?: string;
    warehouse?: string;
    container_slot: number;
    target_cbm?: number;
    max_weight_kg?: number;
    min_safe_pct?: number;
    human_suggestion?: string;
  }>;
  warehouse_filter: string[];
  mix_warehouses: boolean;
  split_mode: SplitPreferenceMode;
  target_cbm: number;
  max_weight_kg: number;
  strict_target_cbm?: boolean;
  only_safe_containers?: boolean;
  safe_containers_count?: number;
  goods_order_mode?: GoodsOrderMode;
  recent_days_only?: number;
  china_synced_only?: boolean;
  include_rnf_receipts?: boolean;
  stock_diagnostics?: {
    raw_matched_docs: number;
    available_receipts: number;
    available_cbm: number;
    excluded_shipped_or_zero: number;
    excluded_frozen_in_process: number;
    excluded_unsynced_legacy: number;
    excluded_rnf_placeholders: number;
    excluded_outside_recent_days: number;
    frozen_plans_active: number;
    frozen_cbm_locked: number;
  };
  historical_profile: {
    containers_analyzed: number;
    learned_safe_cbm_pct: number;
    learned_risky_cbm_pct: number;
    learned_safe_to_risk_ratio: number;
    risk_cap_per_container_cbm: number;
    learned_avg_cbm?: number;
    learned_avg_weight_kg?: number;
    learned_split_rate_pct?: number;
    learned_top_markas?: string[];
  };
  summary: {
    total_containers: number;
    total_assigned_cbm: number;
    total_assigned_weight_kg: number;
    total_assigned_cartons: number;
    total_unassigned_receipts: number;
    total_unassigned_cbm: number;
    avg_cbm_utilization_pct: number;
  };
  containers: IOptimizedContainerManifest[];
  unassigned_warehouse_goods: IUnassignedWarehouseItem[];
  computed_at: Date;
  updatedAt: Date;
  createdAt: Date;
}

const DraftLoadingPlanSchema = new Schema<IDraftLoadingPlan>(
  {
    plan_key: { type: String, required: true, unique: true, default: 'draft_loading_plan' },
    trigger_source: { type: String, default: 'auto_warehouse_sync' },
    include_receipts: { type: [String], default: [] },
    exclude_receipts: { type: [String], default: [] },
    include_markas: { type: [String], default: [] },
    exclude_markas: { type: [String], default: [] },
    container_overrides: { type: Schema.Types.Mixed, default: [] },
    warehouse_filter: { type: [String], default: [] },
    mix_warehouses: { type: Boolean, default: false },
    split_mode: { type: String, enum: ['EXCEPTION_ONLY', 'NO_SPLIT', 'ALLOW_SPLIT'], default: 'EXCEPTION_ONLY' },
    target_cbm: { type: Number, default: 68.0 },
    max_weight_kg: { type: Number, default: 28000 },
    strict_target_cbm: { type: Boolean, default: true },
    only_safe_containers: { type: Boolean, default: false },
    safe_containers_count: { type: Number, default: 0 },
    goods_order_mode: { type: String, enum: ['BALANCED', 'LIFO_RECENT', 'FIFO_OLDEST'], default: 'LIFO_RECENT' },
    recent_days_only: { type: Number, default: 0 },
    china_synced_only: { type: Boolean, default: true },
    include_rnf_receipts: { type: Boolean, default: false },
    stock_diagnostics: { type: Schema.Types.Mixed, default: {} },
    historical_profile: { type: Schema.Types.Mixed, default: {} },
    summary: { type: Schema.Types.Mixed, default: {} },
    containers: { type: Schema.Types.Mixed, default: [] },
    unassigned_warehouse_goods: { type: Schema.Types.Mixed, default: [] },
    computed_at: { type: Date, default: Date.now },
  },
  { timestamps: true, strict: false }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.DraftLoadingPlan) { DraftLoadingPlanSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.DraftLoadingPlan); }
export default createPgAwareModel(mongoose.models.DraftLoadingPlan ||
  mongoose.model<IDraftLoadingPlan>('DraftLoadingPlan', DraftLoadingPlanSchema));
