const SCORE_RE = /^(\d{1,2})\s*-\s*(\d{1,2})$/;

export interface ParsedScore {
  a: number;
  b: number;
}

export function parseSingleScore(raw: string): ParsedScore | null {
  const match = raw.trim().match(SCORE_RE);
  if (!match) return null;
  return {
    a: Number.parseInt(match[1], 10),
    b: Number.parseInt(match[2], 10),
  };
}

export function isPoolRound(round: string): boolean {
  const normalized = round.trim().toLowerCase();
  return normalized === "pool" || normalized === "pools";
}

export function getMaxTouchesForRound(round: string, eventType: string): number {
  if (isPoolRound(round)) return 5;
  return eventType.trim().toUpperCase() === "Y10" ? 10 : 15;
}

export function validatePoolScore(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseSingleScore(trimmed);
  if (!parsed) {
    return 'Use "X-Y" format with a dash (e.g., 5-3).';
  }
  if (parsed.a > 5 || parsed.b > 5) {
    return "Pool scores cannot exceed 5 touches.";
  }
  if (parsed.a === parsed.b) {
    return "Pool bouts cannot end in a tie.";
  }
  return null;
}

export interface DeScoreErrors {
  p1: string | null;
  p2: string | null;
  p3: string | null;
  prio: string | null;
  summary: string | null;
}

export function validateDePeriodScores(
  p1Raw: string,
  p2Raw: string,
  p3Raw: string,
  eventType: string,
  checkFinalTie = false,
  prioRaw = ""
): DeScoreErrors {
  const maxTouches = getMaxTouchesForRound("DE", eventType);
  const errors: DeScoreErrors = { p1: null, p2: null, p3: null, prio: null, summary: null };

  const entries: Array<{
    key: "p1" | "p2" | "p3" | "prio";
    label: string;
    raw: string;
    parsed: ParsedScore | null;
  }> = [
    { key: "p1", label: "Period 1", raw: p1Raw.trim(), parsed: null },
    { key: "p2", label: "Period 2", raw: p2Raw.trim(), parsed: null },
    { key: "p3", label: "Period 3", raw: p3Raw.trim(), parsed: null },
    { key: "prio", label: "PRIO", raw: prioRaw.trim(), parsed: null },
  ];

  // 1. Validate format and max touch cap for each filled field
  for (const entry of entries) {
    if (!entry.raw) continue;
    const parsed = parseSingleScore(entry.raw);
    if (!parsed) {
      errors[entry.key] = 'Use "X-Y" format (e.g., 10-6).';
      continue;
    }
    if (parsed.a > maxTouches || parsed.b > maxTouches) {
      errors[entry.key] = `Max ${maxTouches} touches for ${eventType} DE.`;
      continue;
    }
    if (parsed.a === maxTouches && parsed.b === maxTouches) {
      errors[entry.key] = `Both fencers cannot reach ${maxTouches}.`;
      continue;
    }
    entry.parsed = parsed;
  }

  // 2. Validate progression across filled periods
  let prev: { key: "p1" | "p2" | "p3" | "prio"; label: string; parsed: ParsedScore } | null = null;
  for (const entry of entries) {
    if (!entry.parsed) continue;
    if (prev) {
      if (prev.parsed.a === maxTouches || prev.parsed.b === maxTouches) {
        if (!errors[entry.key]) {
          errors[entry.key] = `Bout already reached ${maxTouches} in ${prev.label}.`;
        }
      } else if (entry.parsed.a < prev.parsed.a || entry.parsed.b < prev.parsed.b) {
        if (!errors[entry.key]) {
          errors[entry.key] = `Cannot be lower than ${prev.label}.`;
        }
      } else if (entry.key === "prio") {
        const added =
          entry.parsed.a - prev.parsed.a + (entry.parsed.b - prev.parsed.b);
        if (added > 1) {
          if (!errors[entry.key]) {
            errors[entry.key] = "PRIO is sudden death (at most 1 touch).";
          }
        }
      }
    }
    prev = { key: entry.key, label: entry.label, parsed: entry.parsed };
  }

  // 3. Final score cannot end in a tie unless going to PRIO (allow tied P3 if PRIO is entered or before submit)
  const filledValid = entries.filter((e) => e.parsed !== null);
  const lastFilled = filledValid[filledValid.length - 1];
  if (lastFilled && lastFilled.parsed) {
    // Note: in PRIO, a bout can technically end tied on the clock with the priority holder winning,
    // so only flag a tie on P1/P2/P3 when it is the final submitted score.
    const shouldCheckTie =
      lastFilled.key !== "prio" && checkFinalTie && !prioRaw.trim();
    if (shouldCheckTie && lastFilled.parsed.a === lastFilled.parsed.b && !errors[lastFilled.key]) {
      errors[lastFilled.key] = "Final score tied — enter PRIO score or winner.";
    }
  }

  errors.summary = errors.p1 || errors.p2 || errors.p3 || errors.prio || null;
  return errors;
}

