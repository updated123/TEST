#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

RUNTIME_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(RUNTIME_ROOT / "lib"))

from helper_runtime import AwsCliError, aws_cli_json, build_result, emit_result, queryable_ec2_regions, summarize_errors, write_json_artifact


SEVERITY_ORDER = ("critical", "error", "warning", "timeout", "throttle", "info", "debug", "other")
SEVERITY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("critical", re.compile(r"\b(fatal|panic|critical|segmentation fault|outofmemory|out of memory)\b", re.IGNORECASE)),
    ("error", re.compile(r"\b(error|exception|traceback|failed|failure|denied|unauthorized|forbidden)\b", re.IGNORECASE)),
    ("warning", re.compile(r"\b(warn|warning|degraded|retrying|fallback)\b", re.IGNORECASE)),
    ("timeout", re.compile(r"\b(timeout|timed out|deadline exceeded|connection reset|connection refused)\b", re.IGNORECASE)),
    ("throttle", re.compile(r"\b(throttl|rate exceeded|too many requests|429|slowdown)\b", re.IGNORECASE)),
    ("debug", re.compile(r"\b(debug|trace|verbose)\b", re.IGNORECASE)),
    ("info", re.compile(r"\b(info|notice|started|completed|success)\b", re.IGNORECASE)),
)

SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?i)\b(authorization)\s*[:=]\s*(?:bearer\s+)?['\"]?[^'\"\s,;]+"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bASIA[0-9A-Z]{16}\b"),
    re.compile(r"(?i)\b(bearer|token|secret|password|passwd|api[_-]?key)\s*[:=]\s*['\"]?[^'\"\s,;]+"),
)
EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b", re.IGNORECASE)
HEX_RE = re.compile(r"\b0x[0-9a-f]+\b|\b[0-9a-f]{16,}\b", re.IGNORECASE)
IP_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
NUMBER_RE = re.compile(r"\b\d+(?:\.\d+)?\b")
EXPLICIT_STATUS_RE = re.compile(r"\b(?:status(?:code)?|http(?:status)?|code)\b[=:\s\"]+\b([1-5]\d{2})\b", re.IGNORECASE)
GENERIC_STATUS_RE = re.compile(r"\b([1-5]\d{2})\b")


def parse_csv(value: str | None) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


def parse_repeated(values: list[str] | None) -> list[str]:
    items: list[str] = []
    for value in values or []:
        items.extend(parse_csv(value))
    return list(dict.fromkeys(items))


def redact_message(message: str, max_chars: int = 500) -> str:
    """Redact common credentials and high-cardinality identities before persisting samples.

    Helpers preserve evidence as artifacts, so log samples must be useful for
    debugging without copying tokens, account-specific emails, request IDs, or
    other values that would make the artifact sensitive and hard to compare.
    """
    text = message.strip()
    for pattern in SECRET_PATTERNS:
        text = pattern.sub(lambda match: f"{match.group(1)}=<redacted>" if match.groups() else "<redacted>", text)
    text = EMAIL_RE.sub("<email>", text)
    if len(text) > max_chars:
        return text[: max_chars - 3] + "..."
    return text


def message_text(raw_message: Any) -> str:
    raw = str(raw_message or "").strip()
    if not raw:
        return ""
    try:
        parsed = json.loads(raw)
    except Exception:
        return raw
    if not isinstance(parsed, dict):
        return raw
    for key in ("message", "msg", "error", "detail", "reason"):
        value = parsed.get(key)
        if isinstance(value, str) and value.strip():
            prefix_parts = []
            for level_key in ("level", "severity", "status"):
                level = parsed.get(level_key)
                if isinstance(level, str) and level.strip():
                    prefix_parts.append(level.strip())
                    break
            prefix = f"{prefix_parts[0]} " if prefix_parts else ""
            return f"{prefix}{value.strip()}"
    return raw


