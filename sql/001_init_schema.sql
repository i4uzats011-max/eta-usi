-- Cargo Logistics & Accounting PostgreSQL Schema (Hostinger VPS)
-- Supports full ACID transactions, relational foreign keys, and fast indexed search.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'staff',
  password_hash TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  admin_access_granted BOOLEAN NOT NULL DEFAULT FALSE,
  assigned_warehouses JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_login_at TIMESTAMPTZ,
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS warehouses (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '',
  country TEXT DEFAULT 'China',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS containers (
  id TEXT PRIMARY KEY,
  container TEXT NOT NULL,
  container_number TEXT DEFAULT '',
  shipping_line TEXT DEFAULT '',
  status TEXT DEFAULT '',
  eta TEXT DEFAULT '',
  raw_eta TEXT DEFAULT '',
  port_date TEXT DEFAULT '',
  rail_out_date TEXT DEFAULT '',
  loading_date TEXT DEFAULT '',
  destination_date TEXT DEFAULT '',
  delivery_date TEXT DEFAULT '',
  is_delivered BOOLEAN NOT NULL DEFAULT FALSE,
  shipped_from TEXT DEFAULT '',
  shipped_to TEXT DEFAULT '',
  current_location TEXT DEFAULT '',
  remarks TEXT DEFAULT '',
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_containers_container ON containers (container);
CREATE INDEX IF NOT EXISTS idx_containers_lower_container ON containers (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_containers_number ON containers (container_number);
CREATE INDEX IF NOT EXISTS idx_containers_updated_at ON containers (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_containers_raw_doc_gin ON containers USING gin (raw_doc jsonb_path_ops);

CREATE TABLE IF NOT EXISTS warehouse_receipts (
  id TEXT PRIMARY KEY,
  receipt_unique_key TEXT UNIQUE,
  receipt TEXT NOT NULL,
  warehouse TEXT NOT NULL DEFAULT '',
  warehouse_entry TEXT DEFAULT '',
  party TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  date TEXT DEFAULT '',
  quantity NUMERIC NOT NULL DEFAULT 0,
  loaded_quantity NUMERIC NOT NULL DEFAULT 0,
  remaining_quantity NUMERIC NOT NULL DEFAULT 0,
  weight TEXT DEFAULT '',
  loaded_weight TEXT DEFAULT '',
  remaining_weight TEXT DEFAULT '',
  volume TEXT DEFAULT '',
  loaded_volume TEXT DEFAULT '',
  remaining_volume TEXT DEFAULT '',
  commodity TEXT DEFAULT '',
  chinese TEXT DEFAULT '',
  english TEXT DEFAULT '',
  packaging TEXT DEFAULT '',
  main_marka TEXT DEFAULT '',
  sub_marka TEXT DEFAULT '',
  status TEXT DEFAULT 'Received in Warehouse',
  stockstatus TEXT DEFAULT 'In Stock',
  delivery_date TEXT DEFAULT '',
  is_delivered BOOLEAN NOT NULL DEFAULT FALSE,
  is_labbler_goods BOOLEAN NOT NULL DEFAULT FALSE,
  sales_person TEXT DEFAULT '',
  sales_status TEXT DEFAULT 'Normal',
  loading_hold BOOLEAN NOT NULL DEFAULT FALSE,
  china_id TEXT DEFAULT '',
  china_stock_state INTEGER,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  uploaded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE warehouse_receipts ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMPTZ;
UPDATE warehouse_receipts SET uploaded_at = NULLIF(raw_doc->>'uploadedAt', '')::timestamptz WHERE uploaded_at IS NULL AND NULLIF(raw_doc->>'uploadedAt', '') IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wh_receipt ON warehouse_receipts (receipt);
CREATE INDEX IF NOT EXISTS idx_wh_lower_receipt ON warehouse_receipts (LOWER(receipt));
CREATE INDEX IF NOT EXISTS idx_wh_warehouse_receipt ON warehouse_receipts (warehouse, receipt);
CREATE INDEX IF NOT EXISTS idx_wh_main_marka ON warehouse_receipts (main_marka);
CREATE INDEX IF NOT EXISTS idx_wh_lower_main_marka ON warehouse_receipts (LOWER(main_marka));
CREATE INDEX IF NOT EXISTS idx_wh_sub_marka ON warehouse_receipts (sub_marka);
CREATE INDEX IF NOT EXISTS idx_wh_lower_sub_marka ON warehouse_receipts (LOWER(sub_marka));
CREATE INDEX IF NOT EXISTS idx_wh_date ON warehouse_receipts (date);
CREATE INDEX IF NOT EXISTS idx_wh_quantity ON warehouse_receipts (quantity);
CREATE INDEX IF NOT EXISTS idx_wh_uploaded_at ON warehouse_receipts (uploaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_wh_status ON warehouse_receipts (status);
CREATE INDEX IF NOT EXISTS idx_wh_stockstatus ON warehouse_receipts (stockstatus);
CREATE INDEX IF NOT EXISTS idx_wh_updated_at ON warehouse_receipts (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_wh_created_at ON warehouse_receipts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wh_delivery_status ON warehouse_receipts (is_delivered, status);
CREATE INDEX IF NOT EXISTS idx_wh_raw_doc_gin ON warehouse_receipts USING gin (raw_doc jsonb_path_ops);

CREATE TABLE IF NOT EXISTS shipments (
  id TEXT PRIMARY KEY,
  receipt TEXT NOT NULL,
  receipt_id TEXT,
  container TEXT NOT NULL DEFAULT '',
  container_number TEXT DEFAULT '',
  bl_number TEXT DEFAULT '',
  shipping_line TEXT DEFAULT '',
  warehouse TEXT DEFAULT '',
  warehouse_entry TEXT DEFAULT '',
  date TEXT DEFAULT '',
  loading_date TEXT DEFAULT '',
  quantity TEXT DEFAULT '0',
  original_total_quantity TEXT DEFAULT '',
  is_split BOOLEAN NOT NULL DEFAULT FALSE,
  split_index INTEGER DEFAULT 1,
  weight TEXT DEFAULT '',
  volume TEXT DEFAULT '',
  commodity TEXT DEFAULT '',
  chinese TEXT DEFAULT '',
  english TEXT DEFAULT '',
  packaging TEXT DEFAULT '',
  main_marka TEXT DEFAULT '',
  sub_marka TEXT DEFAULT '',
  party TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  eta TEXT DEFAULT '',
  raw_eta TEXT DEFAULT '',
  port_date TEXT DEFAULT '',
  destination_date TEXT DEFAULT '',
  delivery_date TEXT DEFAULT '',
  days_to_deliver INTEGER,
  is_delivered BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT DEFAULT '',
  stockstatus TEXT DEFAULT '',
  rate TEXT DEFAULT '',
  rate_fixed BOOLEAN NOT NULL DEFAULT FALSE,
  upload_batch_id TEXT DEFAULT '',
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sh_receipt ON shipments (receipt);
CREATE INDEX IF NOT EXISTS idx_sh_lower_receipt ON shipments (LOWER(receipt));
CREATE INDEX IF NOT EXISTS idx_sh_container ON shipments (container);
CREATE INDEX IF NOT EXISTS idx_sh_lower_container ON shipments (LOWER(container));
CREATE INDEX IF NOT EXISTS idx_sh_container_number ON shipments (container_number);
CREATE INDEX IF NOT EXISTS idx_sh_lower_container_number ON shipments (LOWER(container_number));
CREATE INDEX IF NOT EXISTS idx_sh_main_marka ON shipments (main_marka);
CREATE INDEX IF NOT EXISTS idx_sh_lower_main_marka ON shipments (LOWER(main_marka));
CREATE INDEX IF NOT EXISTS idx_sh_sub_marka ON shipments (sub_marka);
CREATE INDEX IF NOT EXISTS idx_sh_lower_sub_marka ON shipments (LOWER(sub_marka));
CREATE INDEX IF NOT EXISTS idx_sh_receipt_id ON shipments (receipt_id);
CREATE INDEX IF NOT EXISTS idx_sh_warehouse ON shipments (warehouse);
CREATE INDEX IF NOT EXISTS idx_sh_shipping_line ON shipments (shipping_line);
CREATE INDEX IF NOT EXISTS idx_sh_lower_shipping_line ON shipments (LOWER(shipping_line));
CREATE INDEX IF NOT EXISTS idx_sh_status ON shipments (status);
CREATE INDEX IF NOT EXISTS idx_sh_updated_at ON shipments (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sh_created_at ON shipments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sh_delivery_status ON shipments (is_delivered, status);
CREATE INDEX IF NOT EXISTS idx_sh_raw_doc_gin ON shipments USING gin (raw_doc jsonb_path_ops);

CREATE TABLE IF NOT EXISTS receipt_trackings (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '',
  receipts JSONB NOT NULL DEFAULT '[]'::jsonb,
  telegram_subscribers JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rt_name ON receipt_trackings (name);

CREATE TABLE IF NOT EXISTS accounting_ledgers (
  id TEXT PRIMARY KEY,
  ledger_name TEXT NOT NULL,
  party_name TEXT DEFAULT '',
  mobile_no TEXT DEFAULT '',
  gstin TEXT DEFAULT '',
  opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  opening_type TEXT NOT NULL DEFAULT 'Dr',
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_acc_ledger_name ON accounting_ledgers (ledger_name);

CREATE TABLE IF NOT EXISTS accounting_receipt_mappings (
  id TEXT PRIMARY KEY,
  receipt_no TEXT DEFAULT '',
  warehouse TEXT DEFAULT '',
  marks TEXT DEFAULT '',
  ledger_id TEXT,
  ledger_name TEXT DEFAULT '',
  mobile_no TEXT DEFAULT '',
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_acc_map_receipt ON accounting_receipt_mappings (receipt_no);
CREATE INDEX IF NOT EXISTS idx_acc_map_ledger ON accounting_receipt_mappings (ledger_id);

CREATE TABLE IF NOT EXISTS accounting_vouchers (
  id TEXT PRIMARY KEY,
  voucher_type TEXT NOT NULL DEFAULT '',
  voucher_no TEXT DEFAULT '',
  voucher_date TEXT DEFAULT '',
  ledger_id TEXT,
  ledger_name TEXT DEFAULT '',
  mobile_no TEXT DEFAULT '',
  reference_no TEXT DEFAULT '',
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  dr_cr TEXT DEFAULT 'Dr',
  narration TEXT DEFAULT '',
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_acc_voucher_date ON accounting_vouchers (voucher_date DESC);
CREATE INDEX IF NOT EXISTS idx_acc_voucher_ledger ON accounting_vouchers (ledger_id);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  bill_number TEXT DEFAULT '',
  container_number TEXT DEFAULT '',
  party TEXT DEFAULT '',
  main_marka TEXT DEFAULT '',
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  eway_bill_no TEXT DEFAULT '',
  status TEXT DEFAULT '',
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bills_number ON bills (bill_number);
CREATE INDEX IF NOT EXISTS idx_bills_container ON bills (container_number);
CREATE INDEX IF NOT EXISTS idx_bills_raw_doc_gin ON bills USING gin (raw_doc jsonb_path_ops);

-- Catch-all JSONB store for remaining auxiliary / ML / log collections so 100% of MongoDB collections migrate cleanly
CREATE TABLE IF NOT EXISTS mongo_aux_docs (
  collection_name TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (collection_name, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_aux_collection ON mongo_aux_docs (collection_name);
CREATE INDEX IF NOT EXISTS idx_aux_collection_created ON mongo_aux_docs (collection_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aux_collection_updated ON mongo_aux_docs (collection_name, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_aux_raw_doc_gin ON mongo_aux_docs USING gin (raw_doc jsonb_path_ops);
