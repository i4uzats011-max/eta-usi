import os
import re
import io
import hashlib
import posixpath
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict

import numpy as np
from PIL import Image as PILImage

from .config import BASE_DIR, EXTRACTED_IMAGES_DIR


DISPIMG_RE = re.compile(r'DISPIMG\(\s*"([^"]+)"', re.IGNORECASE)
BARE_ID_RE = re.compile(r"\b(ID_[A-Za-z0-9_]{12,})\b")
CELL_REF_RE = re.compile(r"^([A-Z]+)(\d+)$")
WEB_PRODUCT_IMAGES_DIR = os.path.join(BASE_DIR, "ml_customs", "data", "product_images")


def _col_letters_to_idx(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx


def _parse_cell_ref(ref: str):
    m = CELL_REF_RE.match((ref or "").strip().upper())
    if not m:
        return None, None
    return int(m.group(2)), _col_letters_to_idx(m.group(1))


def _resolve_zip_target(base_part: str, target: str) -> str:
    """Resolve an OOXML relationship Target relative to base_part (e.g. 'xl/worksheets/sheet1.xml')."""
    if not target:
        return ""
    target = target.replace("\\", "/")
    if target.startswith("/"):
        return target.lstrip("/")
    base_dir = posixpath.dirname(base_part)
    resolved = posixpath.normpath(posixpath.join(base_dir, target))
    return resolved.lstrip("/")


def _rels_path_for(part_path: str) -> str:
    d = posixpath.dirname(part_path)
    b = posixpath.basename(part_path)
    return f"{d}/_rels/{b}.rels" if d else f"_rels/{b}.rels"


def _safe_slug(text: str, max_len: int = 48) -> str:
    cleaned = re.sub(r"[^\w\-\u4e00-\u9fff]+", "_", (text or "").strip())
    cleaned = cleaned.strip("_") or "sheet"
    return cleaned[:max_len]


def compute_image_vector(image_bytes: bytes) -> list[float]:
    """Compute a compact 68-dim visual feature vector (8x8 gray + RGB means + aspect) from image bytes."""
    try:
        with PILImage.open(io.BytesIO(image_bytes)) as im:
            w, h = im.size
            aspect = float(w) / max(float(h), 1.0)
            rgb = im.convert("RGB")
            arr_rgb = np.asarray(rgb, dtype=np.float32) / 255.0
            rgb_means = arr_rgb.mean(axis=(0, 1)).tolist()
            gray = rgb.convert("L").resize((8, 8))
            arr_gray = (np.asarray(gray, dtype=np.float32) / 255.0).flatten().tolist()
            vec = arr_gray + rgb_means + [min(aspect, 5.0) / 5.0]
            norm = float(np.linalg.norm(vec))
            if norm > 1e-8:
                vec = [round(float(x / norm), 5) for x in vec]
            return vec
    except Exception:
        return []


def _parse_rels_map(z: zipfile.ZipFile, rels_path: str, base_part: str) -> dict[str, str]:
    if rels_path not in z.namelist():
        return {}
    out = {}
    root = ET.fromstring(z.read(rels_path))
    for rel in root:
        rid = rel.attrib.get("Id")
        target = rel.attrib.get("Target")
        if rid and target:
            out[rid] = _resolve_zip_target(base_part, target)
    return out


def _get_sheet_part_map(z: zipfile.ZipFile) -> list[tuple[str, str]]:
    """Return ordered [(sheet_name, sheet_xml_zip_path), ...] from workbook.xml."""
    if "xl/workbook.xml" not in z.namelist():
        return []
    wb_rels = _parse_rels_map(z, "xl/_rels/workbook.xml.rels", "xl/workbook.xml")
    root = ET.fromstring(z.read("xl/workbook.xml"))
    sheets = []
    for elem in root.iter():
        if elem.tag.endswith("}sheet") or elem.tag == "sheet":
            name = elem.attrib.get("name", "")
            rid = None
            for k, v in elem.attrib.items():
                if k.endswith("}id") or k == "r:id":
                    rid = v
                    break
            if name and rid and rid in wb_rels:
                sheets.append((name, wb_rels[rid]))
    return sheets


def _load_dispimg_media_map(z: zipfile.ZipFile) -> dict[str, str]:
    """Map WPS/Excel DISPIMG ID (e.g. 'ID_...') -> zip media path ('xl/media/image1.png')."""
    if "xl/cellimages.xml" not in z.namelist():
        return {}
    rels = _parse_rels_map(z, "xl/_rels/cellimages.xml.rels", "xl/cellimages.xml")
    root = ET.fromstring(z.read("xl/cellimages.xml"))
    id_to_media = {}
    for cell_img in root.iter():
        if not cell_img.tag.endswith("}cellImage") and cell_img.tag != "cellImage":
            continue
        img_id = None
        embed_rid = None
        for sub in cell_img.iter():
            tag = sub.tag.split("}")[-1]
            if tag == "cNvPr" and sub.attrib.get("name"):
                img_id = sub.attrib["name"].strip()
            elif tag == "blip":
                for ak, av in sub.attrib.items():
                    if ak.endswith("}embed") or ak == "r:embed":
                        embed_rid = av
                        break
        if img_id and embed_rid and embed_rid in rels:
            id_to_media[img_id] = rels[embed_rid]
    return id_to_media


def _extract_anchor_images_for_sheet(z: zipfile.ZipFile, sheet_xml_path: str) -> list[dict]:
    """Extract floating drawing images (twoCellAnchor / oneCellAnchor) with 1-based row/col."""
    sheet_rels = _parse_rels_map(z, _rels_path_for(sheet_xml_path), sheet_xml_path)
    drawing_paths = [p for p in sheet_rels.values() if "/drawings/" in p and p.endswith(".xml")]
    results = []

    for drw_path in drawing_paths:
        if drw_path not in z.namelist():
            continue
        drw_rels = _parse_rels_map(z, _rels_path_for(drw_path), drw_path)
        root = ET.fromstring(z.read(drw_path))

        # Walk recursively to catch anchors directly under wsDr or inside mc:AlternateContent/mc:Choice
        for elem in root.iter():
            tag = elem.tag.split("}")[-1]
            if tag not in ("twoCellAnchor", "oneCellAnchor"):
                continue
            from_row = None
            from_col = None
            to_row = None
            embed_rid = None
            for child in elem:
                ctag = child.tag.split("}")[-1]
                if ctag == "from":
                    for fc in child:
                        ftag = fc.tag.split("}")[-1]
                        if ftag == "row" and fc.text is not None:
                            from_row = int(fc.text) + 1
                        elif ftag == "col" and fc.text is not None:
                            from_col = int(fc.text) + 1
                elif ctag == "to":
                    for tc in child:
                        ttag = tc.tag.split("}")[-1]
                        if ttag == "row" and tc.text is not None:
                            to_row = int(tc.text) + 1
                elif ctag == "pic":
                    for sub in child.iter():
                        if sub.tag.split("}")[-1] == "blip":
                            for ak, av in sub.attrib.items():
                                if ak.endswith("}embed") or ak == "r:embed":
                                    embed_rid = av
                                    break
            if from_row is not None and embed_rid and embed_rid in drw_rels:
                results.append({
                    "row": from_row,
                    "to_row": to_row or from_row,
                    "col": from_col or 1,
                    "media_path": drw_rels[embed_rid],
                    "source_type": "drawing_anchor",
                    "dispimg_id": None,
                })
    return results


def _load_shared_strings(z: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in z.namelist():
        return []
    sst = []
    try:
        root = ET.fromstring(z.read("xl/sharedStrings.xml"))
        for elem in root:
            if elem.tag.split("}")[-1] == "si":
                parts = [t.text for t in elem.iter() if t.tag.split("}")[-1] == "t" and t.text]
                sst.append("".join(parts))
    except Exception:
        return []
    return sst


def _extract_dispimg_cells_for_sheet(
    z: zipfile.ZipFile,
    sheet_xml_path: str,
    id_to_media: dict[str, str],
    shared_strings: list[str] | None = None,
) -> list[dict]:
    """Scan worksheet XML for DISPIMG("ID_...", 1) in both <f> formulas and cached <v>/<is> strings."""
    if not id_to_media or sheet_xml_path not in z.namelist():
        return []
    sst = shared_strings or []
    results = []
    with z.open(sheet_xml_path) as f:
        for _event, elem in ET.iterparse(f, events=("end",)):
            if elem.tag.split("}")[-1] == "c":
                ref = elem.attrib.get("r", "")
                cell_type = elem.attrib.get("t", "")
                texts = []
                for ch in elem:
                    ctag = ch.tag.split("}")[-1]
                    if ctag == "f" and ch.text:
                        texts.append(ch.text)
                    elif ctag == "v" and ch.text:
                        if cell_type == "s":
                            try:
                                s_idx = int(ch.text)
                                if 0 <= s_idx < len(sst):
                                    texts.append(sst[s_idx])
                            except ValueError:
                                pass
                        else:
                            texts.append(ch.text)
                    elif ctag == "is":
                        inline_txt = "".join(t.text for t in ch.iter() if t.tag.split("}")[-1] == "t" and t.text)
                        if inline_txt:
                            texts.append(inline_txt)

                img_id = None
                for txt in texts:
                    m = DISPIMG_RE.search(txt)
                    if m and m.group(1) in id_to_media:
                        img_id = m.group(1)
                        break
                    m2 = BARE_ID_RE.search(txt)
                    if m2 and m2.group(1) in id_to_media:
                        img_id = m2.group(1)
                        break

                if img_id:
                    media_path = id_to_media.get(img_id)
                    row, col = _parse_cell_ref(ref)
                    if media_path and row is not None:
                        results.append({
                            "row": row,
                            "to_row": row,
                            "col": col or 1,
                            "media_path": media_path,
                            "source_type": "dispimg",
                            "dispimg_id": img_id,
                        })
                elem.clear()
    return results


def extract_workbook_images(xlsx_path: str, output_dir: str | None = None, plan_slug: str | None = None) -> dict:
    """
    Extract all images (both WPS/Excel DISPIMG and floating Drawing Anchors) from an Excel workbook,
    save them cleanly on disk, compute visual vectors, and index them by (sheet_name, row).

    Returns:
      {
        "plan_slug": str,
        "output_dir": str,
        "total_saved": int,
        "images": [ ... ],
        "by_sheet": {sheet_name: [ ... ]},
        "by_sheet_row": {(sheet_name, row): [ ... ]},
      }
    """
    base_name = os.path.splitext(os.path.basename(xlsx_path))[0]
    slug = _safe_slug(plan_slug or base_name, max_len=64)
    target_root = os.path.join(output_dir or EXTRACTED_IMAGES_DIR, slug)
    os.makedirs(target_root, exist_ok=True)

    all_records = []
    by_sheet = defaultdict(list)
    by_sheet_row = defaultdict(list)
    saved_cache = {}  # (sheet_name, sha256) or (media_path, save_key) -> saved info

    with zipfile.ZipFile(xlsx_path, "r") as z:
        zip_names = set(z.namelist())
        id_to_media = _load_dispimg_media_map(z)
        shared_strings = _load_shared_strings(z) if id_to_media else []
        sheet_parts = _get_sheet_part_map(z)

        web_plan_dir = os.path.join(WEB_PRODUCT_IMAGES_DIR, slug)
        os.makedirs(web_plan_dir, exist_ok=True)

        for sheet_name, sheet_xml_path in sheet_parts:
            sheet_slug = _safe_slug(sheet_name, max_len=40)
            sheet_dir = os.path.join(target_root, sheet_slug)
            os.makedirs(sheet_dir, exist_ok=True)

            raw_items = []
            raw_items.extend(_extract_dispimg_cells_for_sheet(z, sheet_xml_path, id_to_media, shared_strings))
            raw_items.extend(_extract_anchor_images_for_sheet(z, sheet_xml_path))

            seen_cell_media = set()
            for item in raw_items:
                media_path = item["media_path"]
                if media_path not in zip_names:
                    continue
                dedup_key = (item["row"], item["col"], media_path)
                if dedup_key in seen_cell_media:
                    continue
                seen_cell_media.add(dedup_key)

                raw_bytes = z.read(media_path)
                sha = hashlib.sha256(raw_bytes).hexdigest()
                ext = os.path.splitext(media_path)[1].lower() or ".png"
                fname = f"r{item['row']}_c{item['col']}_{sha[:8]}{ext}"
                save_path = os.path.join(sheet_dir, fname)

                if not os.path.exists(save_path):
                    with open(save_path, "wb") as out_f:
                        out_f.write(raw_bytes)

                # Ensure an openpyxl-compatible PNG/JPEG path for re-embedding + compressed web JPEG thumbnail
                embed_path = save_path
                web_rel_path = ""
                width, height = None, None
                embeddable = ext in (".png", ".jpg", ".jpeg")
                if ext not in (".wmf", ".emf"):
                    try:
                        with PILImage.open(io.BytesIO(raw_bytes)) as pim:
                            width, height = pim.size
                            if not embeddable:
                                png_path = os.path.splitext(save_path)[0] + ".png"
                                if not os.path.exists(png_path):
                                    pim.convert("RGBA").save(png_path, format="PNG")
                                embed_path = png_path
                                embeddable = True
                            # Save compact <=280px JPEG thumbnail for fast Next.js UI & Cloudinary/payload loading
                            web_fname = f"{sheet_slug}_r{item['row']}_c{item['col']}_{sha[:8]}.jpg"
                            web_full = os.path.join(web_plan_dir, web_fname)
                            if not os.path.exists(web_full):
                                thumb = pim.convert("RGB")
                                thumb.thumbnail((280, 280))
                                thumb.save(web_full, format="JPEG", quality=80, optimize=True)
                            web_rel_path = os.path.relpath(web_full, BASE_DIR).replace("\\", "/")
                    except Exception:
                        embeddable = False

                if sha not in saved_cache:
                    saved_cache[sha] = compute_image_vector(raw_bytes) if embeddable else []

                rec = {
                    "sheet_name": sheet_name,
                    "row": item["row"],
                    "to_row": item["to_row"],
                    "col": item["col"],
                    "source_type": item["source_type"],
                    "dispimg_id": item["dispimg_id"],
                    "media_path": media_path,
                    "saved_path": save_path,
                    "embed_path": embed_path if embeddable else None,
                    "web_rel_path": web_rel_path,
                    "embeddable": embeddable,
                    "ext": ext,
                    "width": width,
                    "height": height,
                    "sha256": sha,
                    "file_size": len(raw_bytes),
                    "image_vector": saved_cache[sha],
                }
                all_records.append(rec)
                by_sheet[sheet_name].append(rec)
                by_sheet_row[(sheet_name, item["row"])].append(rec)

    return {
        "plan_slug": slug,
        "output_dir": target_root,
        "total_saved": len(all_records),
        "images": all_records,
        "by_sheet": dict(by_sheet),
        "by_sheet_row": dict(by_sheet_row),
    }


def lookup_row_image(
    image_index: dict,
    sheet_name: str,
    row_idx: int,
    merged_row_span: tuple[int, int] | None = None,
    preferred_col: int | None = None,
) -> dict | None:
    """
    Find the best matching extracted product image for (sheet_name, row_idx):
      1. Exact row match (preferring preferred_col / Picture column, then DISPIMG, then lowest col)
      2. Anchor span / merged cell span (if an image covers row_idx)
      3. +/- 1 row tolerance for floating drawings placed slightly above/below row border
    """
    def _rank_candidates(cands: list[dict]) -> list[dict]:
        return sorted(
            cands,
            key=lambda img: (
                abs(img["col"] - preferred_col) if preferred_col is not None else 0,
                0 if img["source_type"] == "dispimg" else 1,
                img["col"],
            ),
        )

    by_sr = image_index.get("by_sheet_row", {})
    exact = by_sr.get((sheet_name, row_idx))
    if exact:
        ranked = _rank_candidates(exact)
        if preferred_col is not None and abs(ranked[0]["col"] - preferred_col) <= 2:
            return ranked[0]
        if preferred_col is None:
            return ranked[0]

    sheet_imgs = image_index.get("by_sheet", {}).get(sheet_name, [])
    if not sheet_imgs:
        return None

    # Check if an anchor spans this row or merged range
    r_lo, r_hi = merged_row_span if merged_row_span else (row_idx, row_idx)
    span_cands = [
        img for img in sheet_imgs
        if img["row"] <= r_hi and img["to_row"] >= r_lo
        and img["source_type"] == "drawing_anchor"
        and (img["to_row"] - img["row"]) <= 4
    ]
    if span_cands:
        ranked = _rank_candidates(span_cands)
        if preferred_col is None or abs(ranked[0]["col"] - preferred_col) <= 2:
            return ranked[0]

    # Exact row even if column differed
    if exact:
        return _rank_candidates(exact)[0]

    # +/-1 row fallback only if no closer claim exists
    near_cands = []
    for delta in (-1, 1):
        for img in by_sr.get((sheet_name, row_idx + delta), []):
            if img["source_type"] == "drawing_anchor":
                near_cands.append(img)
    if near_cands:
        ranked = _rank_candidates(near_cands)
        if preferred_col is None or abs(ranked[0]["col"] - preferred_col) <= 2:
            return ranked[0]
    return None
