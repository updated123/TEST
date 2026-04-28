#!/usr/bin/env python3
from __future__ import annotations

import argparse
import statistics
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

RUNTIME_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(RUNTIME_ROOT / "lib"))

from helper_runtime import AwsCliError, aws_cli_json, build_result, emit_result, summarize_errors, write_json_artifact


def arn_name(value: str) -> str:
    return value.rsplit("/", 1)[-1].rsplit(":", 1)[-1]


def utc_iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def points(values: list[dict[str, Any]], key: str) -> list[float]:
    result: list[float] = []
    for item in values:
        value = item.get(key)
        if isinstance(value, (int, float)):
            result.append(float(value))
    return result


def max_or_none(values: list[float]) -> float | None:
    return round(max(values), 3) if values else None


def avg_or_none(values: list[float]) -> float | None:
    return round(statistics.fmean(values), 3) if values else None


def sum_or_zero(values: list[float]) -> float:
    return round(sum(values), 3)


def metric_statistics(
    *,
    profile: str | None,
    region: str,
    namespace: str,
    metric_name: str,
    dimensions: list[dict[str, str]],
    start_time: datetime,
    end_time: datetime,
    period: int,
    statistics_names: list[str] | None = None,
    extended_statistics: list[str] | None = None,
) -> list[dict[str, Any]]:
    command = [
        "cloudwatch",
        "get-metric-statistics",
        "--namespace",
        namespace,
        "--metric-name",
        metric_name,
        "--dimensions",
        *[f"Name={item['Name']},Value={item['Value']}" for item in dimensions],
        "--start-time",
        utc_iso(start_time),
        "--end-time",
        utc_iso(end_time),
        "--period",
        str(period),
    ]
    if statistics_names:
        command.extend(["--statistics", *statistics_names])
    if extended_statistics:
        command.extend(["--extended-statistics", *extended_statistics])
    raw = aws_cli_json(command, profile=profile, region=region)
    datapoints = raw.get("Datapoints", []) if isinstance(raw, dict) else []
    return [item for item in datapoints if isinstance(item, dict)]


def lambda_functions(profile: str | None, region: str, limit: int) -> list[str]:
    raw = aws_cli_json(["lambda", "list-functions"], profile=profile, region=region)
    funcs = raw.get("Functions", []) if isinstance(raw, dict) else []
    names = [
        str(item.get("FunctionName", "")).strip()
        for item in funcs
        if isinstance(item, dict) and str(item.get("FunctionName", "")).strip()
    ]
    return names[:limit]


def ecs_services(profile: str | None, region: str, limit: int) -> list[dict[str, str]]:
    cluster_raw = aws_cli_json(["ecs", "list-clusters"], profile=profile, region=region)
    clusters = [
        str(item).strip()
        for item in cluster_raw.get("clusterArns", [])
        if isinstance(item, str) and item.strip()
    ]
    rows: list[dict[str, str]] = []
    for cluster_arn in clusters:
        if len(rows) >= limit:
            break
        service_raw = aws_cli_json(["ecs", "list-services", "--cluster", cluster_arn], profile=profile, region=region)
        services = [
            str(item).strip()
            for item in service_raw.get("serviceArns", [])
            if isinstance(item, str) and item.strip()
        ]
        for service_arn in services:
            rows.append({
                "clusterArn": cluster_arn,
                "clusterName": arn_name(cluster_arn),
                "serviceArn": service_arn,
                "serviceName": arn_name(service_arn),
            })
            if len(rows) >= limit:
                break
    return rows


