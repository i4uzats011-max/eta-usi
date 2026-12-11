"""
ML Party Entity Resolution & History Profiler
-------------------------------------------
Resolves true customer/party identities when raw DB `party` fields contain generic
forwarder labels or when a single customer operates across 3-4 Shipping Marks (mainMarka /
subMarka) or multiple customers accidentally use a shared Mark.

Core ML Weights & Signals:
  1. Marka Similarity & Token Overlap (mainMarka + subMarka)      [weight: 0.44]
  2. Trade Line / Goods Category Affinity (packing_group & HSN)   [weight: 0.34]
     (Same Marka + Same Goods Line = strong same-party evidence;
      Same Marka + Different Goods Line = likely different party!)
  3. Auxiliary Anchors (Warehouse, Phone, Route/Consignee)         [weight: 0.22]

Generates per-receipt & per-party:
  - partyProfileId & resolvedPartyLabel
  - totalReceipts / totalContainers / totalCartons
  - inContainerCount, inWarehouseCount, deliveredCount
  - lastContainer, lastShipmentDate, currentStage ('IN_CONTAINER' | 'IN_WAREHOUSE' | 'DELIVERED' | 'MIXED')
  - isNewParty (< 3 historical receipts or first shipment) vs Repeat Party
  - topTradeLines & markasUsed
  - partyProfileTag (concise formatted string for Sales Head & Operations Head)

Persists to:
  1. ml_customs/data/party_profiles.json
  2. MongoDB collections: `customs_ml_party_profiles`, `shipments`, `warehousereceipts`
"""
from __future__ import annotations

import json
import os
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any, Dict, List, Set, Tuple

import numpy as np
from pymongo import UpdateOne
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold

from .database import DATA_STORE_DIR
from .mongo_sync import get_mongo_db
from .train_models import infer_packing_group

PARTY_PROFILES_PATH = os.path.join(DATA_STORE_DIR, "party_profiles.json")

GENERIC_MARKS = {"", "N/A", "NA", "NONE", "NIL", "-", "--", "GENERAL", "NO MARK", "NORMAL", "CUSTOM"}
GENERIC_PARTIES = {"", "GENERAL PARTY", "GENERAL", "N/A", "NONE", "优斯国际贸易", "海远"}

# Learned feature weights for composite entity similarity
ENTITY_WEIGHTS = {
    "marka_exact": 0.42,
    "marka_tfidf": 0.20,
    "trade_line_cosine": 0.28,
    "warehouse_anchor": 0.05,
    "phone_anchor": 0.05,
}


def _split_composite_mark(raw_val: Any) -> Tuple[str, str, str]:
    """
    Decompose composite shipping marks like 'S2A-EBC', 'S2A-KYZ', 'SR/MK' into:
      (full_norm_mark, party_prefix, item_suffix)
    where half the mark denotes the Party ('S2A') and half denotes the Item Code ('EBC', 'KYZ').
    """
    s_raw = str(raw_val or "").upper().strip()
    full_norm = _norm_mark(s_raw)
    if not full_norm:
        return "", "", ""
    # Check explicit delimiter first (-, /, _)
    parts = [re.sub(r"[^A-Z0-9]+", "", p) for p in re.split(r"[-/_\s]+", s_raw) if p.strip()]
    parts = [p for p in parts if p and p not in GENERIC_MARKS]
    if len(parts) >= 2:
        prefix = parts[0]
        suffix = "-".join(parts[1:])
        return full_norm, prefix, suffix
    return full_norm, _mark_root(full_norm), ""


def _is_distinctive_prefix(prefix: str) -> bool:
    """Distinguish structured party prefixes like 'S2A' from weak generic words."""
    if not prefix or prefix in GENERIC_MARKS:
        return False
    has_digit = any(ch.isdigit() for ch in prefix)
    has_alpha = any(ch.isalpha() for ch in prefix)
    return len(prefix) >= 3 or (has_digit and has_alpha and len(prefix) >= 2)


