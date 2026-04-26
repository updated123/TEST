#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path
from typing import Any


RUNTIME_ROOT = Path(__file__).resolve().parent
CATALOG_ROOT = RUNTIME_ROOT / "catalog"
REQUIRED_RESULT_KEYS = {"status", "summary", "artifacts", "data", "capturedAt", "errors"}


def script_status(helper_status: Any, returncode: int) -> str:
    if returncode != 0 or str(helper_status).strip().lower() == "error":
        return "error"
    if str(helper_status).strip().lower() in {"warning", "partial"}:
        return "warning"
    return "ok"


def stringify(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return json.dumps(value, separators=(",", ":"), sort_keys=True)


def compact_map(payload: dict[str, Any]) -> dict[str, str | int | float | bool | None]:
    compact: dict[str, str | int | float | bool | None] = {}
    for key, value in payload.items():
        if isinstance(value, (str, int, float, bool)) or value is None:
            compact[key] = value
        elif isinstance(value, list):
            compact[key] = len(value)
        elif isinstance(value, dict):
            compact[key] = stringify(value)
        else:
            compact[key] = stringify(value)
    return compact


def result_summary_metrics(result: dict[str, Any]) -> dict[str, str | int | float | bool | None]:
    metrics: dict[str, str | int | float | bool | None] = {
        "artifact_count": len(result.get("artifacts", [])) if isinstance(result.get("artifacts"), list) else 0,
        "error_count": len(result.get("errors", [])) if isinstance(result.get("errors"), list) else 0,
        "status": str(result.get("status", "")).strip() or None,
    }
    data = result.get("data")
    if isinstance(data, dict):
        for key, value in data.items():
            if isinstance(value, list):
                metrics[key] = len(value)
            elif isinstance(value, (str, int, float, bool)) or value is None:
                metrics[key] = value
    return metrics


def required_runtime_identity(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise ValueError(f"missing required runtime identity: {name}")
    return value


def optional_runtime_identity(name: str) -> str | None:
    value = os.getenv(name, "").strip()
    return value or None


def helper_supports_flag(entrypoint_path: str, flag: str) -> bool:
    try:
        return flag in Path(entrypoint_path).read_text(encoding="utf-8")
    except OSError:
        return False


def factory_helper_output_dir() -> str | None:
    explicit = os.getenv("RECEIPT_FACTORY_HELPER_OUTPUT_DIR", "").strip()
    if explicit:
        target = Path(explicit)
    elif os.getenv("RECEIPT_FACTORY_TASK_ID", "").strip():
        target = Path.cwd() / ".receipt" / "factory" / "evidence"
    else:
        return None
    target.mkdir(parents=True, exist_ok=True)
    return str(target)


def normalized_output_dir(value: str) -> str:
    target = Path(value)
    if not target.is_absolute():
        target = Path.cwd() / target
    target.mkdir(parents=True, exist_ok=True)
    return str(target)


def normalize_passthrough_output_dirs(passthrough: list[str]) -> list[str]:
    """Create and absolutize helper output directories supplied by the model.

    The runner injects a deterministic Factory evidence directory when the
    helper supports ``--output-dir`` and the agent did not provide one. Some
    workers still pass the generated path explicitly, so the preflight mkdir
    must live at the runner boundary instead of relying on each helper or on
    the model to create ``.receipt/factory/evidence`` first.

    Relative output paths are converted to absolute paths before launching the
    helper. That avoids helpers resolving ``.receipt/...`` against a stale or
    changed cwd during remote workspace cleanup or monitor-driven retries.
    """
    normalized = list(passthrough)
    index = 0
    while index < len(normalized):
        arg = normalized[index]
        if arg == "--output-dir" and index + 1 < len(normalized):
            candidate = normalized[index + 1].strip()
            if candidate and not candidate.startswith("--"):
                normalized[index + 1] = normalized_output_dir(candidate)
            index += 2
        elif arg.startswith("--output-dir="):
            candidate = arg.split("=", 1)[1].strip()
            if candidate:
                normalized[index] = f"--output-dir={normalized_output_dir(candidate)}"
            index += 1
        else:
            index += 1
    return normalized


def attach_execution_records(
    result: dict[str, Any],
    *,
    args: argparse.Namespace,
    entry: dict[str, Any],
    passthrough: list[str],
    returncode: int,
) -> dict[str, Any]:
    command = shlex.join([
        sys.executable,
        str(Path(__file__).resolve()),
        "run",
        "--domain",
        args.domain,
        "--provider",
        args.provider,
        "--json",
        args.helper_id,
        "--",
        *passthrough,
    ])
    run_status = script_status(result.get("status"), returncode)
    helper_data = result.get("data") if isinstance(result.get("data"), dict) else {}
    outputs = compact_map({
        "status": result.get("status"),
        "summary": result.get("summary"),
        "capturedAt": result.get("capturedAt"),
        "profile": helper_data.get("profile"),
        "region": helper_data.get("region"),
        "account_id": helper_data.get("callerIdentity", {}).get("Account") if isinstance(helper_data.get("callerIdentity"), dict) else None,
        "caller_arn": helper_data.get("callerIdentity", {}).get("Arn") if isinstance(helper_data.get("callerIdentity"), dict) else None,
    })
    objective_id = optional_runtime_identity("RECEIPT_FACTORY_OBJECTIVE_ID")
    task_id = optional_runtime_identity("RECEIPT_FACTORY_TASK_ID")
    evidence_records = result.get("evidenceRecords") if isinstance(result.get("evidenceRecords"), list) else []
    if objective_id and task_id:
        evidence_records = [*evidence_records, {
            "objective_id": objective_id,
            "task_id": task_id,
            "timestamp": int(os.getenv("RECEIPT_FACTORY_EVIDENCE_TS", "0") or "0") or int(time.time() * 1000),
            "tool_name": "factory_helper_runner",
            "command_or_api": command,
            "inputs": compact_map({
                "helper_id": args.helper_id,
                "provider": args.provider,
                "domain": args.domain,
                "helper_args": shlex.join(passthrough),
                "manifest_path": entry.get("manifestPath"),
                "entrypoint_path": entry.get("entrypointPath"),
            }),
            "outputs": outputs,
            "summary_metrics": result_summary_metrics(result),
        }]
    scripts_run = [{
        "command": command,
        "summary": str(result.get("summary", "")).strip() or f"Ran checked-in helper {args.helper_id}.",
        "status": run_status,
    }]
    return {
        **result,
        "evidenceRecords": evidence_records,
        "scriptsRun": result.get("scriptsRun") if isinstance(result.get("scriptsRun"), list) else scripts_run,
    }


def load_manifest(manifest_path: Path, domain: str) -> dict[str, Any] | None:
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None
    helper_id = str(raw.get("id", "")).strip()
    version = str(raw.get("version", "")).strip()
    provider = str(raw.get("provider", "")).strip()
    description = str(raw.get("description", "")).strip()
    entrypoint = str(raw.get("entrypoint", "")).strip()
    tags = raw.get("tags")
    evidence_shapes = raw.get("evidenceShapes")
    if not helper_id or not version or not provider or not description or not entrypoint:
        return None
    if not isinstance(tags, list) or not all(isinstance(item, str) and item.strip() for item in tags):
        return None
    entrypoint_path = (manifest_path.parent / entrypoint).resolve()
    if not entrypoint_path.exists():
        return None
    return {
        "id": helper_id,
        "version": version,
        "provider": provider,
        "tags": [item.strip() for item in tags],
        "evidenceShapes": [item.strip() for item in evidence_shapes] if isinstance(evidence_shapes, list) and all(isinstance(item, str) and item.strip() for item in evidence_shapes) else [],
        "description": description,
        "entrypoint": entrypoint,
        "entrypointPath": str(entrypoint_path),
        "manifestPath": str(manifest_path.resolve()),
        "domain": domain,
    }


def catalog_entries(domain: str | None = None, provider: str | None = None) -> list[dict[str, Any]]:
    domains = [domain] if domain else [path.name for path in CATALOG_ROOT.iterdir() if path.is_dir()]
    entries: list[dict[str, Any]] = []
    for domain_name in domains:
        domain_root = CATALOG_ROOT / domain_name
        if not domain_root.exists():
            continue
        for helper_dir in domain_root.iterdir():
            if not helper_dir.is_dir():
                continue
            manifest = load_manifest(helper_dir / "manifest.json", domain_name)
            if not manifest:
                continue
            if provider and manifest["provider"] != provider:
                continue
            entries.append(manifest)
    return sorted(entries, key=lambda item: (item["domain"], item["id"]))


def validate_result(raw: str) -> dict[str, Any]:
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise ValueError("helper output must be a JSON object")
    missing = sorted(REQUIRED_RESULT_KEYS.difference(parsed.keys()))
    if missing:
        raise ValueError(f"helper output missing required keys: {', '.join(missing)}")
    return parsed


def command_list(args: argparse.Namespace) -> int:
    entries = catalog_entries(domain=args.domain, provider=args.provider)
    if args.json:
        print(json.dumps(entries, indent=2))
    else:
        for entry in entries:
            print(f"{entry['id']} ({entry['provider']})")
            print(f"  {entry['description']}")
    return 0


def command_run(args: argparse.Namespace) -> int:
    entries = catalog_entries(domain=args.domain, provider=args.provider)
    entry = next((item for item in entries if item["id"] == args.helper_id), None)
    if entry is None:
        payload = {
            "status": "error",
            "summary": f"No helper found for id={args.helper_id} provider={args.provider} domain={args.domain}",
            "artifacts": [],
            "data": {},
            "capturedAt": "",
            "errors": [f"Helper {args.helper_id} was not found in the checked-in catalog."],
        }
        print(json.dumps(payload, indent=2))
        return 1
    passthrough = list(args.helper_args or [])
    if passthrough[:1] == ["--"]:
        passthrough = passthrough[1:]
    if "--output-dir" not in passthrough:
        default_output_dir = factory_helper_output_dir()
        if default_output_dir and helper_supports_flag(entry["entrypointPath"], "--output-dir"):
            passthrough = [*passthrough, "--output-dir", default_output_dir]
    passthrough = normalize_passthrough_output_dirs(passthrough)
    try:
        completed = subprocess.run(
            ["python3", entry["entrypointPath"], *passthrough],
            capture_output=True,
            text=True,
            check=False,
        )
        stdout = completed.stdout.strip()
        result = validate_result(stdout)
        result = attach_execution_records(
            result,
            args=args,
            entry=entry,
            passthrough=passthrough,
            returncode=completed.returncode,
        )
    except Exception as error:
        payload = {
            "status": "error",
            "summary": f"Helper {args.helper_id} failed before emitting runtime-validated output",
            "artifacts": [],
            "data": {
                "stdout": stdout if "stdout" in locals() else "",
                "stderr": completed.stderr.strip() if "completed" in locals() else "",
            },
            "capturedAt": "",
            "errors": [str(error)],
        }
        print(json.dumps(payload, indent=2))
        return 1
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(result.get("summary", ""))
    return completed.returncode


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Factory helper runner")
    subparsers = parser.add_subparsers(dest="command", required=True)

    list_parser = subparsers.add_parser("list", help="List checked-in helpers")
    list_parser.add_argument("--domain", default="infrastructure")
    list_parser.add_argument("--provider")
    list_parser.add_argument("--json", action="store_true")
    list_parser.set_defaults(func=command_list)

    run_parser = subparsers.add_parser("run", help="Run one checked-in helper")
    run_parser.add_argument("helper_id")
    run_parser.add_argument("--domain", default="infrastructure")
    run_parser.add_argument("--provider", required=True)
    run_parser.add_argument("--json", action="store_true")
    run_parser.add_argument("helper_args", nargs=argparse.REMAINDER)
    run_parser.set_defaults(func=command_run)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
