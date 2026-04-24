from __future__ import annotations

import unittest

from run import classify_severity, normalize_pattern, redact_message, summarize_events


class CloudWatchLogAnalysisTests(unittest.TestCase):
    def test_redacts_common_secret_shapes(self) -> None:
        message = "authorization=Bearer abc123 token=supersecret password=hunter2 user@example.com"

        redacted = redact_message(message)

        self.assertIn("authorization=<redacted>", redacted)
        self.assertIn("token=<redacted>", redacted)
        self.assertIn("password=<redacted>", redacted)
        self.assertIn("<email>", redacted)
        self.assertNotIn("supersecret", redacted)

    def test_normalizes_high_cardinality_values(self) -> None:
        first = "request 123 failed for 10.0.0.1 id=550e8400-e29b-41d4-a716-446655440000"
        second = "request 456 failed for 10.0.0.2 id=550e8400-e29b-41d4-a716-446655440111"

        self.assertEqual(normalize_pattern(first), normalize_pattern(second))

    def test_classifies_error_and_timeout_signals(self) -> None:
        self.assertEqual(classify_severity("Traceback: timeout while connecting"), "error")
        self.assertEqual(classify_severity("deadline exceeded contacting database"), "timeout")
        self.assertEqual(classify_severity("rate exceeded by upstream"), "throttle")

    def test_summarizes_counts_patterns_and_samples(self) -> None:
        events = [
            {
                "timestamp": 1710000000000,
                "logStreamName": "stream-a",
                "eventId": "1",
                "message": "ERROR request 123 returned status=500",
                "_region": "us-west-2",
                "_logGroupName": "/ecs/app",
            },
            {
                "timestamp": 1710000001000,
                "logStreamName": "stream-a",
                "eventId": "2",
                "message": "ERROR request 456 returned status=500",
                "_region": "us-west-2",
                "_logGroupName": "/ecs/app",
            },
            {
                "timestamp": 1710000300000,
                "logStreamName": "stream-b",
                "eventId": "3",
                "message": "INFO request completed status=200",
                "_region": "us-west-2",
                "_logGroupName": "/ecs/app",
            },
        ]

        summary = summarize_events(events, bucket_minutes=5, sample_limit=5, min_pattern_count=2)

        self.assertEqual(summary["totalEvents"], 3)
        self.assertEqual(summary["severityCounts"]["error"], 2)
        self.assertEqual(summary["httpStatusClassCounts"]["5xx"], 2)
        self.assertEqual(summary["eventsByLogGroup"]["/ecs/app"], 3)
        self.assertEqual(summary["topPatterns"][0]["count"], 2)
        self.assertEqual(len(summary["samples"]), 2)


if __name__ == "__main__":
    unittest.main()
