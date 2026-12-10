import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTIFACTS_DIR = os.path.join(BASE_DIR, "artifacts")
_WRITABLE_ROOT = ARTIFACTS_DIR
try:
    os.makedirs(ARTIFACTS_DIR, exist_ok=True)
    _probe = os.path.join(ARTIFACTS_DIR, ".write_probe")
    with open(_probe, "w") as _f:
        _f.write("1")
    os.remove(_probe)
except Exception:
    _WRITABLE_ROOT = os.path.join("/tmp", "anti_artifacts")
    os.makedirs(_WRITABLE_ROOT, exist_ok=True)

EXTRACTED_IMAGES_DIR = os.path.join(_WRITABLE_ROOT, "extracted_images")
VECTOR_STORE_DIR = os.path.join(_WRITABLE_ROOT, "vector_store")
STANDARDIZED_OUTPUT_DIR = os.path.join(_WRITABLE_ROOT, "standardized_packing_lists")
os.makedirs(EXTRACTED_IMAGES_DIR, exist_ok=True)
os.makedirs(VECTOR_STORE_DIR, exist_ok=True)
os.makedirs(STANDARDIZED_OUTPUT_DIR, exist_ok=True)

# Default dataset paths (verified local directories)
STOF_ROOT = r"C:\Users\USER\Desktop\desktops temp -last\stof\stof"
RAMA_ROOT = r"C:\Users\USER\Desktop\rama"
EXTRA_PLANS_ROOT = r"C:\Users\USER\Desktop\desktops temp -last\loding plans"
STOCK_FILE = r"C:\Users\USER\Desktop\desktops temp -last\China_Warehouse_Stock_All_Warehouses_2026-11-21.xlsx"
TRAINED_SUMMARY_FILE = r"C:\Users\USER\Desktop\desktops temp -last\ML_Trained_Dataset_Summary_2026-12-01.xlsx"

# Warehouse Grouping Rules
WAREHOUSE_GROUPS = {
    "AS-14": "YIWU_GROUP",
    "YW-55": "YIWU_GROUP",
    "YW": "YIWU_GROUP",
    "UK-55": "YIWU_GROUP",
    "YIWU": "YIWU_GROUP",
    "RS-21": "GUANGZHOU_GROUP",
    "GZ": "GUANGZHOU_GROUP",
    "GUANGZHOU": "GUANGZHOU_GROUP",
}

# 40ft Container Target & Physical Limits
CONTAINER_40FT = {
    "target_cbm": 67.7,
    "min_cbm": 58.0,
    "max_cbm": 69.5,
    "tare_weight_kg": 3750.0,
    "max_payload_kg": 28750.0,
    "recommended_payload_kg": 26700.0,
    "max_gross_kg": 32500.0,
}

# Strict Auto-Apply Gate:
# Machine only auto-modifies & marks 'Done' if confidence >= 95% AND error <= 4%
AUTO_APPLY_MIN_CONFIDENCE = 0.95
AUTO_APPLY_MAX_ERROR = 0.04
MIN_SAMPLES_FOR_AUTO_DONE = 3

# Risk types requiring partial splitting rather than 100% single-container load
RISKY_CARGO_TYPES = {"battery", "copy", "glue", "liquid", "chemical", "powder", "magnet"}
