from __future__ import annotations

import logging
import re
from typing import Any, Optional

from backend.schemas import BoutAnalysisOutput, TouchResult

logger = logging.getLogger(__name__)

_SCORE_PAIR_RE = re.compile(r"(\d+)\s*[-–:]\s*(\d+)")
_PERIOD_SCORE_RE = re.compile(
    r"\b(?:P([1-4])|PRIO(?:RITY)?)\s*[:=]?\s*(\d+)\s*[-–:]\s*(\d+)",
    re.IGNORECASE,
)


def _parse_score_pair(raw: Optional[str]) -> Optional[tuple[int, int]]:
    if not raw:
        return None
    m = _SCORE_PAIR_RE.search(raw)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def parse_score_checkpoints(
    final_score: Optional[str],
) -> tuple[Optional[tuple[int, int]], dict[int, tuple[int, int]]]:
    """Parse overall final score and cumulative per-period scores from final_score string.

    Examples:
      - "5-3" -> ((5, 3), {})
      - "13-15; P1 2-4, P2 6-4, P3 13-15" -> ((13, 15), {1: (2, 4), 2: (6, 4), 3: (13, 15)})
      - "15-14; P1 5-4 · P2 10-9 · P3 14-14 · PRIO 15-14"
    """
    raw = (final_score or "").strip()
    if not raw:
        return None, {}

    head = raw.split(";", 1)[0]
    final_pair = _parse_score_pair(head) or _parse_score_pair(raw)

    raw_periods: dict[int, tuple[int, int]] = {}
    for m in _PERIOD_SCORE_RE.finditer(raw):
        p_num = int(m.group(1)) if m.group(1) else 4
        raw_periods[p_num] = (int(m.group(2)), int(m.group(3)))

    # Keep only monotonically non-decreasing cumulative period scores
    period_ends: dict[int, tuple[int, int]] = {}
    prev_f, prev_a = 0, 0
    for p in sorted(raw_periods):
        pf, pa = raw_periods[p]
        if pf >= prev_f and pa >= prev_a:
            period_ends[p] = (pf, pa)
            prev_f, prev_a = pf, pa

    return final_pair, period_ends


def parse_score_progression(score_progression: Optional[str]) -> list[tuple[int, int]]:
    """Extract ordered post-touch (for, against) score pairs from user-logged score progression."""
    raw = (score_progression or "").strip()
    if not raw:
        return []
    pairs: list[tuple[int, int]] = []
    for m in _SCORE_PAIR_RE.finditer(raw):
        pair = (int(m.group(1)), int(m.group(2)))
        if not pairs and pair == (0, 0):
            continue
        pairs.append(pair)
    return pairs


def reconcile_bout_analysis(
    analysis: BoutAnalysisOutput,
    metadata: dict[str, Any],
) -> BoutAnalysisOutput:
    """Deterministically re-anchor touch score_before checkpoints against ground-truth scores.

    Prevents a single missed or unfilmed touch from compounding across later touches or periods:
      1. If user provided a touch-by-touch score_progression matching the touch count, align
         each touch's score_before to it and flag any result contradiction for verification.
      2. At every period boundary (P1 -> P2, P2 -> P3, P3 -> PRIO), re-anchor the first touch
         of the new period to the ground-truth end score of the previous period if a touch was
         missed in the earlier period.
      3. Preserve any explicit forward score_before jumps emitted by Gemini (camera gaps) and
         fill any blank score_before entries from the running score.
    """
    touches = analysis.touches
    if not touches:
        return analysis

    final_pair, period_ends = parse_score_checkpoints(metadata.get("final_score"))
    prog_pairs = parse_score_progression(metadata.get("score_progression"))

    # 1. Exact-length user score_progression alignment
    if prog_pairs and len(prog_pairs) == len(touches):
        prev_f, prev_a = 0, 0
        for touch, (pf, pa) in zip(touches, prog_pairs):
            touch.score_before = f"{prev_f}-{prev_a}"
            df = pf - prev_f
            da = pa - prev_a
            if df == 1 and da == 0 and touch.result != TouchResult.TOUCH_FOR:
                touch.needs_verification = True
            elif da == 1 and df == 0 and touch.result != TouchResult.TOUCH_AGAINST:
                touch.needs_verification = True
            prev_f, prev_a = pf, pa
        return analysis

    # 2. Per-period checkpoint re-anchoring + explicit gap preservation
    cur_f, cur_a = 0, 0
    prev_period: Optional[int] = None
    flagged_any_gap = False

    for touch in touches:
        # Re-anchor at period transitions using ground-truth period-end scores
        if prev_period is not None and touch.period > prev_period:
            # Find the latest known period checkpoint strictly before touch.period
            anchor_pair: Optional[tuple[int, int]] = None
            for p_chk in range(touch.period - 1, 0, -1):
                if p_chk in period_ends:
                    anchor_pair = period_ends[p_chk]
                    break
            if anchor_pair is not None:
                anc_f, anc_a = anchor_pair
                parsed_sb = _parse_score_pair(touch.score_before)
                # Only jump forward if running score is behind the period checkpoint
                if anc_f >= cur_f and anc_a >= cur_a and (anc_f > cur_f or anc_a > cur_a):
                    if not parsed_sb or parsed_sb[0] < anc_f or parsed_sb[1] < anc_a:
                        logger.info(
                            "Re-anchoring P%d start score_before from %d-%d to ground-truth %d-%d",
                            touch.period,
                            cur_f,
                            cur_a,
                            anc_f,
                            anc_a,
                        )
                        touch.score_before = f"{anc_f}-{anc_a}"
                        touch.needs_verification = True
                        flagged_any_gap = True
                    cur_f, cur_a = anc_f, anc_a

        parsed_sb = _parse_score_pair(touch.score_before)
        if parsed_sb is not None:
            sb_f, sb_a = parsed_sb
            if sb_f >= cur_f and sb_a >= cur_a and (sb_f > cur_f or sb_a > cur_a):
                # Explicit forward gap (e.g., camera cut missed 1 touch) — honor it!
                cur_f, cur_a = sb_f, sb_a
                flagged_any_gap = True
            elif sb_f != cur_f or sb_a != cur_a:
                # Stale/drifted score_before behind our re-anchored running score — fix it
                touch.score_before = f"{cur_f}-{cur_a}"
        else:
            touch.score_before = f"{cur_f}-{cur_a}"

        if touch.result == TouchResult.TOUCH_FOR:
            cur_f += 1
        else:
            cur_a += 1

        prev_period = touch.period

    # 3. Check final cumulative score against ground-truth final_score
    if final_pair is not None and (cur_f, cur_a) != final_pair:
        logger.info(
            "Bout analysis ended at %d-%d vs ground-truth final_score %d-%d",
            cur_f,
            cur_a,
            final_pair[0],
            final_pair[1],
        )
        if not flagged_any_gap:
            touches[-1].needs_verification = True

    return analysis