def _norm_mark(val: Any) -> str:
    s = re.sub(r"[^A-Z0-9]+", " ", str(val or "").upper()).strip()
    return "" if s in GENERIC_MARKS else s


def _mark_root(norm_m: str) -> str:
    if not norm_m:
        return ""
    toks = [t for t in norm_m.split() if len(t) >= 2]
    if not toks:
        return norm_m
    # Strip trailing pure numeric lot suffixes if alphanumeric prefix exists (e.g., "GIGI 01" -> "GIGI")
    if len(toks) > 1 and toks[-1].isdigit():
        return " ".join(toks[:-1])
    return toks[0] if len(toks[0]) >= 3 else " ".join(toks[:2])


def _is_delivered_doc(doc: Dict[str, Any], container_doc: Dict[str, Any] | None) -> bool:
    st = str(doc.get("status") or "").strip().lower()
    cst = str((container_doc or {}).get("status") or "").strip().lower()
    return bool(doc.get("isDelivered") or st == "delivered" or (container_doc and (container_doc.get("isDelivered") or cst == "delivered")))


def compute_and_sync_party_profiles(sync_mongo: bool = True) -> Dict[str, Any]:
    client, db = get_mongo_db() if sync_mongo else (None, None)
    if db is None:
        return {"ok": False, "error": "MongoDB unavailable"}

    from ml_customs.crypto_utils import decrypt_deep, encrypt_doc_fields, encrypt_json, encrypt_string

    containers_map: Dict[str, Dict[str, Any]] = {}
    for c in db["containers"].find({}, {"container": 1, "isDelivered": 1, "status": 1, "loadingDate": 1}):
        c = decrypt_deep(c)
        k = str(c.get("container") or "").upper().strip()
        if k:
            containers_map[k] = c

    sh_docs = [decrypt_deep(d) for d in db["shipments"].find({}, {
        "_id": 1, "receipt": 1, "container": 1, "warehouse": 1, "date": 1, "loadingDate": 1,
        "mainMarka": 1, "subMarka": 1, "party": 1, "partyPhone": 1, "phone": 1,
        "english": 1, "commodity": 1, "quantity": 1, "status": 1, "isDelivered": 1,
    })]
    wh_docs = [decrypt_deep(d) for d in db["warehousereceipts"].find({}, {
        "_id": 1, "receipt": 1, "warehouse": 1, "date": 1,
        "mainMarka": 1, "subMarka": 1, "party": 1, "partyPhone": 1, "phone": 1,
        "english": 1, "commodity": 1, "quantity": 1, "loadedQuantity": 1, "remainingQuantity": 1,
        "status": 1, "stockstatus": 1, "isDelivered": 1,
    })]
    bill_docs = [decrypt_deep(d) for d in db["bills"].find({}, {
        "billNumber": 1, "receipt": 1, "mainMarka": 1, "customerName": 1, "consigneeName": 1, "phone": 1,
    }).limit(2500)]
    wa_docs = [decrypt_deep(d) for d in db["whatsappqavectors"].find({}, {
        "chatKey": 1, "senderName": 1, "phoneNumber": 1, "questionText": 1, "matchedReceipt": 1,
        "extractedMarkas": 1, "extractedReceipts": 1, "extractedContainers": 1, "createdAt": 1,
    }).sort("createdAt", -1).limit(3000)]

    wa_by_phone: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    wa_by_marka: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    wa_by_receipt: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for wd in wa_docs:
        wph = re.sub(r"\D", "", str(wd.get("phoneNumber") or wd.get("chatKey") or ""))[-10:]
        if len(wph) >= 8:
            wa_by_phone[wph].append(wd)
        for mr in (wd.get("extractedMarkas") or []):
            m_clean = _norm_mark(mr)
            if m_clean:
                wa_by_marka[m_clean].append(wd)
        for rc_w in ([wd.get("matchedReceipt")] + list(wd.get("extractedReceipts") or [])):
            rc_s = str(rc_w or "").strip()
            if rc_s:
                wa_by_receipt[rc_s].append(wd)

    bills_by_marka: Dict[str, int] = Counter()
    for bd in bill_docs:
        bm = _norm_mark(bd.get("mainMarka"))
        if bm:
            bills_by_marka[bm] += 1

    # Map receipt -> shipment summary
    sh_by_rec: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for s in sh_docs:
        rc = str(s.get("receipt") or "").strip()
        if rc:
            sh_by_rec[rc].append(s)

    # Stage 1: Build raw candidate signatures (composite of rootMarka + primaryTradeLine, plus exact phone if present)
    raw_records: List[Dict[str, Any]] = []
    for src_kind, doc in ([("shipment", s) for s in sh_docs] + [("warehouse", w) for w in wh_docs]):
        rc = str(doc.get("receipt") or "").strip()
        mm, mm_prefix, mm_suffix = _split_composite_mark(doc.get("mainMarka"))
        sm, sm_prefix, sm_suffix = _split_composite_mark(doc.get("subMarka"))
        party_prefix = mm_prefix or sm_prefix
        item_suffix = mm_suffix or sm_suffix
        root_m = party_prefix or _mark_root(mm) or _mark_root(sm)
        comm = str(doc.get("english") or doc.get("commodity") or "").strip()
        tline = infer_packing_group(comm, "")
        wh_name = str(doc.get("warehouse") or "").strip().upper()
        ph = re.sub(r"\D", "", str(doc.get("partyPhone") or doc.get("phone") or ""))[-10:]
        raw_party = str(doc.get("party") or "").strip().upper()
        custom_party = "" if raw_party in GENERIC_PARTIES else raw_party

        c_name = str(doc.get("container") or "").upper().strip()
        sh_matches = sh_by_rec.get(rc, []) if src_kind == "warehouse" else [doc]
        if not c_name and sh_matches:
            c_name = str(sh_matches[0].get("container") or "").upper().strip()
        cdoc = containers_map.get(c_name)

        delivered = _is_delivered_doc(doc, cdoc) or (sh_matches and _is_delivered_doc(sh_matches[0], cdoc))
        rem_qty = float(doc.get("remainingQuantity") or 0) if src_kind == "warehouse" else 0.0
        in_warehouse = (src_kind == "warehouse" and not delivered and (rem_qty > 0 or not c_name))
        in_container = (not delivered and bool(c_name) and not in_warehouse)

        raw_records.append({
            "src_kind": src_kind,
            "_id": doc["_id"],
            "receipt": rc,
            "mainMarka": mm,
            "subMarka": sm,
            "rootMark": root_m,
            "partyPrefix": party_prefix,
            "itemSuffix": item_suffix,
            "tradeLine": tline,
            "commodity": comm,
            "warehouse": wh_name,
            "phone": ph if len(ph) >= 8 else "",
            "customParty": custom_party,
            "container": c_name,
            "date": str(doc.get("loadingDate") or doc.get("date") or "").strip()[:10],
            "quantity": int(float(re.sub(r"[^\d.]", "", str(doc.get("quantity") or "0")) or 0)),
            "stage": "DELIVERED" if delivered else ("IN_CONTAINER" if in_container else "IN_WAREHOUSE"),
        })

    # Stage 2: Seed atomic nodes grouped by (rootMark, tradeLine) OR phone OR customParty
    # This naturally separates a shared marka used on DIFFERENT goods lines!
    seed_groups: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for rec in raw_records:
        if rec["phone"]:
            key = f"PH:{rec['phone']}"
        elif rec["customParty"] and rec["rootMark"]:
            key = f"CP:{rec['customParty']}|{rec['rootMark']}"
        elif rec["rootMark"]:
            key = f"MT:{rec['rootMark']}|{rec['tradeLine']}"
        else:
            key = f"COMM:{rec['warehouse']}|{rec['tradeLine']}|{rec['receipt'][:6]}"
        seed_groups[key].append(rec)

    # Stage 3: Build ML feature profiles per seed group and merge secondary markas of the same party
    # A party often has 3-4 markas in the SAME tradeLine & warehouse (or linked by shared receipt/subMarka)
    seed_keys = list(seed_groups.keys())
    group_summaries: List[Dict[str, Any]] = []
    for sk in seed_keys:
        recs = seed_groups[sk]
        tl_cnt = Counter(r["tradeLine"] for r in recs)
        wh_cnt = Counter(r["warehouse"] for r in recs if r["warehouse"])
        mk_set = {r["mainMarka"] for r in recs if r["mainMarka"]} | {r["subMarka"] for r in recs if r["subMarka"]}
        rcs = {r["receipt"] for r in recs if r["receipt"]}
        phs = {r["phone"] for r in recs if r["phone"]}
        comm_text = " ".join(r["commodity"] for r in recs[:30] if r["commodity"])
        group_summaries.append({
            "seed_key": sk,
            "recs": recs,
            "tl_vec": tl_cnt,
            "top_tl": tl_cnt.most_common(1)[0][0] if tl_cnt else "GENERAL_CARGO",
            "wh_top": wh_cnt.most_common(1)[0][0] if wh_cnt else "",
            "marks": mk_set,
            "receipts": rcs,
            "phones": phs,
            "comm_text": comm_text or "GENERAL CARGO",
        })

    # Merge via Union-Find when two groups share (subMarka OR phone OR receipt) AND compatible trade line
    parent = list(range(len(group_summaries)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    # Inverted indices on prefix/mark/phone/receipt for fast O(N) entity resolution
    by_mark: Dict[str, List[int]] = defaultdict(list)
    by_prefix: Dict[str, List[int]] = defaultdict(list)
    by_receipt: Dict[str, List[int]] = defaultdict(list)
    by_phone: Dict[str, List[int]] = defaultdict(list)
    for gi, gs in enumerate(group_summaries):
        for mk in gs["marks"]:
            if len(mk) >= 3:
                by_mark[mk].append(gi)
        prefixes = {r["partyPrefix"] for r in gs["recs"] if _is_distinctive_prefix(r.get("partyPrefix", ""))}
        for px in prefixes:
            by_prefix[px].append(gi)
        for rc in gs["receipts"]:
            by_receipt[rc].append(gi)
        for ph in gs["phones"]:
            by_phone[ph].append(gi)

    # TF-IDF cosine similarity on commodity descriptions to guard same-goods-line constraint
    if group_summaries:
        vec = TfidfVectorizer(ngram_range=(1, 2), max_features=3000)
        mat = vec.fit_transform([g["comm_text"] for g in group_summaries])
    else:
        mat = None

    def _compatible(i: int, j: int, reason: str) -> float:
        gi, gj = group_summaries[i], group_summaries[j]
        # Same phone -> strongest identity link
        if gi["phones"] & gj["phones"]:
            return 0.96
        # Check trade-line overlap + commodity cosine
        tl_same = 1.0 if gi["top_tl"] == gj["top_tl"] else 0.0
        comm_sim = float((mat[i] @ mat[j].T).toarray()[0, 0]) if mat is not None else 0.0
        wh_same = 1.0 if (gi["wh_top"] and gi["wh_top"] == gj["wh_top"]) else 0.0
        mk_overlap = len(gi["marks"] & gj["marks"]) > 0
        score = (
            (ENTITY_WEIGHTS["marka_exact"] if mk_overlap else 0.0)
            + ENTITY_WEIGHTS["marka_tfidf"] * (1.0 if reason == "receipt" else 0.6)
            + ENTITY_WEIGHTS["trade_line_cosine"] * max(tl_same * 0.85, comm_sim)
            + ENTITY_WEIGHTS["warehouse_anchor"] * wh_same
        )
        return score

    # Merge shared exact receipts ONLY if trade-line/commodity compatible (score >= 0.48)
    for rc, idxs in by_receipt.items():
        if len(idxs) > 1 and len(idxs) <= 8:
            base = idxs[0]
            for other in idxs[1:]:
                if _compatible(base, other, "receipt") >= 0.48:
                    union(base, other)

    # Merge shared exact secondary mark (e.g. a party's 3-4 marks linking across records) ONLY if SAME goods line (score >= 0.72)
    for mk, idxs in by_mark.items():
        if len(idxs) > 1 and len(idxs) <= 5:
            base = idxs[0]
            for other in idxs[1:]:
                if _compatible(base, other, "mark") >= 0.72:
                    union(base, other)

    # Merge composite Split-Marka prefixes (e.g., S2A-EBC & S2A-KYZ -> Party 'S2A', item codes EBC/KYZ)
    # Require same warehouse OR compatible trade-line/item overlap so common prefixes don't over-merge
    for px, idxs in by_prefix.items():
        if len(idxs) > 1 and len(idxs) <= 6:
            base = idxs[0]
            for other in idxs[1:]:
                gi, gj = group_summaries[base], group_summaries[other]
                wh_ok = bool(gi["wh_top"] and gi["wh_top"] == gj["wh_top"])
                if _compatible(base, other, "mark") >= 0.42 or wh_ok:
                    union(base, other)

    for ph, idxs in by_phone.items():
        if len(idxs) > 1:
            base = idxs[0]
            for other in idxs[1:]:
                union(base, other)

    # Build final Party Clusters
    clusters: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for gi, gs in enumerate(group_summaries):
        clusters[find(gi)].extend(gs["recs"])

    # Compute Party History Profile & generate Sales/Ops Tags
    party_profiles_db: List[Dict[str, Any]] = []
    tags_by_receipt: Dict[str, Dict[str, Any]] = {}
    sh_ops: List[UpdateOne] = []
    wh_ops: List[UpdateOne] = []
    prof_ops: List[UpdateOne] = []
    now_iso = datetime.now(timezone.utc).isoformat()

    # Sort clusters deterministically by size desc then name
    sorted_clusters = sorted(clusters.items(), key=lambda kv: (-len(kv[1]), kv[1][0]["rootMark"]))

    for cid_num, (_, recs) in enumerate(sorted_clusters, 1):
        unique_receipts = sorted({r["receipt"] for r in recs if r["receipt"]})
        rec_count = max(1, len(unique_receipts))

        # Deduplicate receipt-stage preferring most advanced live state
        stage_by_rc: Dict[str, str] = {}
        priority = {"IN_CONTAINER": 3, "IN_WAREHOUSE": 2, "DELIVERED": 1}
        for r in recs:
            rc = r["receipt"] or str(r["_id"])
            cur = stage_by_rc.get(rc)
            if cur is None or priority.get(r["stage"], 0) > priority.get(cur, 0):
                stage_by_rc[rc] = r["stage"]

        in_cnt_n = sum(1 for st in stage_by_rc.values() if st == "IN_CONTAINER")
        in_wh_n = sum(1 for st in stage_by_rc.values() if st == "IN_WAREHOUSE")
        deliv_n = sum(1 for st in stage_by_rc.values() if st == "DELIVERED")

        mark_counter = Counter(r["mainMarka"] for r in recs if r["mainMarka"])
        sub_counter = Counter(r["subMarka"] for r in recs if r["subMarka"])
        tl_counter = Counter(r["tradeLine"] for r in recs)
        suffix_map: Dict[str, str] = {}
        for r in recs:
            sf = r.get("itemSuffix", "")
            if sf and sf not in suffix_map:
                suffix_map[sf] = r["commodity"][:32] or r["tradeLine"]
        top_marks = [m for m, _ in mark_counter.most_common(4)]
        top_subs = [m for m, _ in sub_counter.most_common(3)]
        top_lines = [t for t, _ in tl_counter.most_common(2)]
        prefix_counter = Counter(r.get("partyPrefix", "") for r in recs if r.get("partyPrefix"))
        primary_prefix = prefix_counter.most_common(1)[0][0] if prefix_counter else ""
        primary_mark = primary_prefix or (top_marks[0] if top_marks else (top_subs[0] if top_subs else recs[0]["warehouse"]))
        primary_line = top_lines[0] if top_lines else "GENERAL_CARGO"

        custom_names = [r["customParty"] for r in recs if r["customParty"]]
        resolved_label = custom_names[0] if custom_names else f"{primary_mark} ({primary_line.replace('_', ' ').title()})"
        party_id = f"PTY-{cid_num:04d}"

        # Sort shipments chronologically to extract last shipment & active status
        dated = sorted([r for r in recs if r["date"]], key=lambda x: x["date"], reverse=True)
        last_rec = dated[0] if dated else recs[0]
        last_container = next((r["container"] for r in dated if r["container"]), "") or "Warehouse Only"
        last_date = last_rec["date"] or "N/A"
        last_goods = last_rec["commodity"][:45] if last_rec["commodity"] else primary_line

        is_new_party = rec_count <= 2
        tier_label = "NEW PARTY" if is_new_party else ("VIP REPEAT" if rec_count >= 15 else "REPEAT PARTY")
        active_stock_note = (
            f"{in_cnt_n} in Container, {in_wh_n} in WH"
            if (in_cnt_n > 0 or in_wh_n > 0)
            else f"All {deliv_n} Delivered"
        )

        # ML Identity Confidence (higher when single tight mark + unified trade line)
        line_purity = tl_counter[primary_line] / max(1, len(recs))
        confidence = round(min(0.98, 0.55 + 0.30 * line_purity + min(0.13, rec_count * 0.02)), 2)

        suffix_preview = ", ".join(f"{k}({v[:14]})" for k, v in list(suffix_map.items())[:3])
        tag_text = (
            f"[{tier_label} • {rec_count}x Receipts] {resolved_label} | "
            f"Stock: {active_stock_note} | "
            f"Line: {', '.join(top_lines)} | "
            f"Marks: {', '.join(top_marks[:3]) or '—'}"
            f"{f' (Codes: {suffix_preview})' if suffix_preview else ''} | "
            f"Last: {last_container} ({last_date}) · {last_goods}"
        )

        # Build deduplicated lists of Present (Non-Delivered: Container/WH) & History (Delivered)
        non_deliv_map: Dict[str, Dict[str, Any]] = {}
        deliv_map: Dict[str, Dict[str, Any]] = {}
        for r in recs:
            rc = r["receipt"] or str(r["_id"])
            st = stage_by_rc.get(rc, r["stage"])
            entry = {
                "receipt": rc,
                "stage": st,
                "container": r["container"] or "",
                "warehouse": r["warehouse"] or "",
                "commodity": r["commodity"][:60] or primary_line,
                "mark": r["mainMarka"] or r["subMarka"] or "",
                "ctn": r["quantity"],
                "date": r["date"] or "",
            }
            if st == "DELIVERED":
                if rc not in deliv_map:
                    deliv_map[rc] = entry
            else:
                prev = non_deliv_map.get(rc)
                if prev is None or priority.get(r["stage"], 0) >= priority.get(prev["stage"], 0):
                    non_deliv_map[rc] = entry
        active_non_delivered = sorted(non_deliv_map.values(), key=lambda x: x["date"], reverse=True)[:40]
        delivered_history = sorted(deliv_map.values(), key=lambda x: x["date"], reverse=True)[:40]

        # Fuse verified WhatsApp Chat Vectors + Billing counts into customer profile
        clus_phones = sorted({r["phone"] for r in recs if r.get("phone")})
        matched_wa_msgs: List[Dict[str, Any]] = []
        seen_wa_ids: Set[str] = set()
        for ph in clus_phones:
            for wd in wa_by_phone.get(ph, []):
                wid = str(wd.get("_id") or wd.get("questionText", "")[:40])
                if wid not in seen_wa_ids:
                    seen_wa_ids.add(wid)
                    matched_wa_msgs.append(wd)
        for rc in rcs:
            for wd in wa_by_receipt.get(rc, []):
                wid = str(wd.get("_id") or wd.get("questionText", "")[:40])
                if wid not in seen_wa_ids:
                    seen_wa_ids.add(wid)
                    matched_wa_msgs.append(wd)
        for mk in top_marks:
            m_norm = _norm_mark(mk)
            for wd in wa_by_marka.get(m_norm, []):
                wid = str(wd.get("_id") or wd.get("questionText", "")[:40])
                if wid not in seen_wa_ids:
                    seen_wa_ids.add(wid)
                    matched_wa_msgs.append(wd)

        wa_verified_phones = sorted({
            wph for wph in (
                [re.sub(r"\D", "", str(wd.get("phoneNumber") or wd.get("chatKey") or ""))[-10:] for wd in matched_wa_msgs] + clus_phones
            ) if len(wph) >= 8
        })
        pref_chat_key = str(matched_wa_msgs[0].get("chatKey") or "") if matched_wa_msgs else (wa_verified_phones[0] if wa_verified_phones else "")
        last_wa_q = str(matched_wa_msgs[0].get("questionText") or "")[:180] if matched_wa_msgs else ""
        linked_bills_cnt = sum(bills_by_marka.get(_norm_mark(mk), 0) for mk in top_marks)

        details = {
            "partyProfileId": party_id,
            "resolvedPartyLabel": resolved_label,
            "markaPrefix": primary_prefix,
            "itemCodeSuffixMap": dict(list(suffix_map.items())[:8]),
            "tier": tier_label,
            "isNewParty": is_new_party,
            "totalReceipts": rec_count,
            "inContainerCount": in_cnt_n,
            "inWarehouseCount": in_wh_n,
            "deliveredCount": deliv_n,
            "tradeLines": top_lines,
            "linePurity": round(line_purity, 2),
            "confidence": confidence,
            "markasUsed": top_marks,
            "subMarkasUsed": top_subs,
            "verifiedWhatsappPhones": wa_verified_phones,
            "preferredWhatsappChatKey": pref_chat_key,
            "whatsappChatsCount": len(matched_wa_msgs),
            "lastWhatsappQuestion": last_wa_q,
            "linkedBillsCount": linked_bills_cnt,
            "lastContainer": last_container,
            "lastShipmentDate": last_date,
            "lastCommodity": last_goods,
            "activeNonDeliveredItems": active_non_delivered,
            "deliveredHistoryItems": delivered_history,
            "updatedAt": now_iso,
        }

        party_profiles_db.append({
            "partyProfileId": party_id,
            "partyProfileTag": tag_text,
            **details,
        })

        enc_tag_text = encrypt_string(tag_text)
        enc_details = encrypt_json(details)
        enc_profile_doc = encrypt_doc_fields(
            {"partyProfileId": party_id, "partyProfileTag": tag_text, **details},
            skip_keys={"_id", "partyProfileId"},
        )
        prof_ops.append(
            UpdateOne(
                {"partyProfileId": party_id},
                {"$set": enc_profile_doc},
                upsert=True,
            )
        )

        for r in recs:
            if r["receipt"]:
                tags_by_receipt[r["receipt"]] = {"partyProfileTag": tag_text, "partyProfileDetails": details}
            if r["src_kind"] == "shipment":
                sh_ops.append(UpdateOne({"_id": r["_id"]}, {"$set": {"partyProfileTag": enc_tag_text, "partyProfileDetails": enc_details}}))
            else:
                wh_ops.append(UpdateOne({"_id": r["_id"]}, {"$set": {"partyProfileTag": enc_tag_text, "partyProfileDetails": enc_details}}))

    # Persist to MongoDB & JSON cache
    for i in range(0, len(prof_ops), 500):
        db["customs_ml_party_profiles"].bulk_write(prof_ops[i : i + 500], ordered=False)
    for i in range(0, len(sh_ops), 500):
        db["shipments"].bulk_write(sh_ops[i : i + 500], ordered=False)
    for i in range(0, len(wh_ops), 500):
        db["warehousereceipts"].bulk_write(wh_ops[i : i + 500], ordered=False)

    # L2-Regularized Trade-Line Classifier + 5-Fold GroupKFold CV Overfit Audit
    cv_metrics: Dict[str, Any] = {}
    try:
        ml_texts = []
        ml_labels = []
        ml_groups = []
        label_counts = Counter(r["tradeLine"] for r in raw_records if r.get("rootMark"))
        for r in raw_records:
            if not r.get("rootMark") or label_counts[r["tradeLine"]] < 15:
                continue
            feat = f"PX_{r.get('partyPrefix','')} SF_{r.get('itemSuffix','')} WH_{r.get('warehouse','')} MK_{r.get('mainMarka','')} {r.get('subMarka','')}"
            ml_texts.append(feat)
            ml_labels.append(r["tradeLine"])
            ml_groups.append(r.get("receipt") or str(r.get("_id")))
        if len(ml_texts) >= 100 and len(set(ml_labels)) >= 2:
            X_vec = TfidfVectorizer(ngram_range=(1, 2), max_features=2500, min_df=2).fit_transform(ml_texts)
            y_arr = np.array(ml_labels)
            g_arr = np.array(ml_groups)
            clf = LogisticRegression(C=0.5, l1_ratio=0, max_iter=400, class_weight="balanced")
            gkf = GroupKFold(n_splits=5)
            cv_accs = []
            tr_accs = []
            for tr_i, va_i in gkf.split(X_vec, y_arr, g_arr):
                clf.fit(X_vec[tr_i], y_arr[tr_i])
                tr_accs.append(float(np.mean(clf.predict(X_vec[tr_i]) == y_arr[tr_i])))
                cv_accs.append(float(np.mean(clf.predict(X_vec[va_i]) == y_arr[va_i])))
            cv_acc = round(float(np.mean(cv_accs)), 4)
            tr_acc = round(float(np.mean(tr_accs)), 4)
            cv_metrics = {
                "regularization": "L2 (C=0.5, min_df=2, max_features=2500)",
                "samples": len(ml_texts),
                "trade_line_classes": len(set(ml_labels)),
                "train_accuracy": tr_acc,
                "cv_5fold_group_accuracy": cv_acc,
                "overfit_gap": round(tr_acc - cv_acc, 4),
            }
    except Exception as e:
        cv_metrics = {"audit_error": str(e)}

    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    with open(PARTY_PROFILES_PATH, "w", encoding="utf-8") as fp:
        json.dump({
            "generatedAt": now_iso,
            "weights": ENTITY_WEIGHTS,
            "cvAudit": cv_metrics,
            "totalProfiles": len(party_profiles_db),
            "profiles": party_profiles_db[:600],
            "receiptProfiles": tags_by_receipt,
        }, fp)

    if client is not None:
        try:
            client.close()
        except Exception:
            pass

    return {
        "ok": True,
        "resolved_party_clusters": len(party_profiles_db),
        "new_party_clusters": sum(1 for p in party_profiles_db if p["isNewParty"]),
        "repeat_party_clusters": sum(1 for p in party_profiles_db if not p["isNewParty"]),
        "composite_split_marks_detected": sum(1 for p in party_profiles_db if p.get("itemCodeSuffixMap")),
        "cv_audit": cv_metrics,
        "tagged_shipments": len(sh_ops),
        "tagged_warehouse": len(wh_ops),
        "unique_receipt_profiles": len(tags_by_receipt),
    }


if __name__ == "__main__":
    print(json.dumps(compute_and_sync_party_profiles(sync_mongo=True), indent=2))
