from __future__ import annotations

import unittest

from backend.schemas import (
    BoutAnalysisOutput,
    BoutPhase,
    ErrorType,
    HabitTag,
    StripZone,
    TouchAnalysisItem,
    TouchResult,
)
from backend.services.score_reconciler import (
    parse_score_checkpoints,
    parse_score_progression,
    reconcile_bout_analysis,
)


def _touch(
    period: int,
    timestamp: str,
    score_before: str | None,
    result: TouchResult,
) -> TouchAnalysisItem:
    return TouchAnalysisItem(
        period=period,
        timestamp=timestamp,
        score_before=score_before,
        strip_zone=StripZone.MIDDLE,
        phase=BoutPhase.OFF_THE_LINE,
        result=result,
        error_type=ErrorType.NONE if result == TouchResult.TOUCH_FOR else ErrorType.TACTICAL,
        habit_tag=HabitTag.NONE if result == TouchResult.TOUCH_FOR else HabitTag.PASSIVE_RETREAT,
        opp_tendency="middle_step_in",
        action_summary="Test touch summary.",
        needs_verification=False,
    )


def _analysis(touches: list[TouchAnalysisItem]) -> BoutAnalysisOutput:
    return BoutAnalysisOutput(
        bout_summary="Summary",
        what_worked=["Good"],
        tactical_mistakes=[],
        execution_errors=[],
        opponent_adjustments=[],
        for_next_time=["Keep pressure"],
        key_turning_points=[],
        touches=touches,
    )


class ScoreReconcilerTests(unittest.TestCase):
    def test_parse_score_checkpoints(self) -> None:
        final_pair, periods = parse_score_checkpoints("13-15; P1 2-4, P2 6-4, P3 13-15")
        self.assertEqual(final_pair, (13, 15))
        self.assertEqual(periods, {1: (2, 4), 2: (6, 4), 3: (13, 15)})

    def test_parse_score_progression_skips_initial_zero(self) -> None:
        prog = parse_score_progression("0-0, 0-1, 1-1, 1-2")
        self.assertEqual(prog, [(0, 1), (1, 1), (1, 2)])

    def test_period_boundary_reanchoring_stops_compounding(self) -> None:
        # P1 ground truth is 2-4, but Gemini missed 1 opponent touch (logged 2-3)
        # P2 first touch drifted to 2-3 instead of 2-4; reconciler should re-anchor P2 start to 2-4
        touches = [
            _touch(1, "00:10", "0-0", TouchResult.TOUCH_FOR),
            _touch(1, "00:20", "1-0", TouchResult.TOUCH_FOR),
            _touch(1, "00:30", "2-0", TouchResult.TOUCH_AGAINST),
            _touch(1, "00:40", "2-1", TouchResult.TOUCH_AGAINST),
            _touch(1, "00:50", "2-2", TouchResult.TOUCH_AGAINST),
            # P2 starts here with drifted score_before "2-3"
            _touch(2, "00:05", "2-3", TouchResult.TOUCH_FOR),
            _touch(2, "00:25", "3-3", TouchResult.TOUCH_FOR),
        ]
        result = reconcile_bout_analysis(
            _analysis(touches),
            {"final_score": "4-4; P1 2-4, P2 4-4"},
        )
        self.assertEqual(result.touches[5].score_before, "2-4")
        self.assertTrue(result.touches[5].needs_verification)
        # Subsequent P2 touch is also automatically corrected from 3-3 -> 3-4!
        self.assertEqual(result.touches[6].score_before, "3-4")
        self.assertFalse(result.touches[6].needs_verification)

    def test_preserves_explicit_camera_gap_jump(self) -> None:
        touches = [
            _touch(1, "00:10", "0-0", TouchResult.TOUCH_FOR),
            # Explicit jump 1-0 -> 1-1 (camera gap missed 1 opponent touch)
            _touch(1, "00:45", "1-1", TouchResult.TOUCH_FOR),
        ]
        result = reconcile_bout_analysis(_analysis(touches), {"final_score": "2-1"})
        self.assertEqual(result.touches[1].score_before, "1-1")
        self.assertFalse(result.touches[1].needs_verification)

    def test_exact_score_progression_aligns_and_flags_contradiction(self) -> None:
        touches = [
            _touch(1, "00:10", "0-0", TouchResult.TOUCH_AGAINST),
            _touch(1, "00:20", "0-1", TouchResult.TOUCH_AGAINST),  # Contradicts 1-1!
        ]
        result = reconcile_bout_analysis(
            _analysis(touches),
            {"final_score": "1-1", "score_progression": "0-1, 1-1"},
        )
        self.assertEqual(result.touches[0].score_before, "0-0")
        self.assertFalse(result.touches[0].needs_verification)
        self.assertEqual(result.touches[1].score_before, "0-1")
        self.assertTrue(result.touches[1].needs_verification)


if __name__ == "__main__":
    unittest.main()
