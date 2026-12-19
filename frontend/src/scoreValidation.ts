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

export function getMaxTouchesForRound(round: string, eventType: string): number {
  if (round === "Pools") return 5;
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
  summary: string | null;
}

export function validateDePeriodScores(
  p1Raw: string,
  p2Raw: string,
  p3Raw: string,
  eventType: string,
  checkFinalTie = false
): DeScoreErrors {
  const maxTouches = getMaxTouchesForRound("DE", eventType);
  const errors: DeScoreErrors = { p1: null, p2: null, p3: null, summary: null };

  const entries: Array<{ key: "p1" | "p2" | "p3"; label: string; raw: string; parsed: ParsedScore | null }> = [
    { key: "p1", label: "Period 1", raw: p1Raw.trim(), parsed: null },
    { key: "p2", label: "Period 2", raw: p2Raw.trim(), parsed: null },
    { key: "p3", label: "Period 3", raw: p3Raw.trim(), parsed: null },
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
  let prev: { label: string; parsed: ParsedScore } | null = null;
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
      }
    }
    prev = { label: entry.label, parsed: entry.parsed };
  }

  // 3. Final score cannot end in a tie (always check P3 live, or last entered period on submit)
  const filledValid = entries.filter((e) => e.parsed !== null);
  const lastFilled = filledValid[filledValid.length - 1];
  if (lastFilled && lastFilled.parsed) {
    const shouldCheckTie = checkFinalTie || lastFilled.key === "p3";
    if (shouldCheckTie && lastFilled.parsed.a === lastFilled.parsed.b && !errors[lastFilled.key]) {
      errors[lastFilled.key] = "Final score cannot end in a tie.";
    }
  }

  errors.summary = errors.p1 || errors.p2 || errors.p3 || null;
  return errors;
}

export function validateCombinedScoreString(
  raw: string,
  round: string,
  eventType: string
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (round === "Pools") {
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
  if (mainParsed.a === mainParsed.b) {
    return "Final score cannot end in a tie.";
  }

  const periodsRaw = rest.join(";").trim();
  if (periodsRaw) {
    const segments = periodsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    let prev: ParsedScore | null = null;
    for (const seg of segments) {
      const m = seg.match(/^(?:P[123]\s+)?(\d{1,2}\s*-\s*\d{1,2})$/i);
      if (!m) {
        return 'Period scores must use "P1 X-Y, P2 X-Y" format.';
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