def normalize_pattern(message: str) -> str:
    normalized = message_text(message).lower()
    normalized = UUID_RE.sub("<uuid>", normalized)
    normalized = HEX_RE.sub("<hex>", normalized)
    normalized = IP_RE.sub("<ip>", normalized)
    normalized = EMAIL_RE.sub("<email>", normalized)
    normalized = NUMBER_RE.sub("<num>", normalized)
    normalized = re.sub(r"['\"][^'\"]{16,}['\"]", '"<value>"', normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return normalized[:220] if normalized else "<empty>"


def classify_severity(message: str) -> str:
    text = message_text(message)
    for severity, pattern in SEVERITY_PATTERNS:
        if pattern.search(text):
            return severity
    return "other"


def extract_status_class(message: str) -> str | None:
    text = message_text(message)
    for pattern in (EXPLICIT_STATUS_RE, GENERIC_STATUS_RE):
        match = pattern.search(text)
        if not match:
            continue
        raw = match.group(1)
        if not raw:
            continue
        code = int(raw)
        if 100 <= code <= 599:
            return f"{code // 100}xx"
    return None


def bucket_timestamp(timestamp_ms: int | None, bucket_minutes: int) -> str:
    if not timestamp_ms:
        return "unknown"
    bucket_ms = max(1, bucket_minutes) * 60 * 1000
    bucketed = timestamp_ms - (timestamp_ms % bucket_ms)
    return datetime.fromtimestamp(bucketed / 1000, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def event_identity(event: dict[str, Any]) -> str:
    stable_parts = [
        str(event.get("timestamp", "")),
        str(event.get("logStreamName", "")),
        str(event.get("eventId", "")),
        str(event.get("message", ""))[:200],
    ]
    return hashlib.sha256("\n".join(stable_parts).encode("utf-8")).hexdigest()


def describe_log_groups(profile: str | None, region: str, prefix: str, max_groups: int) -> list[str]:
    payload = aws_cli_json(
        [
            "logs",
            "describe-log-groups",
            "--log-group-name-prefix",
            prefix,
        ],
        profile=profile,
        region=region,
    )
    groups = payload.get("logGroups", []) if isinstance(payload, dict) else []
    named: list[tuple[int, str]] = []
    for group in groups:
        if not isinstance(group, dict):
            continue
        name = str(group.get("logGroupName", "")).strip()
        if not name:
            continue
        stored_bytes = int(group.get("storedBytes", 0) or 0)
        named.append((stored_bytes, name))
    named.sort(key=lambda item: (-item[0], item[1]))
    return [name for _, name in named[: max(1, max_groups)]]


def filter_log_events(
    *,
    profile: str | None,
    region: str,
    log_group_name: str,
    start_time_ms: int,
    limit: int,
    filter_pattern: str | None,
) -> list[dict[str, Any]]:
    command = [
        "logs",
        "filter-log-events",
        "--log-group-name",
        log_group_name,
        "--start-time",
        str(start_time_ms),
        "--limit",
        str(max(1, limit)),
    ]
    if filter_pattern:
        command.extend(["--filter-pattern", filter_pattern])
    payload = aws_cli_json(command, profile=profile, region=region)
    events = payload.get("events", []) if isinstance(payload, dict) else []
    return [event for event in events if isinstance(event, dict)]


def summarize_events(
    scoped_events: Iterable[dict[str, Any]],
    *,
    bucket_minutes: int,
    sample_limit: int,
    min_pattern_count: int,
) -> dict[str, Any]:
    severity_counts: Counter[str] = Counter()
    status_counts: Counter[str] = Counter()
    pattern_counts: Counter[str] = Counter()
    pattern_examples: dict[str, str] = {}
    events_by_group: Counter[str] = Counter()
    events_by_region: Counter[str] = Counter()
    events_by_stream: Counter[str] = Counter()
    events_by_bucket: Counter[str] = Counter()
    samples: list[dict[str, Any]] = []
    seen: set[str] = set()
    total_events = 0

    for event in scoped_events:
        identity = event_identity(event)
        if identity in seen:
            continue
        seen.add(identity)
        total_events += 1
        message = message_text(event.get("message"))
        severity = classify_severity(message)
        pattern = normalize_pattern(message)
        status_class = extract_status_class(message)
        region = str(event.get("_region", "")).strip() or "unknown"
        log_group = str(event.get("_logGroupName", "")).strip() or "unknown"
        log_stream = str(event.get("logStreamName", "")).strip() or "unknown"
        timestamp = int(event.get("timestamp", 0) or 0)

        severity_counts[severity] += 1
        pattern_counts[pattern] += 1
        pattern_examples.setdefault(pattern, redact_message(message, max_chars=240))
        events_by_group[log_group] += 1
        events_by_region[region] += 1
        events_by_stream[f"{log_group}/{log_stream}"] += 1
        events_by_bucket[bucket_timestamp(timestamp, bucket_minutes)] += 1
        if status_class:
            status_counts[status_class] += 1
        if len(samples) < sample_limit and severity in {"critical", "error", "warning", "timeout", "throttle"}:
            samples.append({
                "timestamp": timestamp,
                "region": region,
                "logGroupName": log_group,
                "logStreamName": log_stream,
                "severity": severity,
                "message": redact_message(message),
                "pattern": pattern,
            })

    repeated_patterns = [
        {
            "pattern": pattern,
            "count": count,
            "example": pattern_examples.get(pattern, ""),
        }
        for pattern, count in pattern_counts.most_common(25)
        if count >= min_pattern_count
    ]
    return {
        "totalEvents": total_events,
        "severityCounts": {key: severity_counts.get(key, 0) for key in SEVERITY_ORDER if severity_counts.get(key, 0) > 0},
        "httpStatusClassCounts": dict(sorted(status_counts.items())),
        "topPatterns": repeated_patterns,
        "eventsByRegion": dict(events_by_region.most_common()),
        "eventsByLogGroup": dict(events_by_group.most_common()),
        "topLogStreams": dict(events_by_stream.most_common(15)),
        "eventsByTimeBucket": dict(sorted(events_by_bucket.items())),
        "samples": samples,
    }


def resolve_regions(args: argparse.Namespace) -> tuple[list[str], list[str]]:
    if args.regions:
        return parse_csv(args.regions), []
    if args.all_regions:
        try:
            return queryable_ec2_regions(args.profile), []
        except AwsCliError as error:
            return [], [summarize_errors(error)]
    if args.region:
        return [args.region], []
    return [], ["CloudWatch log analysis requires --region, --regions, or --all-regions."]


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze bounded CloudWatch Logs events")
    parser.add_argument("--profile")
    parser.add_argument("--region")
    parser.add_argument("--regions")
    parser.add_argument("--all-regions", action="store_true")
    parser.add_argument("--log-group-name", action="append")
    parser.add_argument("--log-group-names")
    parser.add_argument("--log-group-prefix")
    parser.add_argument("--filter-pattern")
    parser.add_argument("--start-minutes-ago", type=int, default=60)
    parser.add_argument("--limit-per-group", type=int, default=1000)
    parser.add_argument("--max-log-groups", type=int, default=20)
    parser.add_argument("--max-events-total", type=int, default=5000)
    parser.add_argument("--bucket-minutes", type=int, default=5)
    parser.add_argument("--sample-limit", type=int, default=25)
    parser.add_argument("--min-pattern-count", type=int, default=2)
    parser.add_argument("--output-dir")
    args = parser.parse_args()

    regions, region_errors = resolve_regions(args)
    explicit_names = [
        *parse_repeated(args.log_group_name),
        *parse_csv(args.log_group_names),
    ]
    if not explicit_names and not args.log_group_prefix:
        emit_result(build_result(
            "error",
            "CloudWatch log analysis requires at least one log group name or a log group prefix.",
            {},
            errors=["Provide --log-group-name, --log-group-names, or --log-group-prefix."],
        ))
        return 1
    if not regions:
        emit_result(build_result("error", "Unable to resolve CloudWatch Logs region scope.", {}, errors=region_errors))
        return 1

    start_time_ms = int((time.time() - max(1, args.start_minutes_ago) * 60) * 1000)
    scoped_events: list[dict[str, Any]] = []
    scanned_groups: list[dict[str, str]] = []
    empty_groups: list[dict[str, str]] = []
    query_errors: list[dict[str, str]] = []
    max_events_total = max(1, args.max_events_total)

    for region in regions:
        names = list(explicit_names)
        if args.log_group_prefix:
            try:
                discovered = describe_log_groups(args.profile, region, args.log_group_prefix, args.max_log_groups)
                names = [*names, *[name for name in discovered if name not in names]]
            except AwsCliError as error:
                query_errors.append({
                    "region": region,
                    "logGroupName": args.log_group_prefix,
                    "error": summarize_errors(error),
                })
        for log_group_name in names[: max(1, args.max_log_groups)]:
            if len(scoped_events) >= max_events_total:
                break
            scanned_groups.append({"region": region, "logGroupName": log_group_name})
            remaining = max_events_total - len(scoped_events)
            try:
                events = filter_log_events(
                    profile=args.profile,
                    region=region,
                    log_group_name=log_group_name,
                    start_time_ms=start_time_ms,
                    limit=min(max(1, args.limit_per_group), remaining),
                    filter_pattern=args.filter_pattern,
                )
            except AwsCliError as error:
                query_errors.append({
                    "region": region,
                    "logGroupName": log_group_name,
                    "error": summarize_errors(error),
                })
                continue
            if not events:
                empty_groups.append({"region": region, "logGroupName": log_group_name})
            for event in events:
                event["_region"] = region
                event["_logGroupName"] = log_group_name
            scoped_events.extend(events[:remaining])

    analysis = summarize_events(
        scoped_events,
        bucket_minutes=args.bucket_minutes,
        sample_limit=args.sample_limit,
        min_pattern_count=max(1, args.min_pattern_count),
    )
    data = {
        "profile": args.profile,
        "regions": regions,
        "window": {
            "startMinutesAgo": max(1, args.start_minutes_ago),
            "startTimeMs": start_time_ms,
            "bucketMinutes": max(1, args.bucket_minutes),
        },
        "scope": {
            "explicitLogGroupNames": explicit_names,
            "logGroupPrefix": args.log_group_prefix,
            "filterPattern": args.filter_pattern,
            "limitPerGroup": max(1, args.limit_per_group),
            "maxLogGroups": max(1, args.max_log_groups),
            "maxEventsTotal": max_events_total,
        },
        "scannedLogGroups": scanned_groups,
        "emptyLogGroups": empty_groups,
        "queryErrors": query_errors,
        **analysis,
    }
    artifact_summary = (
        f"Analyzed {analysis['totalEvents']} event(s) from {len(scanned_groups)} CloudWatch log group scope(s); "
        f"found {sum(analysis['severityCounts'].get(key, 0) for key in ('critical', 'error', 'timeout', 'throttle'))} high-signal event(s)."
    )
    artifacts = []
    artifact = write_json_artifact(
        args.output_dir,
        "aws_cloudwatch_log_analysis.json",
        data,
        label="CloudWatch log analysis",
        summary=artifact_summary,
    )
    if artifact:
        artifacts.append(artifact)

    if not scanned_groups and query_errors:
        status = "error"
        summary = "CloudWatch log analysis could not scan any requested log groups."
        return_code = 1
    elif query_errors:
        status = "warning"
        summary = f"{artifact_summary} Some log groups could not be queried."
        return_code = 0
    else:
        status = "ok"
        summary = artifact_summary
        return_code = 0

    emit_result(build_result(
        status,
        summary,
        data,
        artifacts=artifacts,
        errors=[item["error"] for item in query_errors[:5]],
    ))
    return return_code


if __name__ == "__main__":
    raise SystemExit(main())