export function validateCombinedScoreString(
  raw: string,
  round: string,
  eventType: string
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (isPoolRound(round)) {
    return validatePoolScore(trimmed);
  }

  const maxTouches = getMaxTouchesForRound(round, eventType);
  const [mainPart, ...rest] = trimmed.split(";");
  const mainParsed = parseSingleScore(mainPart);
  if (!mainParsed) {
    return `Use "X-Y" format with a dash (e.g., 15-8 or 15-8; P1 5-3, P2 15-8).`;
  }
  if (mainParsed.a > maxTouches || mainParsed.b > maxTouches) {
    return `Scores for ${eventType} DE cannot exceed ${maxTouches} touches.`;
  }

  const periodsRaw = rest.join(";").trim();
  const hasPrio = /\bPRIO\b/i.test(periodsRaw);
  if (!hasPrio && mainParsed.a === mainParsed.b) {
    return "Final score cannot end in a tie.";
  }

  if (periodsRaw) {
    const segments = periodsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    let prev: ParsedScore | null = null;
    for (const seg of segments) {
      const m = seg.match(/^(?:(?:P[123]|PRIO)\s+)?(\d{1,2}\s*-\s*\d{1,2})$/i);
      if (!m) {
        return 'Period scores must use "P1 X-Y, P2 X-Y, PRIO X-Y" format.';
      }
      const p = parseSingleScore(m[1]);
      if (!p) {
        return 'Period scores must use "X-Y" format with a dash.';
      }
      if (p.a > maxTouches || p.b > maxTouches) {
        return `Period scores for ${eventType} DE cannot exceed ${maxTouches} touches.`;
      }
      if (prev && (p.a < prev.a || p.b < prev.b)) {
        return "Period scores cannot decrease from an earlier period.";
      }
      prev = p;
    }
  }

  return null;
}

export function normalizeScoreProgression(raw: string): string {
  const parts = raw
    .split(/[,;→>]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const normalized: string[] = [];
  for (const part of parts) {
    const parsed = parseSingleScore(part);
    if (!parsed) return raw.trim();
    if (normalized.length === 0 && parsed.a === 0 && parsed.b === 0) {
      continue;
    }
    normalized.push(`${parsed.a}-${parsed.b}`);
  }
  return normalized.join(", ");
}

export function validateScoreProgression(
  raw: string,
  round: string,
  eventType: string,
  expectedFinalScore?: string | null
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parts = trimmed
    .split(/[,;→>]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const maxTouches = getMaxTouchesForRound(round, eventType);
  let prev: ParsedScore = { a: 0, b: 0 };
  let stepCount = 0;

  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i];
    const parsed = parseSingleScore(token);
    if (!parsed) {
      return `Invalid score "${token}" — use comma-separated "X-Y" scores (e.g., 0-1, 0-2, 1-2).`;
    }
    // Allow optional leading 0-0
    if (i === 0 && parsed.a === 0 && parsed.b === 0) {
      continue;
    }
    if (parsed.a > maxTouches || parsed.b > maxTouches) {
      return `Score ${parsed.a}-${parsed.b} exceeds the ${maxTouches}-touch limit for ${
        isPoolRound(round) ? "Pool" : `${eventType} DE`
      }.`;
    }
    const da = parsed.a - prev.a;
    const db = parsed.b - prev.b;
    if (da < 0 || db < 0 || da + db !== 1) {
      return `Each touch must add 1 point (${prev.a}-${prev.b} → ${parsed.a}-${parsed.b} is invalid).`;
    }
    if (prev.a === maxTouches || prev.b === maxTouches) {
      return `Bout already reached ${maxTouches} at ${prev.a}-${prev.b}.`;
    }
    prev = parsed;
    stepCount += 1;
  }

  if (stepCount === 0) {
    return "Enter at least one scoring touch after 0-0.";
  }

  if (prev.a === prev.b) {
    return `Progression ends in a tie (${prev.a}-${prev.b}).`;
  }

  if (expectedFinalScore && expectedFinalScore.trim()) {
    const mainPart = expectedFinalScore.split(";")[0]?.trim() ?? "";
    const expected = parseSingleScore(mainPart);
    if (expected && (expected.a !== prev.a || expected.b !== prev.b)) {
      return `Progression ends at ${prev.a}-${prev.b}, which doesn't match the entered final score (${expected.a}-${expected.b}).`;
    }
  }

  return null;
}

