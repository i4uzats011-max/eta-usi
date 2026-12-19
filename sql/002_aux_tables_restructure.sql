-- Auto-generated native SQL schema for all structured auxiliary, log, and ML collections.
-- Safe to execute multiple times (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS customs_ml_vectors (
  id TEXT PRIMARY KEY,
  vector_key TEXT,
  warehouse TEXT,
  item_name TEXT,
  uqc TEXT,
  record_type TEXT,
  shipment_id TEXT,
  ctn DOUBLE PRECISION,
  net_wt DOUBLE PRECISION,
  gross_wt DOUBLE PRECISION,
  cbm DOUBLE PRECISION,
  gw_per_ctn DOUBLE PRECISION,
  cbm_per_ctn DOUBLE PRECISION,
  tare_per_ctn DOUBLE PRECISION,
  clearance_rate DOUBLE PRECISION,
  vector_dim BIGINT,
  vector JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_vector_key_lower ON customs_ml_vectors (LOWER(vector_key));
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_vector_key ON customs_ml_vectors (vector_key);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_warehouse_lower ON customs_ml_vectors (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_warehouse ON customs_ml_vectors (warehouse);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_item_name_lower ON customs_ml_vectors (LOWER(item_name));
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_item_name ON customs_ml_vectors (item_name);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_uqc ON customs_ml_vectors (uqc);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_record_type ON customs_ml_vectors (record_type);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_shipment_id ON customs_ml_vectors (shipment_id);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_synced_at_desc ON customs_ml_vectors (synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_created_at_desc ON customs_ml_vectors (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_updated_at_desc ON customs_ml_vectors (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_vectors_raw_doc_gin ON customs_ml_vectors USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS api_usage_logs (
  id TEXT PRIMARY KEY,
  api_name TEXT,
  model TEXT,
  action TEXT,
  status TEXT,
  endpoint TEXT,
  item_count BIGINT,
  latency_ms DOUBLE PRECISION,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_api_name ON api_usage_logs (api_name);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_model ON api_usage_logs (model);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_action ON api_usage_logs (action);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_status ON api_usage_logs (status);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_endpoint ON api_usage_logs (endpoint);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_created_at_desc ON api_usage_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_updated_at_desc ON api_usage_logs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_raw_doc_gin ON api_usage_logs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS customs_ml_cost_tags (
  id TEXT PRIMARY KEY,
  receipt TEXT,
  item_name TEXT,
  container TEXT,
  source_kind TEXT,
  cost_tag TEXT,
  cost_tag_details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_receipt_lower ON customs_ml_cost_tags (LOWER(receipt));
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_receipt ON customs_ml_cost_tags (receipt);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_item_name_lower ON customs_ml_cost_tags (LOWER(item_name));
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_item_name ON customs_ml_cost_tags (item_name);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_container_lower ON customs_ml_cost_tags (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_container ON customs_ml_cost_tags (container);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_source_kind ON customs_ml_cost_tags (source_kind);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_created_at_desc ON customs_ml_cost_tags (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_updated_at_desc ON customs_ml_cost_tags (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_cost_tags_raw_doc_gin ON customs_ml_cost_tags USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS edit_logs (
  id TEXT PRIMARY KEY,
  username TEXT,
  role TEXT,
  action TEXT,
  entity_type TEXT,
  entity_id TEXT,
  description TEXT,
  ip TEXT,
  user_agent TEXT,
  details JSONB,
  timestamp_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_edit_logs_username_lower ON edit_logs (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_edit_logs_username ON edit_logs (username);
CREATE INDEX IF NOT EXISTS idx_edit_logs_role ON edit_logs (role);
CREATE INDEX IF NOT EXISTS idx_edit_logs_action ON edit_logs (action);
CREATE INDEX IF NOT EXISTS idx_edit_logs_entity_type ON edit_logs (entity_type);
CREATE INDEX IF NOT EXISTS idx_edit_logs_entity_id ON edit_logs (entity_id);
CREATE INDEX IF NOT EXISTS idx_edit_logs_timestamp_at_desc ON edit_logs (timestamp_at DESC);
CREATE INDEX IF NOT EXISTS idx_edit_logs_created_at_desc ON edit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_edit_logs_updated_at_desc ON edit_logs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_edit_logs_raw_doc_gin ON edit_logs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS visitor_logs (
  id TEXT PRIMARY KEY,
  visitor_id TEXT,
  ip TEXT,
  path TEXT,
  country TEXT,
  country_code TEXT,
  region TEXT,
  city TEXT,
  isp TEXT,
  device_type TEXT,
  brand TEXT,
  device_model TEXT,
  os TEXT,
  browser TEXT,
  is_mobile BOOLEAN,
  is_tablet BOOLEAN,
  is_desktop BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_visitor_id ON visitor_logs (visitor_id);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_ip ON visitor_logs (ip);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_path ON visitor_logs (path);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_created_at_desc ON visitor_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_updated_at_desc ON visitor_logs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_raw_doc_gin ON visitor_logs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS ai_commodity_bis_caches (
  id TEXT PRIMARY KEY,
  commodity_key TEXT,
  sample_name TEXT,
  ai_provider TEXT,
  bis_required BOOLEAN,
  bis_standard TEXT,
  base_risk_pct DOUBLE PRECISION,
  bis_effective_ym TEXT,
  legal_requirement_category TEXT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_commodity_key_lower ON ai_commodity_bis_caches (LOWER(commodity_key));
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_commodity_key ON ai_commodity_bis_caches (commodity_key);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_ai_provider ON ai_commodity_bis_caches (ai_provider);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_bis_required ON ai_commodity_bis_caches (bis_required);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_verified_at_desc ON ai_commodity_bis_caches (verified_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_created_at_desc ON ai_commodity_bis_caches (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_updated_at_desc ON ai_commodity_bis_caches (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_commodity_bis_caches_raw_doc_gin ON ai_commodity_bis_caches USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS customs_ml_party_profiles (
  id TEXT PRIMARY KEY,
  party_profile_id TEXT,
  marka_prefix TEXT,
  last_commodity TEXT,
  last_container TEXT,
  last_shipment_date TEXT,
  tier TEXT,
  party_profile_tag TEXT,
  resolved_party_label TEXT,
  preferred_whatsapp_chat_key TEXT,
  total_receipts BIGINT,
  delivered_count BIGINT,
  in_container_count BIGINT,
  in_warehouse_count BIGINT,
  confidence DOUBLE PRECISION,
  is_new_party BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_party_profile_id ON customs_ml_party_profiles (party_profile_id);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_marka_prefix_lower ON customs_ml_party_profiles (LOWER(marka_prefix));
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_marka_prefix ON customs_ml_party_profiles (marka_prefix);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_tier ON customs_ml_party_profiles (tier);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_preferred_whatsapp_chat_key ON customs_ml_party_profiles (preferred_whatsapp_chat_key);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_created_at_desc ON customs_ml_party_profiles (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_updated_at_desc ON customs_ml_party_profiles (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_party_profiles_raw_doc_gin ON customs_ml_party_profiles USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS eta_training_snapshots (
  id TEXT PRIMARY KEY,
  snapshot_date TEXT,
  container TEXT,
  container_number TEXT,
  shipping_line TEXT,
  normalized_carrier TEXT,
  warehouse TEXT,
  container_status TEXT,
  raw_eta TEXT,
  predicted_eta TEXT,
  model_predicted_eta TEXT,
  actual_delivery_date TEXT,
  is_delivered BOOLEAN,
  eta_error_days DOUBLE PRECISION,
  model_confidence DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_snapshot_date ON eta_training_snapshots (snapshot_date);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_container_lower ON eta_training_snapshots (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_container ON eta_training_snapshots (container);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_container_number_lower ON eta_training_snapshots (LOWER(container_number));
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_shipping_line_lower ON eta_training_snapshots (LOWER(shipping_line));
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_normalized_carrier ON eta_training_snapshots (normalized_carrier);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_warehouse_lower ON eta_training_snapshots (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_container_status ON eta_training_snapshots (container_status);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_created_at_desc ON eta_training_snapshots (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_updated_at_desc ON eta_training_snapshots (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_eta_training_snapshots_raw_doc_gin ON eta_training_snapshots USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS upload_histories (
  id TEXT PRIMARY KEY,
  upload_id TEXT,
  file_name TEXT,
  upload_type TEXT,
  status TEXT,
  warehouse TEXT,
  target_container TEXT,
  total_rows_in_file BIGINT,
  saved_count BIGINT,
  duplicate_count BIGINT,
  missing_count BIGINT,
  receipts JSONB,
  uploaded_at TIMESTAMPTZ,
  deleted_by TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_upload_histories_upload_id ON upload_histories (upload_id);
CREATE INDEX IF NOT EXISTS idx_upload_histories_upload_type ON upload_histories (upload_type);
CREATE INDEX IF NOT EXISTS idx_upload_histories_status ON upload_histories (status);
CREATE INDEX IF NOT EXISTS idx_upload_histories_warehouse_lower ON upload_histories (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_upload_histories_warehouse ON upload_histories (warehouse);
CREATE INDEX IF NOT EXISTS idx_upload_histories_target_container_lower ON upload_histories (LOWER(target_container));
CREATE INDEX IF NOT EXISTS idx_upload_histories_uploaded_at_desc ON upload_histories (uploaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_upload_histories_created_at_desc ON upload_histories (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_upload_histories_updated_at_desc ON upload_histories (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_upload_histories_raw_doc_gin ON upload_histories USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS item_hsns (
  id TEXT PRIMARY KEY,
  item_name TEXT,
  hsn_code TEXT,
  gst_rate DOUBLE PRECISION,
  category TEXT,
  source TEXT,
  usage_count BIGINT,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_item_hsns_item_name_lower ON item_hsns (LOWER(item_name));
CREATE INDEX IF NOT EXISTS idx_item_hsns_item_name ON item_hsns (item_name);
CREATE INDEX IF NOT EXISTS idx_item_hsns_hsn_code ON item_hsns (hsn_code);
CREATE INDEX IF NOT EXISTS idx_item_hsns_category ON item_hsns (category);
CREATE INDEX IF NOT EXISTS idx_item_hsns_source ON item_hsns (source);
CREATE INDEX IF NOT EXISTS idx_item_hsns_created_at_desc ON item_hsns (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_item_hsns_updated_at_desc ON item_hsns (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_item_hsns_raw_doc_gin ON item_hsns USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS marka_addresses (
  id TEXT PRIMARY KEY,
  marka TEXT,
  buyer_name TEXT,
  purchaser_name TEXT,
  gstin TEXT,
  buyer_gstin TEXT,
  pan TEXT,
  phone TEXT,
  email TEXT,
  state TEXT,
  state_code TEXT,
  buyer_state TEXT,
  buyer_state_code TEXT,
  addresses JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_marka_addresses_marka_lower ON marka_addresses (LOWER(marka));
CREATE INDEX IF NOT EXISTS idx_marka_addresses_marka ON marka_addresses (marka);
CREATE INDEX IF NOT EXISTS idx_marka_addresses_created_at_desc ON marka_addresses (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_marka_addresses_updated_at_desc ON marka_addresses (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_marka_addresses_raw_doc_gin ON marka_addresses USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS customs_ml_shipments (
  id TEXT PRIMARY KEY,
  shipment_id TEXT,
  be_no TEXT,
  be_date TEXT,
  container_no TEXT,
  port_code TEXT,
  source_type TEXT,
  source_ref TEXT,
  folder_sig TEXT,
  total_duty DOUBLE PRECISION,
  tot_ass_val DOUBLE PRECISION,
  bl_cartons DOUBLE PRECISION,
  bl_gw DOUBLE PRECISION,
  bl_cbm DOUBLE PRECISION,
  vector_dim BIGINT,
  vector JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_shipment_id ON customs_ml_shipments (shipment_id);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_be_no ON customs_ml_shipments (be_no);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_container_no_lower ON customs_ml_shipments (LOWER(container_no));
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_container_no ON customs_ml_shipments (container_no);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_port_code ON customs_ml_shipments (port_code);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_source_type ON customs_ml_shipments (source_type);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_folder_sig ON customs_ml_shipments (folder_sig);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_synced_at_desc ON customs_ml_shipments (synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_created_at_desc ON customs_ml_shipments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_updated_at_desc ON customs_ml_shipments (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_shipments_raw_doc_gin ON customs_ml_shipments USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS inventory_exception_logs (
  id TEXT PRIMARY KEY,
  record_key TEXT,
  receipt TEXT,
  warehouse TEXT,
  sku TEXT,
  item_name TEXT,
  party TEXT,
  status TEXT,
  exception_type TEXT,
  received DOUBLE PRECISION,
  loaded DOUBLE PRECISION,
  available_to_load DOUBLE PRECISION,
  variance DOUBLE PRECISION,
  first_detected_at TIMESTAMPTZ,
  last_detected_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_record_key ON inventory_exception_logs (record_key);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_receipt_lower ON inventory_exception_logs (LOWER(receipt));
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_receipt ON inventory_exception_logs (receipt);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_warehouse_lower ON inventory_exception_logs (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_warehouse ON inventory_exception_logs (warehouse);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_sku ON inventory_exception_logs (sku);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_status ON inventory_exception_logs (status);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_exception_type ON inventory_exception_logs (exception_type);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_last_detected_at_desc ON inventory_exception_logs (last_detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_created_at_desc ON inventory_exception_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_updated_at_desc ON inventory_exception_logs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_exception_logs_raw_doc_gin ON inventory_exception_logs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS courier_shipments (
  id TEXT PRIMARY KEY,
  tracking_id TEXT,
  awb TEXT,
  lr_number TEXT,
  order_id TEXT,
  courier TEXT,
  name TEXT,
  status TEXT,
  status_category TEXT,
  location TEXT,
  amount DOUBLE PRECISION,
  retry_count BIGINT,
  last_attempt_failed BOOLEAN,
  delivery_date TEXT,
  expected_delivery TEXT,
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_tracking_id ON courier_shipments (tracking_id);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_awb ON courier_shipments (awb);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_lr_number ON courier_shipments (lr_number);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_order_id ON courier_shipments (order_id);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_courier ON courier_shipments (courier);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_status ON courier_shipments (status);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_status_category ON courier_shipments (status_category);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_created_at_desc ON courier_shipments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_updated_at_desc ON courier_shipments (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_shipments_raw_doc_gin ON courier_shipments USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS user_locations (
  id TEXT PRIMARY KEY,
  username TEXT,
  name TEXT,
  role TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  accuracy DOUBLE PRECISION,
  is_online BOOLEAN,
  platform TEXT,
  vehicle_number TEXT,
  google_maps_url TEXT,
  last_seen_at TIMESTAMPTZ,
  history JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_user_locations_username_lower ON user_locations (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_user_locations_username ON user_locations (username);
CREATE INDEX IF NOT EXISTS idx_user_locations_role ON user_locations (role);
CREATE INDEX IF NOT EXISTS idx_user_locations_last_seen_at_desc ON user_locations (last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_locations_created_at_desc ON user_locations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_locations_updated_at_desc ON user_locations (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_locations_raw_doc_gin ON user_locations USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS china_sync_mismatches (
  id TEXT PRIMARY KEY,
  receipt TEXT,
  warehouse TEXT,
  mismatch_type TEXT,
  status TEXT,
  diff_summary TEXT,
  audit_period TEXT,
  detected_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  db_data JSONB,
  portal_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_receipt_lower ON china_sync_mismatches (LOWER(receipt));
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_receipt ON china_sync_mismatches (receipt);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_warehouse_lower ON china_sync_mismatches (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_warehouse ON china_sync_mismatches (warehouse);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_mismatch_type ON china_sync_mismatches (mismatch_type);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_status ON china_sync_mismatches (status);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_detected_at_desc ON china_sync_mismatches (detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_created_at_desc ON china_sync_mismatches (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_updated_at_desc ON china_sync_mismatches (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_china_sync_mismatches_raw_doc_gin ON china_sync_mismatches USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS sync_errors (
  id TEXT PRIMARY KEY,
  source TEXT,
  container TEXT,
  container_number TEXT,
  shipping_line TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_sync_errors_source ON sync_errors (source);
CREATE INDEX IF NOT EXISTS idx_sync_errors_container_lower ON sync_errors (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_sync_errors_container ON sync_errors (container);
CREATE INDEX IF NOT EXISTS idx_sync_errors_container_number_lower ON sync_errors (LOWER(container_number));
CREATE INDEX IF NOT EXISTS idx_sync_errors_shipping_line_lower ON sync_errors (LOWER(shipping_line));
CREATE INDEX IF NOT EXISTS idx_sync_errors_created_at_desc ON sync_errors (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_errors_updated_at_desc ON sync_errors (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_errors_raw_doc_gin ON sync_errors USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS trade_news (
  id TEXT PRIMARY KEY,
  title TEXT,
  url TEXT,
  source TEXT,
  category TEXT,
  published_at TIMESTAMPTZ,
  regulatory_risk_weight DOUBLE PRECISION,
  carrier_tags JSONB,
  affected_categories JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_trade_news_url ON trade_news (url);
CREATE INDEX IF NOT EXISTS idx_trade_news_source ON trade_news (source);
CREATE INDEX IF NOT EXISTS idx_trade_news_category ON trade_news (category);
CREATE INDEX IF NOT EXISTS idx_trade_news_published_at_desc ON trade_news (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_trade_news_created_at_desc ON trade_news (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trade_news_updated_at_desc ON trade_news (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_trade_news_raw_doc_gin ON trade_news USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS loading_plan_predictions (
  id TEXT PRIMARY KEY,
  option_key TEXT,
  prediction_batch_id TEXT,
  status TEXT,
  applied_container TEXT,
  warehouse_group TEXT,
  suggested_plan_alias TEXT,
  option_strategy_label TEXT,
  created_by TEXT,
  plan_sequence BIGINT,
  items JSONB,
  frozen_at TIMESTAMPTZ,
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_option_key ON loading_plan_predictions (option_key);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_prediction_batch_id ON loading_plan_predictions (prediction_batch_id);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_status ON loading_plan_predictions (status);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_applied_container_lower ON loading_plan_predictions (LOWER(applied_container));
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_applied_container ON loading_plan_predictions (applied_container);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_warehouse_group ON loading_plan_predictions (warehouse_group);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_applied_at_desc ON loading_plan_predictions (applied_at DESC);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_created_at_desc ON loading_plan_predictions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_updated_at_desc ON loading_plan_predictions (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_loading_plan_predictions_raw_doc_gin ON loading_plan_predictions USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS customs_ml_unstructured_vectors (
  id TEXT PRIMARY KEY,
  vector_key TEXT,
  file_name TEXT,
  source_group TEXT,
  container_hint TEXT,
  summary_text TEXT,
  vector_dim BIGINT,
  vector JSONB,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_vector_key ON customs_ml_unstructured_vectors (vector_key);
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_source_group ON customs_ml_unstructured_vectors (source_group);
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_container_hint_lower ON customs_ml_unstructured_vectors (LOWER(container_hint));
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_synced_at_desc ON customs_ml_unstructured_vectors (synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_created_at_desc ON customs_ml_unstructured_vectors (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_updated_at_desc ON customs_ml_unstructured_vectors (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_unstructured_vectors_raw_doc_gin ON customs_ml_unstructured_vectors USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS sales_messages (
  id TEXT PRIMARY KEY,
  type TEXT,
  receipt_no TEXT,
  container TEXT,
  sender_username TEXT,
  sender_name TEXT,
  sender_role TEXT,
  recipient_username TEXT,
  recipient_role TEXT,
  message TEXT,
  is_read BOOLEAN,
  is_deleted BOOLEAN,
  is_edited BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_sales_messages_type ON sales_messages (type);
CREATE INDEX IF NOT EXISTS idx_sales_messages_receipt_no_lower ON sales_messages (LOWER(receipt_no));
CREATE INDEX IF NOT EXISTS idx_sales_messages_receipt_no ON sales_messages (receipt_no);
CREATE INDEX IF NOT EXISTS idx_sales_messages_container_lower ON sales_messages (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_sales_messages_container ON sales_messages (container);
CREATE INDEX IF NOT EXISTS idx_sales_messages_sender_username_lower ON sales_messages (LOWER(sender_username));
CREATE INDEX IF NOT EXISTS idx_sales_messages_sender_username ON sales_messages (sender_username);
CREATE INDEX IF NOT EXISTS idx_sales_messages_recipient_username_lower ON sales_messages (LOWER(recipient_username));
CREATE INDEX IF NOT EXISTS idx_sales_messages_recipient_username ON sales_messages (recipient_username);
CREATE INDEX IF NOT EXISTS idx_sales_messages_is_read ON sales_messages (is_read);
CREATE INDEX IF NOT EXISTS idx_sales_messages_created_at_desc ON sales_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_messages_updated_at_desc ON sales_messages (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_messages_raw_doc_gin ON sales_messages USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS shipping_lines (
  id TEXT PRIMARY KEY,
  name TEXT,
  display_name TEXT,
  prefix TEXT,
  website TEXT,
  active BOOLEAN,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_shipping_lines_name_lower ON shipping_lines (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_shipping_lines_name ON shipping_lines (name);
CREATE INDEX IF NOT EXISTS idx_shipping_lines_active ON shipping_lines (active);
CREATE INDEX IF NOT EXISTS idx_shipping_lines_created_at_desc ON shipping_lines (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipping_lines_updated_at_desc ON shipping_lines (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipping_lines_raw_doc_gin ON shipping_lines USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS kids_quiz_records (
  id TEXT PRIMARY KEY,
  subject TEXT,
  battle_level TEXT,
  total_rounds BIGINT,
  p1 JSONB,
  p2 JSONB,
  logs JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_kids_quiz_records_subject ON kids_quiz_records (subject);
CREATE INDEX IF NOT EXISTS idx_kids_quiz_records_created_at_desc ON kids_quiz_records (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kids_quiz_records_updated_at_desc ON kids_quiz_records (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_kids_quiz_records_raw_doc_gin ON kids_quiz_records USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS clearance_vector_docs (
  id TEXT PRIMARY KEY,
  container_no TEXT,
  status TEXT,
  is_delivered BOOLEAN,
  revision_count BIGINT,
  updated_by TEXT,
  finalized_by TEXT,
  finalized_at TIMESTAMPTZ,
  ai_summary TEXT,
  items JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_clearance_vector_docs_container_no_lower ON clearance_vector_docs (LOWER(container_no));
CREATE INDEX IF NOT EXISTS idx_clearance_vector_docs_container_no ON clearance_vector_docs (container_no);
CREATE INDEX IF NOT EXISTS idx_clearance_vector_docs_status ON clearance_vector_docs (status);
CREATE INDEX IF NOT EXISTS idx_clearance_vector_docs_created_at_desc ON clearance_vector_docs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_clearance_vector_docs_updated_at_desc ON clearance_vector_docs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_clearance_vector_docs_raw_doc_gin ON clearance_vector_docs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS sales_head_alert_rules (
  id TEXT PRIMARY KEY,
  rule_key TEXT,
  name TEXT,
  rule_type TEXT,
  severity TEXT,
  active BOOLEAN,
  block_auto_loading BOOLEAN,
  keywords JSONB,
  notes TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_rule_key ON sales_head_alert_rules (rule_key);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_rule_type ON sales_head_alert_rules (rule_type);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_severity ON sales_head_alert_rules (severity);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_active ON sales_head_alert_rules (active);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_created_at_desc ON sales_head_alert_rules (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_updated_at_desc ON sales_head_alert_rules (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_head_alert_rules_raw_doc_gin ON sales_head_alert_rules USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS port_registries (
  id TEXT PRIMARY KEY,
  port_key TEXT,
  display_name TEXT,
  short_name TEXT,
  customs_code TEXT,
  port_type TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  distance_from_delhi_km DOUBLE PRECISION,
  default_ship_unload_to_rail_days DOUBLE PRECISION,
  is_provisional_code BOOLEAN,
  aliases JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_port_registries_port_key_lower ON port_registries (LOWER(port_key));
CREATE INDEX IF NOT EXISTS idx_port_registries_port_key ON port_registries (port_key);
CREATE INDEX IF NOT EXISTS idx_port_registries_customs_code_lower ON port_registries (LOWER(customs_code));
CREATE INDEX IF NOT EXISTS idx_port_registries_customs_code ON port_registries (customs_code);
CREATE INDEX IF NOT EXISTS idx_port_registries_port_type ON port_registries (port_type);
CREATE INDEX IF NOT EXISTS idx_port_registries_created_at_desc ON port_registries (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_port_registries_updated_at_desc ON port_registries (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_port_registries_raw_doc_gin ON port_registries USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS courier_agent_logs (
  id TEXT PRIMARY KEY,
  source TEXT,
  checked BIGINT,
  updated BIGINT,
  failed BIGINT,
  ran_at TIMESTAMPTZ,
  changes JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_courier_agent_logs_source ON courier_agent_logs (source);
CREATE INDEX IF NOT EXISTS idx_courier_agent_logs_ran_at_desc ON courier_agent_logs (ran_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_agent_logs_created_at_desc ON courier_agent_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_agent_logs_updated_at_desc ON courier_agent_logs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_agent_logs_raw_doc_gin ON courier_agent_logs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS role_credentials (
  id TEXT PRIMARY KEY,
  role TEXT,
  role_name TEXT,
  password_hash TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_role_credentials_role ON role_credentials (role);
CREATE INDEX IF NOT EXISTS idx_role_credentials_created_at_desc ON role_credentials (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_role_credentials_updated_at_desc ON role_credentials (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_role_credentials_raw_doc_gin ON role_credentials USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS tracking_queries (
  id TEXT PRIMARY KEY,
  token TEXT,
  marka TEXT,
  receipt_no TEXT,
  status TEXT,
  sender_name TEXT,
  sender_phone TEXT,
  message TEXT,
  reply TEXT,
  replied_by TEXT,
  reply_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_token ON tracking_queries (token);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_marka_lower ON tracking_queries (LOWER(marka));
CREATE INDEX IF NOT EXISTS idx_tracking_queries_marka ON tracking_queries (marka);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_receipt_no_lower ON tracking_queries (LOWER(receipt_no));
CREATE INDEX IF NOT EXISTS idx_tracking_queries_receipt_no ON tracking_queries (receipt_no);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_status ON tracking_queries (status);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_created_at_desc ON tracking_queries (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_updated_at_desc ON tracking_queries (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracking_queries_raw_doc_gin ON tracking_queries USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS courier_upload_batches (
  id TEXT PRIMARY KEY,
  file_name TEXT,
  uploaded_by TEXT,
  total_rows BIGINT,
  inserted BIGINT,
  updated BIGINT,
  uploaded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_courier_upload_batches_uploaded_at_desc ON courier_upload_batches (uploaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_upload_batches_created_at_desc ON courier_upload_batches (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_upload_batches_updated_at_desc ON courier_upload_batches (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_upload_batches_raw_doc_gin ON courier_upload_batches USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS sellers (
  id TEXT PRIMARY KEY,
  name TEXT,
  gstin TEXT,
  pan TEXT,
  state TEXT,
  state_code TEXT,
  city TEXT,
  pincode TEXT,
  phone TEXT,
  email TEXT,
  is_default BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_sellers_name_lower ON sellers (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_sellers_name ON sellers (name);
CREATE INDEX IF NOT EXISTS idx_sellers_gstin ON sellers (gstin);
CREATE INDEX IF NOT EXISTS idx_sellers_created_at_desc ON sellers (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sellers_updated_at_desc ON sellers (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sellers_raw_doc_gin ON sellers USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT,
  token TEXT,
  active BOOLEAN,
  user_agent TEXT,
  keys JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_endpoint ON web_push_subscriptions (endpoint);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_token ON web_push_subscriptions (token);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_active ON web_push_subscriptions (active);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_created_at_desc ON web_push_subscriptions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_updated_at_desc ON web_push_subscriptions (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_web_push_subscriptions_raw_doc_gin ON web_push_subscriptions USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS finances (
  id TEXT PRIMARY KEY,
  title TEXT,
  entry_type TEXT,
  category TEXT,
  amount DOUBLE PRECISION,
  party_name TEXT,
  person_name TEXT,
  payment_status TEXT,
  payment_method TEXT,
  loan_status TEXT,
  loan_direction TEXT,
  linked_task_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_finances_entry_type ON finances (entry_type);
CREATE INDEX IF NOT EXISTS idx_finances_category ON finances (category);
CREATE INDEX IF NOT EXISTS idx_finances_payment_status ON finances (payment_status);
CREATE INDEX IF NOT EXISTS idx_finances_created_at_desc ON finances (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finances_updated_at_desc ON finances (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_finances_raw_doc_gin ON finances USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS china_sync_ml_states (
  id TEXT PRIMARY KEY,
  model_key TEXT,
  version TEXT,
  sample_count BIGINT,
  overfit_gap_pct DOUBLE PRECISION,
  validation_mae_pct DOUBLE PRECISION,
  iterations_completed BIGINT,
  trained_source TEXT,
  trained_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_china_sync_ml_states_model_key ON china_sync_ml_states (model_key);
CREATE INDEX IF NOT EXISTS idx_china_sync_ml_states_trained_at_desc ON china_sync_ml_states (trained_at DESC);
CREATE INDEX IF NOT EXISTS idx_china_sync_ml_states_created_at_desc ON china_sync_ml_states (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_china_sync_ml_states_updated_at_desc ON china_sync_ml_states (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_china_sync_ml_states_raw_doc_gin ON china_sync_ml_states USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS customs_ml_models (
  id TEXT PRIMARY KEY,
  model_key TEXT,
  models_trained BIGINT,
  trigger_source TEXT,
  metrics JSONB,
  dataset JSONB,
  trained_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_customs_ml_models_model_key ON customs_ml_models (model_key);
CREATE INDEX IF NOT EXISTS idx_customs_ml_models_trained_at_desc ON customs_ml_models (trained_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_models_created_at_desc ON customs_ml_models (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_models_updated_at_desc ON customs_ml_models (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customs_ml_models_raw_doc_gin ON customs_ml_models USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS draft_loading_plans (
  id TEXT PRIMARY KEY,
  plan_key TEXT,
  split_mode TEXT,
  target_cbm DOUBLE PRECISION,
  warehouse_filter TEXT,
  trigger_source TEXT,
  containers JSONB,
  summary JSONB,
  computed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_draft_loading_plans_plan_key ON draft_loading_plans (plan_key);
CREATE INDEX IF NOT EXISTS idx_draft_loading_plans_computed_at_desc ON draft_loading_plans (computed_at DESC);
CREATE INDEX IF NOT EXISTS idx_draft_loading_plans_created_at_desc ON draft_loading_plans (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_draft_loading_plans_updated_at_desc ON draft_loading_plans (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_draft_loading_plans_raw_doc_gin ON draft_loading_plans USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS exception_ml_model_states (
  id TEXT PRIMARY KEY,
  model_key TEXT,
  version TEXT,
  sample_count BIGINT,
  overfit_gap_pct DOUBLE PRECISION,
  validation_mae_pct DOUBLE PRECISION,
  iterations_completed BIGINT,
  trained_source TEXT,
  trained_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_exception_ml_model_states_model_key ON exception_ml_model_states (model_key);
CREATE INDEX IF NOT EXISTS idx_exception_ml_model_states_trained_at_desc ON exception_ml_model_states (trained_at DESC);
CREATE INDEX IF NOT EXISTS idx_exception_ml_model_states_created_at_desc ON exception_ml_model_states (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_exception_ml_model_states_updated_at_desc ON exception_ml_model_states (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_exception_ml_model_states_raw_doc_gin ON exception_ml_model_states USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS frozen_loading_plans (
  id TEXT PRIMARY KEY,
  freeze_id TEXT,
  plan_name TEXT,
  warehouse TEXT,
  status TEXT,
  source TEXT,
  item_count BIGINT,
  total_cartons DOUBLE PRECISION,
  total_weight_kg DOUBLE PRECISION,
  total_cbm DOUBLE PRECISION,
  frozen_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  loaded_at TIMESTAMPTZ,
  items JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_freeze_id ON frozen_loading_plans (freeze_id);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_warehouse_lower ON frozen_loading_plans (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_warehouse ON frozen_loading_plans (warehouse);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_status ON frozen_loading_plans (status);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_frozen_at_desc ON frozen_loading_plans (frozen_at DESC);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_created_at_desc ON frozen_loading_plans (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_updated_at_desc ON frozen_loading_plans (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_frozen_loading_plans_raw_doc_gin ON frozen_loading_plans USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS loading_plan_model_states (
  id TEXT PRIMARY KEY,
  model_key TEXT,
  model_version TEXT,
  source TEXT,
  training_pair_count BIGINT,
  confirmed_feedback_count BIGINT,
  last_auto_learn_source TEXT,
  last_auto_learned_at TIMESTAMPTZ,
  trained_at TIMESTAMPTZ,
  metrics JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_loading_plan_model_states_model_key ON loading_plan_model_states (model_key);
CREATE INDEX IF NOT EXISTS idx_loading_plan_model_states_trained_at_desc ON loading_plan_model_states (trained_at DESC);
CREATE INDEX IF NOT EXISTS idx_loading_plan_model_states_created_at_desc ON loading_plan_model_states (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_loading_plan_model_states_updated_at_desc ON loading_plan_model_states (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_loading_plan_model_states_raw_doc_gin ON loading_plan_model_states USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS ml_meta_orchestrator_states (
  id TEXT PRIMARY KEY,
  hub_key TEXT,
  version TEXT,
  iterations_completed BIGINT,
  meta_overfit_gap_pct DOUBLE PRECISION,
  meta_baseline_error_pct DOUBLE PRECISION,
  meta_fused_val_error_pct DOUBLE PRECISION,
  last_nightly_sync_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_ml_meta_orchestrator_states_hub_key ON ml_meta_orchestrator_states (hub_key);
CREATE INDEX IF NOT EXISTS idx_ml_meta_orchestrator_states_created_at_desc ON ml_meta_orchestrator_states (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ml_meta_orchestrator_states_updated_at_desc ON ml_meta_orchestrator_states (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ml_meta_orchestrator_states_raw_doc_gin ON ml_meta_orchestrator_states USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS multi_site_eta_tracking_ml_states (
  id TEXT PRIMARY KEY,
  model_key TEXT,
  version TEXT,
  sample_count BIGINT,
  overfit_gap_days DOUBLE PRECISION,
  validation_mae_days DOUBLE PRECISION,
  iterations_completed BIGINT,
  trained_source TEXT,
  trained_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_multi_site_eta_tracking_ml_states_model_key ON multi_site_eta_tracking_ml_states (model_key);
CREATE INDEX IF NOT EXISTS idx_multi_site_eta_tracking_ml_states_trained_at_desc ON multi_site_eta_tracking_ml_states (trained_at DESC);
CREATE INDEX IF NOT EXISTS idx_multi_site_eta_tracking_ml_states_created_at_desc ON multi_site_eta_tracking_ml_states (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_multi_site_eta_tracking_ml_states_updated_at_desc ON multi_site_eta_tracking_ml_states (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_multi_site_eta_tracking_ml_states_raw_doc_gin ON multi_site_eta_tracking_ml_states USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS prayer_logs (
  id TEXT PRIMARY KEY,
  date TEXT,
  fajr JSONB,
  dhuhr JSONB,
  asr JSONB,
  maghrib JSONB,
  isha JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_prayer_logs_date ON prayer_logs (date);
CREATE INDEX IF NOT EXISTS idx_prayer_logs_created_at_desc ON prayer_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prayer_logs_updated_at_desc ON prayer_logs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_prayer_logs_raw_doc_gin ON prayer_logs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS stock_balance_ml_models (
  id TEXT PRIMARY KEY,
  model_key TEXT,
  version TEXT,
  sample_count BIGINT,
  overfit_gap_pct DOUBLE PRECISION,
  validation_accuracy_pct DOUBLE PRECISION,
  iterations_completed BIGINT,
  trained_source TEXT,
  trained_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_stock_balance_ml_models_model_key ON stock_balance_ml_models (model_key);
CREATE INDEX IF NOT EXISTS idx_stock_balance_ml_models_trained_at_desc ON stock_balance_ml_models (trained_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_balance_ml_models_created_at_desc ON stock_balance_ml_models (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_balance_ml_models_updated_at_desc ON stock_balance_ml_models (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_balance_ml_models_raw_doc_gin ON stock_balance_ml_models USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS tracking_agent_snapshots (
  id TEXT PRIMARY KEY,
  snapshot_key TEXT,
  total_tracked BIGINT,
  successful BIGINT,
  failed BIGINT,
  duration_ms DOUBLE PRECISION,
  run_at TIMESTAMPTZ,
  results JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_tracking_agent_snapshots_snapshot_key ON tracking_agent_snapshots (snapshot_key);
CREATE INDEX IF NOT EXISTS idx_tracking_agent_snapshots_run_at_desc ON tracking_agent_snapshots (run_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracking_agent_snapshots_created_at_desc ON tracking_agent_snapshots (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracking_agent_snapshots_updated_at_desc ON tracking_agent_snapshots (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracking_agent_snapshots_raw_doc_gin ON tracking_agent_snapshots USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS user_configs (
  id TEXT PRIMARY KEY,
  username TEXT,
  sound_enabled BOOLEAN,
  notifications_enabled BOOLEAN,
  prayer_config JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_user_configs_username_lower ON user_configs (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_user_configs_username ON user_configs (username);
CREATE INDEX IF NOT EXISTS idx_user_configs_created_at_desc ON user_configs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_configs_updated_at_desc ON user_configs (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_configs_raw_doc_gin ON user_configs USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS whatsapp_qa_vectors (
  id TEXT PRIMARY KEY,
  chat_key TEXT,
  phone_number TEXT,
  sender_name TEXT,
  message_type TEXT,
  matched_receipt TEXT,
  party_profile_id TEXT,
  question_text TEXT,
  reply_text TEXT,
  reply_source TEXT,
  confidence_score DOUBLE PRECISION,
  was_replied_by_bot BOOLEAN,
  learned_from_human BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_chat_key ON whatsapp_qa_vectors (chat_key);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_phone_number ON whatsapp_qa_vectors (phone_number);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_message_type ON whatsapp_qa_vectors (message_type);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_matched_receipt_lower ON whatsapp_qa_vectors (LOWER(matched_receipt));
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_matched_receipt ON whatsapp_qa_vectors (matched_receipt);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_party_profile_id ON whatsapp_qa_vectors (party_profile_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_reply_source ON whatsapp_qa_vectors (reply_source);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_created_at_desc ON whatsapp_qa_vectors (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_updated_at_desc ON whatsapp_qa_vectors (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_qa_vectors_raw_doc_gin ON whatsapp_qa_vectors USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS clearance_templates (
  id TEXT PRIMARY KEY,
  template_key TEXT,
  name TEXT,
  is_default BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_clearance_templates_template_key ON clearance_templates (template_key);
CREATE INDEX IF NOT EXISTS idx_clearance_templates_name_lower ON clearance_templates (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_clearance_templates_name ON clearance_templates (name);
CREATE INDEX IF NOT EXISTS idx_clearance_templates_created_at_desc ON clearance_templates (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_clearance_templates_updated_at_desc ON clearance_templates (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_clearance_templates_raw_doc_gin ON clearance_templates USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS daily_tasks (
  id TEXT PRIMARY KEY,
  title TEXT,
  status TEXT,
  assigned_to TEXT,
  due_date TEXT,
  priority TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_status ON daily_tasks (status);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_assigned_to_lower ON daily_tasks (LOWER(assigned_to));
CREATE INDEX IF NOT EXISTS idx_daily_tasks_assigned_to ON daily_tasks (assigned_to);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_created_at_desc ON daily_tasks (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_updated_at_desc ON daily_tasks (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_raw_doc_gin ON daily_tasks USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS dispatch_requests (
  id TEXT PRIMARY KEY,
  receipt TEXT,
  container TEXT,
  warehouse TEXT,
  status TEXT,
  requested_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_receipt_lower ON dispatch_requests (LOWER(receipt));
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_receipt ON dispatch_requests (receipt);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_container_lower ON dispatch_requests (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_container ON dispatch_requests (container);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_warehouse_lower ON dispatch_requests (LOWER(warehouse));
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_warehouse ON dispatch_requests (warehouse);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_status ON dispatch_requests (status);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_created_at_desc ON dispatch_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_updated_at_desc ON dispatch_requests (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_raw_doc_gin ON dispatch_requests USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS eway_credentials (
  id TEXT PRIMARY KEY,
  username TEXT,
  gstin TEXT,
  active BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_eway_credentials_username_lower ON eway_credentials (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_eway_credentials_username ON eway_credentials (username);
CREATE INDEX IF NOT EXISTS idx_eway_credentials_gstin ON eway_credentials (gstin);
CREATE INDEX IF NOT EXISTS idx_eway_credentials_created_at_desc ON eway_credentials (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_eway_credentials_updated_at_desc ON eway_credentials (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_eway_credentials_raw_doc_gin ON eway_credentials USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS khata_contacts (
  id TEXT PRIMARY KEY,
  name TEXT,
  phone TEXT,
  gstin TEXT,
  balance DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_khata_contacts_name_lower ON khata_contacts (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_khata_contacts_name ON khata_contacts (name);
CREATE INDEX IF NOT EXISTS idx_khata_contacts_phone ON khata_contacts (phone);
CREATE INDEX IF NOT EXISTS idx_khata_contacts_created_at_desc ON khata_contacts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_khata_contacts_updated_at_desc ON khata_contacts (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_khata_contacts_raw_doc_gin ON khata_contacts USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS khata_transactions (
  id TEXT PRIMARY KEY,
  contact_id TEXT,
  type TEXT,
  amount DOUBLE PRECISION,
  date TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_khata_transactions_contact_id ON khata_transactions (contact_id);
CREATE INDEX IF NOT EXISTS idx_khata_transactions_type ON khata_transactions (type);
CREATE INDEX IF NOT EXISTS idx_khata_transactions_created_at_desc ON khata_transactions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_khata_transactions_updated_at_desc ON khata_transactions (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_khata_transactions_raw_doc_gin ON khata_transactions USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS whatsapp_chat_profiles (
  id TEXT PRIMARY KEY,
  chat_key TEXT,
  phone_number TEXT,
  marka TEXT,
  party_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_chat_key ON whatsapp_chat_profiles (chat_key);
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_phone_number ON whatsapp_chat_profiles (phone_number);
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_marka_lower ON whatsapp_chat_profiles (LOWER(marka));
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_marka ON whatsapp_chat_profiles (marka);
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_created_at_desc ON whatsapp_chat_profiles (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_updated_at_desc ON whatsapp_chat_profiles (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_chat_profiles_raw_doc_gin ON whatsapp_chat_profiles USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS accounting_groups (
  id TEXT PRIMARY KEY,
  group_name TEXT,
  group_name_lower TEXT,
  parent_group_id TEXT,
  parent_group_name TEXT,
  primary_group_name TEXT,
  group_nature TEXT,
  level BIGINT,
  is_primary BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_accounting_groups_name_lower ON accounting_groups (LOWER(group_name));
CREATE INDEX IF NOT EXISTS idx_accounting_groups_lower_key ON accounting_groups (group_name_lower);
CREATE INDEX IF NOT EXISTS idx_accounting_groups_parent_id ON accounting_groups (parent_group_id);
CREATE INDEX IF NOT EXISTS idx_accounting_groups_primary_lower ON accounting_groups (LOWER(primary_group_name));
CREATE INDEX IF NOT EXISTS idx_accounting_groups_nature ON accounting_groups (group_nature);
CREATE INDEX IF NOT EXISTS idx_accounting_groups_raw_doc_gin ON accounting_groups USING GIN (raw_doc);

CREATE TABLE IF NOT EXISTS accounting_stock_items (
  id TEXT PRIMARY KEY,
  item_name TEXT,
  item_name_lower TEXT,
  hsn_code TEXT,
  category TEXT,
  default_unit TEXT,
  is_active BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_accounting_stock_items_name_lower ON accounting_stock_items (LOWER(item_name));
CREATE INDEX IF NOT EXISTS idx_accounting_stock_items_lower_key ON accounting_stock_items (item_name_lower);
CREATE INDEX IF NOT EXISTS idx_accounting_stock_items_is_active ON accounting_stock_items (is_active);
CREATE INDEX IF NOT EXISTS idx_accounting_stock_items_raw_doc_gin ON accounting_stock_items USING GIN (raw_doc);