def probe_lambda(
    *,
    profile: str | None,
    region: str,
    functions: list[str],
    start_time: datetime,
    end_time: datetime,
    period: int,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for name in functions:
        dimensions = [{"Name": "FunctionName", "Value": name}]
        duration = metric_statistics(
            profile=profile,
            region=region,
            namespace="AWS/Lambda",
            metric_name="Duration",
            dimensions=dimensions,
            start_time=start_time,
            end_time=end_time,
            period=period,
            statistics_names=["Average", "Maximum"],
            extended_statistics=["p95", "p99"],
        )
        errors = metric_statistics(
            profile=profile,
            region=region,
            namespace="AWS/Lambda",
            metric_name="Errors",
            dimensions=dimensions,
            start_time=start_time,
            end_time=end_time,
            period=period,
            statistics_names=["Sum"],
        )
        throttles = metric_statistics(
            profile=profile,
            region=region,
            namespace="AWS/Lambda",
            metric_name="Throttles",
            dimensions=dimensions,
            start_time=start_time,
            end_time=end_time,
            period=period,
            statistics_names=["Sum"],
        )
        invocations = metric_statistics(
            profile=profile,
            region=region,
            namespace="AWS/Lambda",
            metric_name="Invocations",
            dimensions=dimensions,
            start_time=start_time,
            end_time=end_time,
            period=period,
            statistics_names=["Sum"],
        )
        rows.append({
            "functionName": name,
            "datapoints": len(duration),
            "durationP95MsMax": max_or_none(points(duration, "p95")),
            "durationP99MsMax": max_or_none(points(duration, "p99")),
            "durationAverageMsMax": max_or_none(points(duration, "Average")),
            "durationMaximumMsMax": max_or_none(points(duration, "Maximum")),
            "invocations": sum_or_zero(points(invocations, "Sum")),
            "errors": sum_or_zero(points(errors, "Sum")),
            "throttles": sum_or_zero(points(throttles, "Sum")),
        })
    return rows


def probe_ecs(
    *,
    profile: str | None,
    region: str,
    services: list[dict[str, str]],
    start_time: datetime,
    end_time: datetime,
    period: int,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for service in services:
        dimensions = [
            {"Name": "ClusterName", "Value": service["clusterName"]},
            {"Name": "ServiceName", "Value": service["serviceName"]},
        ]
        cpu = metric_statistics(
            profile=profile,
            region=region,
            namespace="AWS/ECS",
            metric_name="CPUUtilization",
            dimensions=dimensions,
            start_time=start_time,
            end_time=end_time,
            period=period,
            statistics_names=["Average", "Maximum"],
        )
        memory = metric_statistics(
            profile=profile,
            region=region,
            namespace="AWS/ECS",
            metric_name="MemoryUtilization",
            dimensions=dimensions,
            start_time=start_time,
            end_time=end_time,
            period=period,
            statistics_names=["Average", "Maximum"],
        )
        rows.append({
            **service,
            "cpuDatapoints": len(cpu),
            "memoryDatapoints": len(memory),
            "cpuAverageMax": max_or_none(points(cpu, "Average")),
            "cpuMaximumMax": max_or_none(points(cpu, "Maximum")),
            "memoryAverageMax": max_or_none(points(memory, "Average")),
            "memoryMaximumMax": max_or_none(points(memory, "Maximum")),
        })
    return rows


def ranked_findings(lambda_rows: list[dict[str, Any]], ecs_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    for row in lambda_rows:
        score = max([
            row.get("durationP95MsMax") or 0,
            row.get("durationP99MsMax") or 0,
            row.get("durationAverageMsMax") or 0,
            row.get("durationMaximumMsMax") or 0,
            (row.get("errors") or 0) * 1000,
            (row.get("throttles") or 0) * 1000,
        ])
        if score <= 0:
            continue
        findings.append({
            "kind": "lambda",
            "name": row["functionName"],
            "score": round(float(score), 3),
            "reason": "Lambda duration/errors/throttles signal",
            "metrics": row,
        })
    for row in ecs_rows:
        score = max([
            row.get("memoryMaximumMax") or 0,
            row.get("cpuMaximumMax") or 0,
        ])
        if score <= 0:
            continue
        findings.append({
            "kind": "ecs_service",
            "name": f"{row['clusterName']}/{row['serviceName']}",
            "score": round(float(score), 3),
            "reason": "ECS CPU/memory saturation signal",
            "metrics": row,
        })
    return sorted(findings, key=lambda item: item["score"], reverse=True)[:10]


def main() -> int:
    parser = argparse.ArgumentParser(description="Probe recent CloudWatch performance metrics")
    parser.add_argument("--profile")
    parser.add_argument("--region", required=True)
    parser.add_argument("--hours", type=float, default=6.0)
    parser.add_argument("--period", type=int, default=300)
    parser.add_argument("--max-functions", type=int, default=12)
    parser.add_argument("--max-services", type=int, default=24)
    parser.add_argument("--output-dir")
    args = parser.parse_args()

    end_time = datetime.now(timezone.utc)
    start_time = end_time - timedelta(hours=max(args.hours, 0.25))
    errors: list[str] = []
    try:
        functions = lambda_functions(args.profile, args.region, max(args.max_functions, 0))
    except AwsCliError as error:
        functions = []
        errors.append(f"lambda list-functions: {summarize_errors(error)}")
    try:
        services = ecs_services(args.profile, args.region, max(args.max_services, 0))
    except AwsCliError as error:
        services = []
        errors.append(f"ecs list services: {summarize_errors(error)}")

    try:
        lambda_rows = probe_lambda(
            profile=args.profile,
            region=args.region,
            functions=functions,
            start_time=start_time,
            end_time=end_time,
            period=args.period,
        )
        ecs_rows = probe_ecs(
            profile=args.profile,
            region=args.region,
            services=services,
            start_time=start_time,
            end_time=end_time,
            period=args.period,
        )
    except AwsCliError as error:
        emit_result(build_result("error", "Unable to collect CloudWatch metric data.", {}, errors=[*errors, summarize_errors(error)]))
        return 1

    findings = ranked_findings(lambda_rows, ecs_rows)
    data = {
        "region": args.region,
        "timeWindow": {
            "start": utc_iso(start_time),
            "end": utc_iso(end_time),
            "hours": args.hours,
            "periodSeconds": args.period,
        },
        "lambdaFunctionCount": len(functions),
        "ecsServiceCount": len(services),
        "lambda": lambda_rows,
        "ecsServices": ecs_rows,
        "rankedFindings": findings,
        "errors": errors,
    }
    artifacts = []
    artifact = write_json_artifact(
        args.output_dir,
        "aws_cloudwatch_metric_probe.json",
        data,
        label="CloudWatch metric probe",
        summary=f"Probed CloudWatch metrics for {len(functions)} Lambda function(s) and {len(services)} ECS service(s) in {args.region}.",
    )
    if artifact:
        artifacts.append(artifact)
    status = "warning" if errors else "ok"
    summary = (
        f"Probed CloudWatch metrics for {len(functions)} Lambda function(s) and "
        f"{len(services)} ECS service(s) in {args.region}; found {len(findings)} ranked signal(s)."
    )
    emit_result(build_result(status, summary, data, artifacts=artifacts, errors=errors))
    return 0 if status == "ok" else 2


if __name__ == "__main__":
    raise SystemExit(main())