export interface DeProgressionErrors {
  p1: string | null;
  p2: string | null;
  p3: string | null;
  prio: string | null;
  summary: string | null;
}

export function validateDePeriodProgressions(
  periods: Array<{ score: string; progression: string }>,
  eventType: string
): DeProgressionErrors {
  const maxTouches = getMaxTouchesForRound("DE", eventType);
  const errors: DeProgressionErrors = { p1: null, p2: null, p3: null, prio: null, summary: null };
  const keys = ["p1", "p2", "p3", "prio"] as const;
  const labels = ["P1", "P2", "P3", "PRIO"] as const;

  let runningPrev: ParsedScore = { a: 0, b: 0 };

  for (let idx = 0; idx < 4; idx += 1) {
    const key = keys[idx];
    const label = labels[idx];
    const scoreRaw = (periods[idx]?.score ?? "").trim();
    const progRaw = (periods[idx]?.progression ?? "").trim();
    const parsedEndScore = scoreRaw ? parseSingleScore(scoreRaw) : null;

    if (progRaw) {
      const tokens = progRaw
        .split(/[,;→>]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      let prev = { ...runningPrev };
      let periodSteps = 0;
      let err: string | null = null;

      for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        const parsed = parseSingleScore(token);
        if (!parsed) {
          err = `Invalid score "${token}" — use comma-separated "X-Y" scores.`;
          break;
        }
        // Allow optionally repeating the period's starting score as the first entry
        if (i === 0 && parsed.a === prev.a && parsed.b === prev.b) {
          continue;
        }
        if (parsed.a > maxTouches || parsed.b > maxTouches) {
          err = `Score ${parsed.a}-${parsed.b} exceeds ${maxTouches}-touch limit.`;
          break;
        }
        const da = parsed.a - prev.a;
        const db = parsed.b - prev.b;
        if (da < 0 || db < 0 || da + db !== 1) {
          err = `Each touch must add 1 point (${prev.a}-${prev.b} → ${parsed.a}-${parsed.b}).`;
          break;
        }
        if (prev.a === maxTouches || prev.b === maxTouches) {
          err = `Bout already reached ${maxTouches} at ${prev.a}-${prev.b}.`;
          break;
        }
        prev = parsed;
        periodSteps += 1;
        if (key === "prio" && periodSteps > 1) {
          err = "PRIO is sudden death (at most 1 scoring touch).";
          break;
        }
      }

      if (!err && periodSteps > 0 && parsedEndScore) {
        if (parsedEndScore.a !== prev.a || parsedEndScore.b !== prev.b) {
          err = `Ends at ${prev.a}-${prev.b}, doesn't match ${label} score (${parsedEndScore.a}-${parsedEndScore.b}).`;
        }
      }

      errors[key] = err;
      if (!err && periodSteps > 0) {
        runningPrev = prev;
      } else if (parsedEndScore) {
        runningPrev = parsedEndScore;
      }
    } else if (parsedEndScore) {
      runningPrev = parsedEndScore;
    }
  }

  errors.summary = errors.p1 || errors.p2 || errors.p3 || errors.prio || null;
  return errors;
}

export function buildDeProgressionString(
  p1Prog: string,
  p2Prog: string,
  p3Prog: string,
  prioProg = ""
): string {
  const parts: string[] = [];
  if (p1Prog.trim()) parts.push(`P1: ${normalizeScoreProgression(p1Prog)}`);
  if (p2Prog.trim()) parts.push(`P2: ${normalizeScoreProgression(p2Prog)}`);
  if (p3Prog.trim()) parts.push(`P3: ${normalizeScoreProgression(p3Prog)}`);
  if (prioProg.trim()) parts.push(`PRIO: ${normalizeScoreProgression(prioProg)}`);
  return parts.join(" | ");
}
