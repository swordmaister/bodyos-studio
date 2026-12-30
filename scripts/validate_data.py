#!/usr/bin/env python3
"""Validate BodyOS Studio structured JSON data files."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DOMAINS_DIR = ROOT_DIR / "data" / "domains"
CAUSAL_GRAPH_PATH = ROOT_DIR / "data" / "causal_graph.json"
MYTH_DRILLS_PATH = ROOT_DIR / "data" / "myth_drills.json"

DOMAIN_FILES: dict[str, tuple[str, str, str]] = {
    "01_nutrition.json": ("nutrition", "nut", "最新の栄養学"),
    "02_viscera.json": ("viscera", "vis", "内臓"),
    "03_neuroscience.json": ("neuroscience", "neu", "脳科学"),
    "04_disease.json": ("disease", "dis", "病気"),
    "05_regenerative.json": ("regenerative", "reg", "再生医療"),
    "06_skin.json": ("skin", "skn", "皮膚"),
    "07_skincare.json": ("skincare", "skc", "スキンケア"),
    "08_scalp.json": ("scalp", "scp", "頭皮ケア"),
    "09_hormones.json": ("hormones", "hor", "ホルモン"),
}

BATCH_FILES: dict[int, list[str]] = {
    1: ["01_nutrition.json", "02_viscera.json", "03_neuroscience.json"],
    2: [
        "01_nutrition.json",
        "02_viscera.json",
        "03_neuroscience.json",
        "04_disease.json",
        "05_regenerative.json",
        "09_hormones.json",
    ],
    3: list(DOMAIN_FILES.keys()),
}

VALID_AXES = {
    "gut_brain_skin_hormone",
    "chronic_inflammation",
    "photoaging_oxidation_glycation",
    "circadian_sleep",
    "barrier_disruption_repair",
}

VALID_TIERS = {"Tier A", "Tier B", "Tier C", "Myth"}
VALID_VERIFICATION = {"verified", "needs_primary_check"}
VALID_MISTAKE_TYPES = {"知識ギャップ", "俗説トラップ"}

PLANNED_ID_PATTERN = re.compile(r"^(nut|vis|neu|dis|reg|skn|skc|scp|hor)_0[1-9]$")
DOI_PATTERN = re.compile(r"\b10\.\d{4,9}/[^\s\"'<>]+")

FORBIDDEN_WORDS = [
    "必ず治る",
    "完全に治る",
    "絶対治る",
    "確実に治る",
    "100%治る",
    "100％治る",
    "細胞が若返る",
    "完全予防",
    "完全に予防",
    "100%予防",
    "100％予防",
    "老化が止まる",
    "老化を完全に止める",
    "絶対に老化しない",
    "副作用は一切ない",
    "副作用ゼロ",
    "どんな病気も治る",
    "万能薬",
    "奇跡の若返り",
    "確実に髪が生える",
]

REQUIRED_TOPIC_FIELDS = {
    "id",
    "domain",
    "axes",
    "title",
    "evidence_tier",
    "source_ref",
    "verification_status",
    "summary_eli10",
    "mechanism",
    "action_protocol",
    "cross_links",
    "pre_test",
}

REQUIRED_PROTOCOL_FIELDS = {
    "evidence_tier",
    "safe_range",
    "contraindications",
    "individual_variation",
    "medical_consultation",
}

REQUIRED_PRETEST_FIELDS = {
    "question",
    "options",
    "correct",
    "mistake_type",
    "explanation",
}

REQUIRED_CONSTRAINTS = {
    "sleep_deprivation",
    "high_glycemic_upf",
    "uv_exposure",
    "chronic_stress",
    "over_cleansing",
    "unapproved_myth_care",
}


def scan_strings(obj: Any, location: str, errors: list[str]) -> None:
    """Recursively scan all string values for forbidden phrases and DOI patterns."""
    if isinstance(obj, str):
        for word in FORBIDDEN_WORDS:
            if word in obj:
                errors.append(f"[{location}] 禁止ワード混入: '{word}'")
        match = DOI_PATTERN.search(obj)
        if match:
            errors.append(
                f"[{location}] DOIパターン検出（捏造防止のため記載禁止）: '{match.group(0)}'"
            )
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            scan_strings(item, f"{location}[{idx}]", errors)
    elif isinstance(obj, dict):
        for key, value in obj.items():
            scan_strings(value, f"{location}.{key}", errors)


def load_json(path: Path, errors: list[str]) -> Any | None:
    if not path.exists():
        errors.append(f"[FILE] 必須ファイルが見つかりません: {path.relative_to(ROOT_DIR)}")
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"[JSON] 構文エラー {path.relative_to(ROOT_DIR)}: {exc}")
        return None


def validate_domains(batch: int | None, errors: list[str]) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    target_files = BATCH_FILES[batch] if batch in (1, 2) else BATCH_FILES[3]
    is_full = batch is None or batch == 3

    loaded_topics: dict[str, dict[str, Any]] = {}
    summary_rows: list[dict[str, Any]] = []

    for filename in target_files:
        expected_domain, prefix, expected_label = DOMAIN_FILES[filename]
        path = DOMAINS_DIR / filename
        data = load_json(path, errors)
        if data is None:
            continue

        loc = filename
        if not isinstance(data, dict):
            errors.append(f"[{loc}] トップレベルはオブジェクトである必要があります")
            continue

        for top_key in ("domain_id", "domain_name", "summary", "topics"):
            if top_key not in data:
                errors.append(f"[{loc}] 必須トップレベル項目欠損: {top_key}")

        if data.get("domain_id") != expected_domain:
            errors.append(
                f"[{loc}] domain_id 不一致: expected='{expected_domain}', actual='{data.get('domain_id')}'"
            )

        if not isinstance(data.get("domain_name"), str) or not data.get("domain_name", "").strip():
            errors.append(f"[{loc}] domain_name が空です")

        if not isinstance(data.get("summary"), str) or len(data.get("summary", "").strip()) < 20:
            errors.append(f"[{loc}] summary が短すぎます（20文字以上）")

        topics = data.get("topics")
        if not isinstance(topics, list):
            errors.append(f"[{loc}] topics は配列である必要があります")
            continue

        if len(topics) < 6:
            errors.append(f"[{loc}] トピック数不足: {len(topics)}件（最低6件必須）")

        scan_strings(data, loc, errors)

        tier_counts = {"Tier A": 0, "Tier B": 0, "Tier C": 0, "Myth": 0}
        npc_count = 0

        for idx, topic in enumerate(topics):
            tloc = f"{loc}#topics[{idx}]"
            if not isinstance(topic, dict):
                errors.append(f"[{tloc}] トピックはオブジェクトである必要があります")
                continue

            missing = REQUIRED_TOPIC_FIELDS - set(topic.keys())
            if missing:
                errors.append(f"[{tloc}] 必須フィールド欠損: {sorted(missing)}")
                continue

            tid = topic["id"]
            if not isinstance(tid, str) or not tid.startswith(f"{prefix}_"):
                errors.append(f"[{tloc}] id 形式不正: '{tid}'（'{prefix}_' 開始が必要）")
            elif tid in loaded_topics:
                errors.append(f"[{tloc}] id 重複: '{tid}'")
            else:
                loaded_topics[tid] = topic

            tloc = f"{loc}#{tid}"
            if topic["domain"] != expected_domain:
                errors.append(
                    f"[{tloc}] domain 不一致: expected='{expected_domain}', actual='{topic['domain']}'"
                )

            if not isinstance(topic["title"], str) or len(topic["title"].strip()) < 6:
                errors.append(f"[{tloc}] title が短すぎます（6文字以上）")

            axes = topic["axes"]
            if not isinstance(axes, list) or not (1 <= len(axes) <= 3):
                errors.append(f"[{tloc}] axes は1〜3個の配列である必要があります")
            else:
                if len(set(axes)) != len(axes):
                    errors.append(f"[{tloc}] axes に重複があります: {axes}")
                for ax in axes:
                    if ax not in VALID_AXES:
                        errors.append(f"[{tloc}] 不正な横断軸ID: '{ax}'")

            tier = topic["evidence_tier"]
            if tier not in VALID_TIERS:
                errors.append(f"[{tloc}] 不正な evidence_tier: '{tier}'")
            else:
                tier_counts[tier] += 1

            vstatus = topic["verification_status"]
            if vstatus not in VALID_VERIFICATION:
                errors.append(f"[{tloc}] 不正な verification_status: '{vstatus}'")
            elif vstatus == "needs_primary_check":
                npc_count += 1

            if not isinstance(topic["source_ref"], str) or len(topic["source_ref"].strip()) < 15:
                errors.append(f"[{tloc}] source_ref が短すぎます（15文字以上）")

            if not isinstance(topic["summary_eli10"], str) or len(topic["summary_eli10"].strip()) < 55:
                errors.append(f"[{tloc}] summary_eli10 が短すぎます（55文字以上）")

            if not isinstance(topic["mechanism"], str) or len(topic["mechanism"].strip()) < 130:
                errors.append(f"[{tloc}] mechanism が短すぎます（130文字以上）")

            # action_protocol validation
            proto = topic["action_protocol"]
            if not isinstance(proto, dict):
                errors.append(f"[{tloc}] action_protocol はオブジェクトである必要があります")
            else:
                pmissing = REQUIRED_PROTOCOL_FIELDS - set(proto.keys())
                if pmissing:
                    errors.append(f"[{tloc}] action_protocol 必須項目欠損: {sorted(pmissing)}")
                else:
                    if proto["evidence_tier"] not in VALID_TIERS:
                        errors.append(
                            f"[{tloc}] action_protocol.evidence_tier 不正: '{proto['evidence_tier']}'"
                        )
                    for pkey in ("safe_range", "contraindications", "individual_variation", "medical_consultation"):
                        val = proto[pkey]
                        if not isinstance(val, str) or len(val.strip()) < 25:
                            errors.append(
                                f"[{tloc}] action_protocol.{pkey} が短すぎます（25文字以上）"
                            )

            # cross_links validation (existence check happens after all topics are loaded)
            clinks = topic["cross_links"]
            if not isinstance(clinks, list) or len(clinks) < 2:
                errors.append(f"[{tloc}] cross_links は2件以上の配列である必要があります")
            elif len(set(clinks)) != len(clinks):
                errors.append(f"[{tloc}] cross_links に重複があります: {clinks}")

            # pre_test validation
            pt = topic["pre_test"]
            if not isinstance(pt, dict):
                errors.append(f"[{tloc}] pre_test はオブジェクトである必要があります")
            else:
                ptmissing = REQUIRED_PRETEST_FIELDS - set(pt.keys())
                if ptmissing:
                    errors.append(f"[{tloc}] pre_test 必須項目欠損: {sorted(ptmissing)}")
                else:
                    if not isinstance(pt["question"], str) or len(pt["question"].strip()) < 12:
                        errors.append(f"[{tloc}] pre_test.question が短すぎます")
                    opts = pt["options"]
                    if not isinstance(opts, list) or len(opts) != 4:
                        errors.append(f"[{tloc}] pre_test.options はちょうど4要素必要です")
                    elif any(not isinstance(o, str) or not o.strip() for o in opts):
                        errors.append(f"[{tloc}] pre_test.options に空要素があります")
                    elif len(set(opts)) != 4:
                        errors.append(f"[{tloc}] pre_test.options に重複があります")
                    corr = pt["correct"]
                    if isinstance(corr, bool) or not isinstance(corr, int) or corr not in (0, 1, 2, 3):
                        errors.append(f"[{tloc}] pre_test.correct は0〜3の整数が必要です: {corr!r}")
                    if pt["mistake_type"] not in VALID_MISTAKE_TYPES:
                        errors.append(f"[{tloc}] pre_test.mistake_type 不正: '{pt['mistake_type']}'")
                    if not isinstance(pt["explanation"], str) or len(pt["explanation"].strip()) < 70:
                        errors.append(f"[{tloc}] pre_test.explanation が短すぎます（70文字以上）")

        if tier_counts["Myth"] < 1:
            errors.append(f"[{loc}] Myth トピックが最低1件必要です")

        summary_rows.append(
            {
                "file": filename,
                "domain_name": data.get("domain_name", expected_label),
                "total": len(topics),
                "Tier A": tier_counts["Tier A"],
                "Tier B": tier_counts["Tier B"],
                "Tier C": tier_counts["Tier C"],
                "Myth": tier_counts["Myth"],
                "needs_primary_check": npc_count,
            }
        )

    # Check total count on full run
    if is_full and len(loaded_topics) < 54:
        errors.append(f"[GLOBAL] 全領域合計トピック数不足: {len(loaded_topics)}件（最低54件必須）")

    # Cross-link integrity validation
    for tid, topic in loaded_topics.items():
        clinks = topic.get("cross_links", [])
        if not isinstance(clinks, list):
            continue
        t_domain = topic.get("domain")
        t_prefix = tid.split("_")[0]
        for ref in clinks:
            if not isinstance(ref, str):
                errors.append(f"[{tid}] cross_links 要素は文字列である必要があります: {ref!r}")
                continue
            if ref == tid or ref.startswith(f"{t_prefix}_"):
                errors.append(f"[{tid}] cross_links に自領域/自己参照が含まれています: '{ref}'")
                continue
            if is_full:
                if ref not in loaded_topics:
                    errors.append(f"[{tid}] cross_links リンク切れ（存在しないID）: '{ref}'")
                elif loaded_topics[ref].get("domain") == t_domain:
                    errors.append(f"[{tid}] cross_links 自領域参照: '{ref}'")
            else:
                if ref not in loaded_topics and not PLANNED_ID_PATTERN.match(ref):
                    errors.append(
                        f"[{tid}] cross_links 予定IDパターン不正（バッチ検証）: '{ref}'"
                    )

    return loaded_topics, summary_rows


def validate_causal_graph(loaded_topics: dict[str, dict[str, Any]], required: bool, errors: list[str]) -> None:
    if not CAUSAL_GRAPH_PATH.exists():
        if required:
            errors.append(f"[FILE] 必須ファイルが見つかりません: {CAUSAL_GRAPH_PATH.relative_to(ROOT_DIR)}")
        return

    graph = load_json(CAUSAL_GRAPH_PATH, errors)
    if not isinstance(graph, dict):
        if graph is not None:
            errors.append("[causal_graph.json] トップレベルはオブジェクトである必要があります")
        return

    scan_strings(graph, "causal_graph.json", errors)

    for key in ("nodes", "axes", "edges", "constraints", "presets"):
        if key not in graph or not isinstance(graph[key], list):
            errors.append(f"[causal_graph.json] 必須配列欠損: {key}")

    nodes = graph.get("nodes", [])
    node_ids = set()
    expected_domains = {info[0] for info in DOMAIN_FILES.values()}
    for n in nodes:
        nid = n.get("id")
        if not nid or nid in node_ids:
            errors.append(f"[causal_graph.json] node id 重複または欠損: {nid!r}")
        node_ids.add(nid)
        for nk in ("label", "short_label", "x", "y", "baseline_load"):
            if nk not in n:
                errors.append(f"[causal_graph.json#node:{nid}] 必須項目欠損: {nk}")
        bl = n.get("baseline_load")
        if not isinstance(bl, (int, float)) or not (0 <= bl <= 50):
            errors.append(f"[causal_graph.json#node:{nid}] baseline_load 範囲外: {bl!r}")

    if node_ids != expected_domains:
        errors.append(f"[causal_graph.json] nodes が9領域と一致しません: {sorted(node_ids)}")

    axis_ids = {a.get("id") for a in graph.get("axes", []) if isinstance(a, dict)}
    if axis_ids != VALID_AXES:
        errors.append(f"[causal_graph.json] axes が正規5軸と一致しません: {sorted(axis_ids)}")

    constraints = graph.get("constraints", [])
    constraint_ids = set()
    for c in constraints:
        cid = c.get("id")
        if not cid or cid in constraint_ids:
            errors.append(f"[causal_graph.json] constraint id 重複または欠損: {cid!r}")
        constraint_ids.add(cid)
        if not isinstance(c.get("domain_impacts"), dict) or not c["domain_impacts"]:
            errors.append(f"[causal_graph.json#constraint:{cid}] domain_impacts が空です")
        else:
            for d, val in c["domain_impacts"].items():
                if d not in expected_domains:
                    errors.append(f"[causal_graph.json#constraint:{cid}] 未知のdomain: {d}")
                if not isinstance(val, (int, float)) or val < 0:
                    errors.append(f"[causal_graph.json#constraint:{cid}] 負荷値不正: {d}={val}")
        interventions = c.get("interventions", [])
        if not isinstance(interventions, list) or len(interventions) < 1:
            errors.append(f"[causal_graph.json#constraint:{cid}] interventions が空です")
        for iv in interventions:
            for ik in ("id", "title", "domain", "evidence_tier", "base_priority", "summary", "topic_id"):
                if ik not in iv:
                    errors.append(f"[causal_graph.json#constraint:{cid}] intervention 欠損: {ik}")
            if iv.get("evidence_tier") not in {"Tier A", "Tier B"}:
                errors.append(
                    f"[causal_graph.json#constraint:{cid}] intervention evidence_tier は Tier A/B 推奨: {iv.get('evidence_tier')}"
                )
            if iv.get("topic_id") not in loaded_topics:
                errors.append(
                    f"[causal_graph.json#constraint:{cid}] intervention topic_id リンク切れ: {iv.get('topic_id')}"
                )

    if len(constraints) < 6:
        errors.append(f"[causal_graph.json] 生活制約は最低6件必要です（現在{len(constraints)}件）")
    missing_req = REQUIRED_CONSTRAINTS - constraint_ids
    if missing_req:
        errors.append(f"[causal_graph.json] 必須生活制約が不足: {sorted(missing_req)}")

    edges = graph.get("edges", [])
    if len(edges) < 14:
        errors.append(f"[causal_graph.json] edges 件数不足: {len(edges)}件")
    edge_ids = set()
    for e in edges:
        eid = e.get("id")
        if not eid or eid in edge_ids:
            errors.append(f"[causal_graph.json] edge id 重複または欠損: {eid!r}")
        edge_ids.add(eid)
        if e.get("source") not in node_ids or e.get("target") not in node_ids:
            errors.append(f"[causal_graph.json#edge:{eid}] source/target 不正")
        if e.get("source") == e.get("target"):
            errors.append(f"[causal_graph.json#edge:{eid}] 自己ループ禁止")
        if e.get("axis") not in VALID_AXES:
            errors.append(f"[causal_graph.json#edge:{eid}] axis 不正: {e.get('axis')}")
        w = e.get("weight")
        if not isinstance(w, (int, float)) or not (0.05 <= w <= 0.6):
            errors.append(f"[causal_graph.json#edge:{eid}] weight 範囲外: {w!r}")
        for cid in e.get("constraints", []):
            if cid not in constraint_ids:
                errors.append(f"[causal_graph.json#edge:{eid}] 未知の constraint id: {cid}")

    presets = graph.get("presets", [])
    if len(presets) < 3:
        errors.append(f"[causal_graph.json] presets は最低3件必要です")
    for p in presets:
        for pk in ("id", "label", "description", "active_constraints"):
            if pk not in p:
                errors.append(f"[causal_graph.json#preset:{p.get('id')}] 必須項目欠損: {pk}")
        for cid in p.get("active_constraints", []):
            if cid not in constraint_ids:
                errors.append(f"[causal_graph.json#preset:{p.get('id')}] 未知の constraint: {cid}")


def validate_myth_drills(loaded_topics: dict[str, dict[str, Any]], required: bool, errors: list[str]) -> None:
    if not MYTH_DRILLS_PATH.exists():
        if required:
            errors.append(f"[FILE] 必須ファイルが見つかりません: {MYTH_DRILLS_PATH.relative_to(ROOT_DIR)}")
        return

    drills = load_json(MYTH_DRILLS_PATH, errors)
    if not isinstance(drills, list):
        if drills is not None:
            errors.append("[myth_drills.json] トップレベルは配列である必要があります")
        return

    scan_strings(drills, "myth_drills.json", errors)

    if len(drills) < 20:
        errors.append(f"[myth_drills.json] 問題数不足: {len(drills)}件（最低20問必須）")

    expected_domains = {info[0] for info in DOMAIN_FILES.values()}
    seen_ids = set()
    seen_domains = set()
    valid_count = 0
    myth_count = 0

    for idx, d in enumerate(drills):
        dloc = f"myth_drills.json[{idx}]"
        if not isinstance(d, dict):
            errors.append(f"[{dloc}] オブジェクトである必要があります")
            continue
        for key in ("id", "domain", "claim", "is_valid", "evidence_tier", "explanation", "related_topic_id"):
            if key not in d:
                errors.append(f"[{dloc}] 必須項目欠損: {key}")
        did = d.get("id")
        if did in seen_ids:
            errors.append(f"[{dloc}] id 重複: {did}")
        seen_ids.add(did)
        dom = d.get("domain")
        if dom not in expected_domains:
            errors.append(f"[{dloc}] 不正な domain: {dom}")
        else:
            seen_domains.add(dom)
        if not isinstance(d.get("claim"), str) or len(d["claim"].strip()) < 12:
            errors.append(f"[{dloc}] claim が短すぎます")
        if not isinstance(d.get("explanation"), str) or len(d["explanation"].strip()) < 45:
            errors.append(f"[{dloc}] explanation が短すぎます（45文字以上）")
        is_valid = d.get("is_valid")
        tier = d.get("evidence_tier")
        if not isinstance(is_valid, bool):
            errors.append(f"[{dloc}] is_valid は bool である必要があります")
        elif is_valid:
            valid_count += 1
            if tier not in {"Tier A", "Tier B"}:
                errors.append(f"[{dloc}] is_valid=true の場合 evidence_tier は Tier A/B が必要: {tier}")
        else:
            myth_count += 1
            if tier != "Myth":
                errors.append(f"[{dloc}] is_valid=false の場合 evidence_tier は Myth が必要: {tier}")
        rel = d.get("related_topic_id")
        if rel not in loaded_topics:
            errors.append(f"[{dloc}] related_topic_id リンク切れ: {rel}")

    if seen_domains != expected_domains:
        errors.append(f"[myth_drills.json] 9領域すべてを網羅してください。不足: {sorted(expected_domains - seen_domains)}")
    if valid_count < 6 or myth_count < 6:
        errors.append(f"[myth_drills.json] 根拠あり/俗説のバランス不足: valid={valid_count}, myth={myth_count}")


def print_summary(rows: list[dict[str, Any]], has_drills: bool, drills_count: int) -> None:
    print("Domain Verification Summary:")
    print("| ファイル | 領域名 | 件数 | Tier A | Tier B | Tier C | Myth | needs_primary_check |")
    print("|---|---|---:|---:|---:|---:|---:|---:|")
    totals = {"total": 0, "Tier A": 0, "Tier B": 0, "Tier C": 0, "Myth": 0, "needs_primary_check": 0}
    for r in rows:
        print(
            f"| {r['file']} | {r['domain_name']} | {r['total']} | {r['Tier A']} | "
            f"{r['Tier B']} | {r['Tier C']} | {r['Myth']} | {r['needs_primary_check']} |"
        )
        for k in totals:
            totals[k] += r[k]
    print(
        f"| **合計** | **全{len(rows)}領域** | **{totals['total']}** | **{totals['Tier A']}** | "
        f"**{totals['Tier B']}** | **{totals['Tier C']}** | **{totals['Myth']}** | **{totals['needs_primary_check']}** |"
    )
    if has_drills:
        print(f"Myth drills: {drills_count} items verified.")


def run_validation(batch: int | None = None) -> int:
    errors: list[str] = []
    loaded_topics, summary_rows = validate_domains(batch, errors)
    is_full = batch is None or batch == 3
    validate_causal_graph(loaded_topics, required=is_full, errors=errors)
    validate_myth_drills(loaded_topics, required=is_full, errors=errors)

    if errors:
        print(f"VALIDATION FAILED ({len(errors)} errors):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    drills_count = 0
    if MYTH_DRILLS_PATH.exists():
        drills_count = len(json.loads(MYTH_DRILLS_PATH.read_text(encoding="utf-8")))
    mode_label = f"batch {batch}" if batch in (1, 2) else "full (all 9 domains)"
    print(f"VALIDATION PASSED [{mode_label}]")
    print_summary(summary_rows, MYTH_DRILLS_PATH.exists() and is_full, drills_count)
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate BodyOS Studio JSON data.")
    parser.add_argument(
        "--batch",
        type=int,
        choices=[1, 2, 3],
        default=None,
        help="Validate progressive batch 1, 2, or 3 (default: full validation).",
    )
    args = parser.parse_args()
    sys.exit(run_validation(args.batch))


if __name__ == "__main__":
    main()
