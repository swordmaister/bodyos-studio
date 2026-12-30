#!/usr/bin/env python3
"""Build single-file standalone dist/index.html for BodyOS Studio."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "scripts"))

import validate_data  # noqa: E402

DOMAINS_DIR = ROOT_DIR / "data" / "domains"
CAUSAL_GRAPH_PATH = ROOT_DIR / "data" / "causal_graph.json"
MYTH_DRILLS_PATH = ROOT_DIR / "data" / "myth_drills.json"
SRC_DIR = ROOT_DIR / "src"
DIST_PATH = ROOT_DIR / "dist" / "index.html"


def build() -> int:
    print("Step 1/3: Running full data validation...")
    rc = validate_data.run_validation(batch=None)
    if rc != 0:
        print("Build aborted due to validation errors.", file=sys.stderr)
        return rc

    print("Step 2/3: Loading templates and structured data...")
    template = (SRC_DIR / "index.template.html").read_text(encoding="utf-8")
    css = (SRC_DIR / "styles.css").read_text(encoding="utf-8")
    js = (SRC_DIR / "app.js").read_text(encoding="utf-8")

    domains = []
    for filename in sorted(validate_data.DOMAIN_FILES.keys()):
        data = json.loads((DOMAINS_DIR / filename).read_text(encoding="utf-8"))
        domains.append(data)

    causal_graph = json.loads(CAUSAL_GRAPH_PATH.read_text(encoding="utf-8"))
    myth_drills = json.loads(MYTH_DRILLS_PATH.read_text(encoding="utf-8"))

    payload = {
        "domains": domains,
        "causalGraph": causal_graph,
        "mythDrills": myth_drills,
    }
    inline_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    for token in ("/*__INLINE_CSS__*/", "/*__INLINE_DATA__*/", "/*__INLINE_JS__*/"):
        if token not in template:
            print(f"Missing placeholder in template: {token}", file=sys.stderr)
            return 1

    output = (
        template.replace("/*__INLINE_CSS__*/", css, 1)
        .replace("/*__INLINE_DATA__*/", inline_json, 1)
        .replace("/*__INLINE_JS__*/", js, 1)
    )

    DIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    DIST_PATH.write_text(output, encoding="utf-8")
    size_kb = DIST_PATH.stat().st_size / 1024
    print(f"Step 3/3: Built {DIST_PATH.relative_to(ROOT_DIR)} ({size_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(build())
