#!/usr/bin/env python3
"""Zero-dependency validator for Project Brain tools.json, guides.json, and dataset.jsonl.

Exit codes:
  0: All checks passed (warnings may still be emitted unless --strict-ratio is set).
  1: Validation errors detected (contract, duplicates, illegal tools, empty-arg contradictions, etc.).
  2: File I/O, JSON syntax, or CLI usage error.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any


TOOL_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
GUIDE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
META_TARGETS = {"show_guide", "ask_user", "unknown"}

# Recommended 65 / 25 / 10 distribution and tolerance bands
RATIO_TARGETS = {
    "dispatch": (0.65, 0.55, 0.75),
    "guide": (0.25, 0.15, 0.35),
    "safety": (0.10, 0.05, 0.20),
}


def normalize_query(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip().lower())


def load_json_file(path: Path) -> Any:
    if not path.is_file():
        raise FileNotFoundError(f"File not found: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def validate_tools(data: Any) -> tuple[dict[str, dict[str, Any]], list[str]]:
    errors: list[str] = []
    if isinstance(data, dict) and isinstance(data.get("tools"), list):
        raw_tools = data["tools"]
    elif isinstance(data, list):
        raw_tools = data
    else:
        return {}, ["tools.json must be an array or an object with a 'tools' array"]

    if not raw_tools:
        return {}, ["tools.json must define at least one tool"]

    tool_map: dict[str, dict[str, Any]] = {}
    for index, item in enumerate(raw_tools):
        if not isinstance(item, dict):
            errors.append(f"tools[{index}] must be an object")
            continue
        name = item.get("name")
        if not isinstance(name, str) or not TOOL_NAME_RE.match(name):
            errors.append(f"tools[{index}] has invalid name: {name!r}")
            continue
        if name in tool_map:
            errors.append(f"duplicate tool name in tools.json: {name}")
            continue
        desc = item.get("description")
        if not isinstance(desc, str) or not desc.strip():
            errors.append(f"tool {name} must have a non-empty description")
        schema = item.get("inputSchema")
        if schema is None:
            schema = item.get("parameters")
        if not isinstance(schema, dict):
            errors.append(f"tool {name} must define an inputSchema (or parameters) object")
            schema = {}
        else:
            props = schema.get("properties")
            if props is not None and not isinstance(props, dict):
                errors.append(f"tool {name} inputSchema.properties must be an object")
                props = {}
            required = schema.get("required")
            if required is not None:
                if not isinstance(required, list) or not all(
                    isinstance(req, str) and req.strip() for req in required
                ):
                    errors.append(f"tool {name} inputSchema.required must be an array of strings")
                elif isinstance(props, dict):
                    missing_in_props = [req for req in required if req not in props]
                    if missing_in_props:
                        errors.append(
                            f"tool {name} lists required field(s) missing from properties: "
                            + ", ".join(missing_in_props)
                        )
        tool_map[name] = {
            "raw": item,
            "schema": schema,
            "required": list(schema.get("required") or [])
            if isinstance(schema.get("required"), list)
            else [],
            "properties": schema.get("properties")
            if isinstance(schema.get("properties"), dict)
            else {},
        }
    return tool_map, errors


def validate_guides(
    data: Any, known_tools: set[str]
) -> tuple[set[str], list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(data, dict):
        return set(), ["guides.json must be a JSON object"], warnings
    if data.get("schemaVersion") != 1:
        errors.append("guides.json schemaVersion must be 1")
    guides = data.get("guides")
    if not isinstance(guides, list) or not guides:
        errors.append("guides.json must contain a non-empty 'guides' array")
        return set(), errors, warnings

    guide_ids: set[str] = set()
    for index, guide in enumerate(guides):
        if not isinstance(guide, dict):
            errors.append(f"guides[{index}] must be an object")
            continue
        gid = guide.get("id")
        if not isinstance(gid, str) or not GUIDE_ID_RE.match(gid):
            errors.append(f"guides[{index}] has invalid id: {gid!r}")
            continue
        if gid in guide_ids:
            errors.append(f"duplicate guide id in guides.json: {gid}")
            continue
        guide_ids.add(gid)

        for field in ("title", "summary"):
            val = guide.get(field)
            if not isinstance(val, str) or not val.strip():
                errors.append(f"guide {gid} must have a non-empty '{field}'")

        steps = guide.get("steps")
        if not isinstance(steps, list) or not steps:
            errors.append(f"guide {gid} must have a non-empty 'steps' array")
        else:
            for s_idx, step in enumerate(steps):
                if not isinstance(step, dict):
                    errors.append(f"guide {gid} steps[{s_idx}] must be an object")
                    continue
                order = step.get("order")
                if not isinstance(order, int) or isinstance(order, bool) or order < 1:
                    errors.append(f"guide {gid} steps[{s_idx}].order must be an integer >= 1")
                for s_field in ("title", "instruction"):
                    s_val = step.get(s_field)
                    if not isinstance(s_val, str) or not s_val.strip():
                        errors.append(f"guide {gid} steps[{s_idx}] needs non-empty '{s_field}'")

        related = guide.get("relatedTools")
        if related is not None:
            if not isinstance(related, list) or not all(isinstance(t, str) for t in related):
                errors.append(f"guide {gid} relatedTools must be an array of strings")
            else:
                for tool_name in related:
                    if tool_name not in known_tools:
                        warnings.append(
                            f"guide {gid} references unknown tool in relatedTools: {tool_name}"
                        )
    return guide_ids, errors, warnings


def extract_query(row: dict[str, Any]) -> str | None:
    for key in ("query", "input", "prompt"):
        val = row.get(key)
        if isinstance(val, str) and val.strip():
            return val
    messages = row.get("messages")
    if isinstance(messages, list):
        for msg in reversed(messages):
            if isinstance(msg, dict) and msg.get("role") == "user":
                content = msg.get("content")
                if isinstance(content, str) and content.strip():
                    return content
    return None


def extract_target(row: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
    tool = None
    for key in ("tool", "target", "expected_tool"):
        if isinstance(row.get(key), str) and row[key].strip():
            tool = row[key].strip()
            break

    args: Any = None
    for key in ("args", "arguments", "expected_args"):
        if key in row and row[key] is not None:
            args = row[key]
            break

    if tool is None and isinstance(row.get("tool_call"), dict):
        tc = row["tool_call"]
        if isinstance(tc.get("name"), str) and tc["name"].strip():
            tool = tc["name"].strip()
        if args is None and "arguments" in tc:
            args = tc["arguments"]

    if tool is None and isinstance(row.get("messages"), list):
        for msg in reversed(row["messages"]):
            if not isinstance(msg, dict) or msg.get("role") != "assistant":
                continue
            tcs = msg.get("tool_calls")
            if isinstance(tcs, list) and tcs and isinstance(tcs[0], dict):
                fn = tcs[0].get("function") if isinstance(tcs[0].get("function"), dict) else tcs[0]
                if isinstance(fn.get("name"), str) and fn["name"].strip():
                    tool = fn["name"].strip()
                    if args is None:
                        args = fn.get("arguments")
                    break

    if isinstance(args, str):
        try:
            args = json.loads(args)
        except json.JSONDecodeError:
            return tool, None

    if args is None:
        return tool, {}
    if isinstance(args, dict):
        return tool, args
    return tool, None


def infer_category(row: dict[str, Any], tool: str) -> str:
    raw = row.get("category")
    if isinstance(raw, str) and raw.strip().lower() in RATIO_TARGETS:
        return raw.strip().lower()
    if tool == "show_guide":
        return "guide"
    if tool in {"ask_user", "unknown"}:
        return "safety"
    return "dispatch"


def validate_dataset(
    path: Path,
    tool_map: dict[str, dict[str, Any]],
    guide_ids: set[str] | None,
    strict_ratio: bool,
) -> dict[str, Any]:
    if not path.is_file():
        raise FileNotFoundError(f"File not found: {path}")

    errors: list[str] = []
    warnings: list[str] = []
    seen_queries: dict[str, tuple[int, str]] = {}
    category_counts: Counter[str] = Counter()
    tool_arg_presence: dict[str, list[bool]] = {}

    total_rows = 0
    business_rows = 0
    business_with_args = 0

    lines = path.read_text(encoding="utf-8").splitlines()
    for line_no, raw_line in enumerate(lines, start=1):
        stripped = raw_line.strip()
        if not stripped:
            continue
        total_rows += 1
        try:
            row = json.loads(stripped)
        except json.JSONDecodeError as exc:
            errors.append(f"dataset line {line_no}: invalid JSON ({exc.msg})")
            continue
        if not isinstance(row, dict):
            errors.append(f"dataset line {line_no}: row must be a JSON object")
            continue

        query = extract_query(row)
        if not query:
            errors.append(f"dataset line {line_no}: missing user query/input/messages")
            continue

        tool, args = extract_target(row)
        if not tool:
            errors.append(f"dataset line {line_no}: missing target tool name")
            continue
        if args is None:
            errors.append(f"dataset line {line_no}: args/arguments must be a JSON object")
            continue

        norm_q = normalize_query(query)
        if norm_q in seen_queries:
            prev_line, prev_tool = seen_queries[norm_q]
            if prev_tool != tool:
                errors.append(
                    f"dataset line {line_no}: duplicate query conflicts with line {prev_line} "
                    f"({prev_tool} vs {tool})"
                )
            else:
                errors.append(f"dataset line {line_no}: duplicate query (matches line {prev_line})")
        else:
            seen_queries[norm_q] = (line_no, tool)

        if tool not in tool_map and tool not in META_TARGETS:
            errors.append(f"dataset line {line_no}: illegal/unknown tool name '{tool}'")
            continue

        category = infer_category(row, tool)
        category_counts[category] += 1

        if tool == "show_guide":
            gid = args.get("guideId") or args.get("guide_id")
            if guide_ids is not None:
                if not isinstance(gid, str) or gid not in guide_ids:
                    errors.append(
                        f"dataset line {line_no}: show_guide references unknown guideId '{gid}'"
                    )
        elif tool in tool_map:
            business_rows += 1
            has_args = len(args) > 0
            if has_args:
                business_with_args += 1
            tool_arg_presence.setdefault(tool, []).append(has_args)

            spec = tool_map[tool]
            required = spec["required"]
            missing = [req for req in required if req not in args or args[req] in (None, "")]
            if missing:
                errors.append(
                    f"dataset line {line_no}: tool '{tool}' missing required arg(s): "
                    + ", ".join(missing)
                )
            if not has_args and required:
                errors.append(
                    f"dataset line {line_no}: empty-arg contradiction for tool '{tool}' "
                    f"(requires {', '.join(required)})"
                )

    if total_rows == 0:
        errors.append("dataset.jsonl contains no records")

    # Warn if a tool with declared properties mixes non-empty and empty args
    for tool_name, flags in sorted(tool_arg_presence.items()):
        if tool_map[tool_name]["properties"] and any(flags) and not all(flags):
            warnings.append(
                f"tool '{tool_name}' has both parameterized and empty-arg samples "
                f"({sum(flags)}/{len(flags)} with args) — verify no contradictory empty args"
            )

    param_rate = (business_with_args / business_rows) if business_rows else 0.0
    if business_rows > 0 and param_rate < 0.60:
        warnings.append(
            f"business tool parameterized rate is low: {param_rate:.1%} (recommended >= 60%)"
        )

    ratios: dict[str, float] = {}
    for cat, (target, low, high) in RATIO_TARGETS.items():
        ratio = (category_counts[cat] / total_rows) if total_rows else 0.0
        ratios[cat] = round(ratio, 4)
        if total_rows > 0 and not (low <= ratio <= high):
            msg = (
                f"category '{cat}' ratio {ratio:.1%} is outside recommended band "
                f"{low:.0%}-{high:.0%} (target {target:.0%})"
            )
            if strict_ratio:
                errors.append(msg)
            else:
                warnings.append(msg)

    return {
        "totalRows": total_rows,
        "uniqueQueries": len(seen_queries),
        "businessToolRows": business_rows,
        "businessWithArgs": business_with_args,
        "parameterizedRate": round(param_rate, 4),
        "categoryCounts": {cat: category_counts[cat] for cat in RATIO_TARGETS},
        "categoryRatios": ratios,
        "errors": errors,
        "warnings": warnings,
        "ok": len(errors) == 0,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Validate .ola-brain tools.json, guides.json, and dataset.jsonl (stdlib only)."
    )
    parser.add_argument("--tools", required=True, help="Path to tools.json")
    parser.add_argument("--guides", help="Optional path to guides.json")
    parser.add_argument("--dataset", required=True, help="Path to dataset.jsonl")
    parser.add_argument(
        "--strict-ratio",
        action="store_true",
        help="Fail with exit code 1 if 65/25/10 category ratios exceed tolerance bands",
    )
    parser.add_argument("--json", action="store_true", help="Emit JSON report to stdout")
    return parser


def main(argv: list[str]) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        tools_data = load_json_file(Path(args.tools))
        tool_map, tool_errors = validate_tools(tools_data)

        guide_ids: set[str] | None = None
        guide_errors: list[str] = []
        guide_warnings: list[str] = []
        if args.guides:
            guides_data = load_json_file(Path(args.guides))
            guide_ids, guide_errors, guide_warnings = validate_guides(
                guides_data, set(tool_map.keys())
            )

        dataset_report = validate_dataset(
            Path(args.dataset), tool_map, guide_ids, strict_ratio=args.strict_ratio
        )
    except (FileNotFoundError, json.JSONDecodeError, OSError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "fatal": str(exc)}, ensure_ascii=False, indent=2))
        else:
            print(f"FATAL: {exc}", file=sys.stderr)
        return 2

    all_errors = tool_errors + guide_errors + dataset_report["errors"]
    all_warnings = guide_warnings + dataset_report["warnings"]
    ok = len(all_errors) == 0

    report = {
        "ok": ok,
        "toolsCount": len(tool_map),
        "guidesCount": len(guide_ids) if guide_ids is not None else None,
        "dataset": {
            "totalRows": dataset_report["totalRows"],
            "uniqueQueries": dataset_report["uniqueQueries"],
            "businessToolRows": dataset_report["businessToolRows"],
            "businessWithArgs": dataset_report["businessWithArgs"],
            "parameterizedRate": dataset_report["parameterizedRate"],
            "categoryCounts": dataset_report["categoryCounts"],
            "categoryRatios": dataset_report["categoryRatios"],
        },
        "warnings": all_warnings,
        "errors": all_errors,
    }

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] tools={report['toolsCount']} guides={report['guidesCount']}")
        ds = report["dataset"]
        ratios = ds["categoryRatios"]
        print(
            f"  rows={ds['totalRows']} unique={ds['uniqueQueries']} "
            f"param_rate={ds['parameterizedRate']:.1%} "
            f"ratio(dispatch/guide/safety)="
            f"{ratios['dispatch']:.1%}/{ratios['guide']:.1%}/{ratios['safety']:.1%}"
        )
        for warning in all_warnings:
            print(f"  WARN: {warning}")
        for error in all_errors:
            print(f"  ERROR: {error}", file=sys.stderr)

    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
