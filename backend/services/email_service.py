from __future__ import annotations

import base64
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from html import escape
from typing import Any

from backend.services.http_client import HttpTransportProtocol

GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"


def _format_enum(value: str) -> str:
    if not value or value == "none":
        return "None"
    return " ".join(part.capitalize() for part in value.replace("-", "_").split("_") if part)


def _split_score(raw: str | None) -> tuple[str, str]:
    cleaned = (raw or "").strip()
    if not cleaned:
        return "", ""
    if ";" not in cleaned:
        return cleaned, ""
    main, rest = cleaned.split(";", 1)
    periods = " · ".join(p.strip() for p in rest.split(",") if p.strip())
    return main.strip(), periods


def _render_bullets(items: list[str], *, bold_prefix: bool = False) -> str:
    if not items:
        return '<p style="margin:0;color:#64748b;font-size:13px;font-style:italic;">None noted.</p>'
    lis: list[str] = []
    for item in items:
        text = str(item)
        if bold_prefix and ":" in text:
            idx = text.index(":")
            if 0 < idx < 90:
                title = escape(text[:idx].strip())
                detail = escape(text[idx + 1 :].strip())
                lis.append(
                    f'<li style="margin:0 0 8px 0;line-height:1.5;color:#1e293b;">'
                    f'<strong style="color:#0f172a;">{title}:</strong> {detail}</li>'
                )
                continue
        lis.append(f'<li style="margin:0 0 6px 0;line-height:1.5;color:#1e293b;">{escape(text)}</li>')
    return f'<ul style="margin:0;padding-left:18px;font-size:14px;">{"".join(lis)}</ul>'


def render_bout_report_email(
    bout: dict[str, Any], *, app_name: str = "Kim Fencing Video Analyzer"
) -> tuple[str, str, str]:
    fencer = bout.get("fencer_name", "Fencer")
    opponent = bout.get("opponent_name", "Opponent")
    opp_hand = bout.get("opponent_handedness", "Right")
    fencer_side = bout.get("fencer_side", "Left")
    tournament = bout.get("tournament_event", "Tournament Bout")
    bout_date = bout.get("bout_date", "")
    outcome = bout.get("outcome")
    touches_for = bout.get("touches_for", 0)
    touches_against = bout.get("touches_against", 0)

    main_score, period_scores = _split_score(bout.get("final_score"))
    score_display = main_score or f"{touches_for}-{touches_against}"
    outcome_word = "WIN" if outcome == "W" else "LOSS" if outcome == "L" else ""
    outcome_bg = "#d1fae5" if outcome == "W" else "#ffe4e6"
    outcome_fg = "#065f46" if outcome == "W" else "#9f1239"

    subject = f"Bout Report: {fencer} vs. {opponent} ({tournament})"

    # Plain-text fallback
    plain_lines = [
        f"BOUT REPORT: {fencer} vs. {opponent} ({opp_hand}-Handed)",
        f"{tournament} | {bout_date} | {score_display} {outcome_word}".strip(),
    ]
    if period_scores:
        plain_lines.append(f"Periods: {period_scores}")
    plain_lines.extend(["", "EXECUTIVE SUMMARY:", bout.get("bout_summary", "")])
    if bout.get("for_next_time"):
        plain_lines.extend(["", "FOR NEXT TIME:"])
        plain_lines.extend(f"- {item}" for item in bout["for_next_time"])
    if bout.get("what_worked"):
        plain_lines.extend(["", "WHAT WORKED:"])
        plain_lines.extend(f"- {item}" for item in bout["what_worked"])
    if bout.get("opponent_adjustments"):
        plain_lines.extend(["", "OPPONENT MID-BOUT ADJUSTMENTS:"])
        plain_lines.extend(f"- {item}" for item in bout["opponent_adjustments"])
    if bout.get("tactical_mistakes"):
        plain_lines.extend(["", f"TACTICAL MISTAKES ({bout.get('tactical_touch_errors', 0)}):"])
        plain_lines.extend(f"- {item}" for item in bout["tactical_mistakes"])
    if bout.get("execution_errors"):
        plain_lines.extend(["", f"EXECUTION ERRORS ({bout.get('execution_touch_errors', 0)}):"])
        plain_lines.extend(f"- {item}" for item in bout["execution_errors"])
    plain_text = "\n".join(plain_lines)

    # Rich HTML email
    outcome_badge_html = (
        f'<span style="display:inline-block;background:{outcome_bg};color:{outcome_fg};'
        f'font-family:monospace;font-size:13px;font-weight:700;padding:5px 10px;border-radius:8px;margin-left:6px;">'
        f"{outcome_word}</span>"
        if outcome_word
        else ""
    )
    period_html = (
        f'<div style="font-family:monospace;font-size:12px;color:#64748b;margin-top:4px;">{escape(period_scores)}</div>'
        if period_scores
        else ""
    )
    for_next_time_html = (
        f"""
        <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:16px;margin-bottom:14px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0c4a6e;margin-bottom:8px;">
            For Next Time
          </div>
          {_render_bullets(bout.get("for_next_time") or [], bold_prefix=True)}
        </div>
        """
        if bout.get("for_next_time")
        else ""
    )

    touches = bout.get("touches") or []
    touch_rows_html = ""
    if touches:
        f_run = 0
        a_run = 0
        rows: list[str] = []
        for idx, t in enumerate(touches, start=1):
            is_for = t.get("result") == "touch_for"
            if is_for:
                f_run += 1
            else:
                a_run += 1
            badge_bg = "#d1fae5" if is_for else "#ffe4e6"
            badge_fg = "#065f46" if is_for else "#9f1239"
            badge_txt = "Scored" if is_for else "Received"
            period_num = int(t.get("period", 1) or 1)
            period_label = "PRIO" if period_num >= 4 else f"P{period_num}"
            rows.append(
                f'<tr>'
                f'<td style="padding:7px 8px;border-bottom:1px solid #f1f5f9;font-family:monospace;font-size:12px;color:#475569;white-space:nowrap;">'
                f'{period_label} {escape(str(t.get("timestamp", "")))}</td>'
                f'<td style="padding:7px 8px;border-bottom:1px solid #f1f5f9;font-family:monospace;font-size:12px;font-weight:700;color:#0f172a;white-space:nowrap;">'
                f'{f_run}-{a_run}</td>'
                f'<td style="padding:7px 8px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">'
                f'<span style="background:{badge_bg};color:{badge_fg};font-size:11px;font-weight:700;padding:2px 7px;border-radius:6px;">{badge_txt}</span></td>'
                f'<td style="padding:7px 8px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#1e293b;line-height:1.4;">'
                f'{escape(str(t.get("action_summary", "")))}</td>'
                f"</tr>"
            )
        touch_rows_html = f"""
        <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-top:14px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;margin-bottom:10px;">
            Touch-by-Touch Log ({len(touches)})
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
            {"".join(rows)}
          </table>
        </div>
        """

    html_body = f"""<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:660px;margin:0 auto;padding:24px 16px;">
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;">
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;border-bottom:1px solid #e2e8f0;padding-bottom:16px;">
        <tr>
          <td style="vertical-align:top;padding-bottom:14px;">
            <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#64748b;">
              {escape(tournament)} &middot; <span style="font-family:monospace;">{escape(bout_date)}</span>
            </div>
            <h1 style="margin:6px 0 4px 0;font-size:22px;line-height:1.2;color:#0f172a;">
              {escape(fencer)} vs. {escape(opponent)}
            </h1>
            <div style="font-size:12px;color:#64748b;">
              {(f"{escape(fencer)} on {escape(fencer_side)} &middot; " if fencer_side in ("Left", "Right") else "")}Opponent {escape(opp_hand)}-handed
            </div>
          </td>
          <td style="vertical-align:top;text-align:right;white-space:nowrap;padding-bottom:14px;">
            <div>
              <span style="display:inline-block;background:#f1f5f9;color:#0f172a;font-family:monospace;font-size:17px;font-weight:700;padding:5px 12px;border-radius:8px;">
                {escape(score_display)}
              </span>
              {outcome_badge_html}
            </div>
            {period_html}
          </td>
        </tr>
      </table>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:14px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#64748b;margin-bottom:6px;">
          Executive Summary
        </div>
        <p style="margin:0;font-size:14px;line-height:1.55;color:#1e293b;">
          {escape(bout.get("bout_summary", ""))}
        </p>
      </div>

      {for_next_time_html}

      <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:16px;margin-bottom:14px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#065f46;margin-bottom:8px;">
          What Worked
        </div>
        {_render_bullets(bout.get("what_worked") or [])}
      </div>

      <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:14px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;margin-bottom:8px;">
          Opponent Mid-Bout Adjustments
        </div>
        {_render_bullets(bout.get("opponent_adjustments") or [])}
      </div>

      <div style="background:#fff1f2;border:1px solid #fecdd3;border-radius:12px;padding:16px;margin-bottom:14px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#9f1239;margin-bottom:8px;">
          Tactical Mistakes ({bout.get("tactical_touch_errors", 0)} touch errors)
        </div>
        {_render_bullets(bout.get("tactical_mistakes") or [])}
      </div>

      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:16px;margin-bottom:4px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#92400e;margin-bottom:8px;">
          Execution Errors ({bout.get("execution_touch_errors", 0)} touch errors)
        </div>
        {_render_bullets(bout.get("execution_errors") or [])}
      </div>

      {touch_rows_html}
    </div>
    <p style="text-align:center;font-size:11px;color:#94a3b8;margin-top:14px;">
      Sent from {html.escape(app_name)}
    </p>
  </div>
</body>
</html>"""

    return subject, plain_text, html_body


def render_scouting_report_email(
    card: dict[str, Any], *, app_name: str = "Kim Fencing Video Analyzer"
) -> tuple[str, str, str]:
    opponent = card["opponent"]
    dossier = card.get("dossier")
    top_tendencies = card.get("top_tendencies") or []
    bouts = card.get("bouts") or []

    opp_name = opponent["name"]
    opp_hand = opponent["handedness"]
    fencer_name = (opponent.get("fencer_name") or "").strip()
    record_label = opponent.get("record_label", "0-0")
    bouts_count = opponent.get("bouts_count", len(bouts))

    fencer_suffix = f" — For {fencer_name}" if fencer_name else ""
    subject = f"Scouting Report: {opp_name} ({opp_hand}-Handed Foil){fencer_suffix}"

    # Plain-text fallback
    plain_lines = [
        f"SCOUTING REPORT: {opp_name} ({opp_hand}-Handed Foil){fencer_suffix}",
        f"H2H Record: {record_label} across {bouts_count} bout(s)",
        "",
    ]
    if dossier:
        plain_lines.extend(["PROFILE:", dossier.get("opponent_style_profile", ""), ""])
        plain_lines.append("REMATCH GAME PLAN:")
        for idx, cue in enumerate(dossier.get("rematch_game_plan") or [], start=1):
            plain_lines.append(
                f"{idx}. [{cue.get('strip_zone', '')}] {cue.get('cue_title', '')} — {cue.get('execution_detail', '')}"
            )
        plain_lines.extend(["", "WHAT WORKED PREVIOUSLY:"])
        plain_lines.extend(f"- {item}" for item in (dossier.get("what_has_worked") or []))
        plain_lines.extend(["", "TRAPS TO AVOID:"])
        plain_lines.extend(f"- {item}" for item in (dossier.get("traps_to_avoid") or []))
        plain_lines.extend(["", "HOW THEY ADJUSTED:", dossier.get("evolution_and_adjustments", "")])
    plain_text = "\n".join(plain_lines)

    # Rich HTML email
    cues_html = ""
    if dossier and dossier.get("rematch_game_plan"):
        cue_cards: list[str] = []
        for idx, cue in enumerate(dossier["rematch_game_plan"], start=1):
            cue_cards.append(
                f'<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:8px;">'
                f'<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:4px;"><tr>'
                f'<td style="font-size:14px;font-weight:700;color:#0f172a;">{idx}. {escape(str(cue.get("cue_title", "")))}</td>'
                f'<td style="text-align:right;white-space:nowrap;">'
                f'<span style="background:#e0f2fe;color:#0c4a6e;font-family:monospace;font-size:11px;font-weight:700;padding:2px 8px;border-radius:6px;">'
                f'{escape(str(cue.get("strip_zone", "")))}</span></td>'
                f"</tr></table>"
                f'<p style="margin:0;font-size:13px;line-height:1.45;color:#334155;">{escape(str(cue.get("execution_detail", "")))}</p>'
                f"</div>"
            )
        cues_html = f"""
        <div style="margin-bottom:16px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#0f172a;margin-bottom:8px;">
            Current Vulnerabilities &amp; Rematch Game Plan
          </div>
          {"".join(cue_cards)}
        </div>
        """

    tendencies_html = ""
    if top_tendencies:
        pills = "".join(
            f'<span style="display:inline-block;background:#f1f5f9;color:#334155;font-size:12px;font-weight:600;'
            f'padding:4px 10px;border-radius:999px;margin:0 6px 6px 0;">'
            f'{escape(_format_enum(str(t.get("tag", ""))))} &middot; {t.get("count", 0)}</span>'
            for t in top_tendencies
        )
        tendencies_html = f"""
        <div style="margin-bottom:16px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#64748b;margin-bottom:8px;">
            Recurring Opponent Tendencies
          </div>
          <div>{pills}</div>
        </div>
        """

    bouts_html = ""
    if bouts:
        bout_rows: list[str] = []
        for b in bouts:
            ms, _ = _split_score(b.get("final_score"))
            score_txt = ms or f"{b.get('touches_for', 0)}-{b.get('touches_against', 0)}"
            out = b.get("outcome")
            out_bg = "#d1fae5" if out == "W" else "#ffe4e6"
            out_fg = "#065f46" if out == "W" else "#9f1239"
            out_badge = (
                f'<span style="background:{out_bg};color:{out_fg};font-family:monospace;font-size:11px;font-weight:700;padding:2px 7px;border-radius:6px;margin-left:6px;">{out}</span>'
                if out
                else ""
            )
            bout_rows.append(
                f'<tr>'
                f'<td style="padding:8px 0;border-bottom:1px solid #f1f5f9;">'
                f'<div style="font-size:13px;font-weight:600;color:#0f172a;">{escape(str(b.get("tournament_event", "")))}</div>'
                f'<div style="font-size:12px;color:#64748b;">{escape(str(b.get("fencer_name", "")))} &middot; <span style="font-family:monospace;">{escape(str(b.get("bout_date", "")))}</span></div>'
                f"</td>"
                f'<td style="padding:8px 0;border-bottom:1px solid #f1f5f9;text-align:right;white-space:nowrap;">'
                f'<span style="font-family:monospace;font-size:12px;font-weight:700;color:#334155;">{escape(score_txt)}</span>{out_badge}'
                f"</td></tr>"
            )
        bouts_html = f"""
        <div style="border-top:1px solid #e2e8f0;padding-top:14px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#64748b;margin-bottom:6px;">
            Logged Bouts ({len(bouts)})
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
            {"".join(bout_rows)}
          </table>
        </div>
        """

    body_sections = ""
    if dossier:
        body_sections = f"""
        {cues_html}
        <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:16px;margin-bottom:14px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#065f46;margin-bottom:8px;">
            What Worked Previously
          </div>
          {_render_bullets(dossier.get("what_has_worked") or [])}
        </div>
        <div style="background:#fff1f2;border:1px solid #fecdd3;border-radius:12px;padding:16px;margin-bottom:14px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#9f1239;margin-bottom:8px;">
            Traps to Avoid
          </div>
          {_render_bullets(dossier.get("traps_to_avoid") or [])}
        </div>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:16px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;margin-bottom:6px;">
            How They Adjusted &amp; Trends
          </div>
          <p style="margin:0;font-size:14px;line-height:1.55;color:#1e293b;">
            {escape(str(dossier.get("evolution_and_adjustments", "")))}
          </p>
        </div>
        """

    profile_html = (
        f'<p style="margin:12px 0 0 0;font-size:14px;line-height:1.55;color:#334155;">'
        f'{escape(str(dossier.get("opponent_style_profile", "")))}</p>'
        if dossier
        else '<p style="margin:12px 0 0 0;font-size:13px;color:#64748b;font-style:italic;">No scouting report synthesized yet.</p>'
    )

    html_body = f"""<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:660px;margin:0 auto;padding:24px 16px;">
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;">
      <div style="border-bottom:1px solid #e2e8f0;padding-bottom:16px;margin-bottom:18px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          <tr>
            <td style="vertical-align:top;">
              <div>
                <span style="display:inline-block;background:#0f172a;color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;padding:3px 8px;border-radius:6px;">
                  {escape(opp_hand)}-Handed Foil
                </span>
                <span style="font-family:monospace;font-size:12px;color:#64748b;margin-left:8px;">
                  {bouts_count} bout(s) logged
                </span>
              </div>
              <h1 style="margin:8px 0 0 0;font-size:24px;line-height:1.2;color:#0f172a;">
                {escape(opp_name)}
              </h1>
            </td>
            <td style="vertical-align:top;text-align:right;white-space:nowrap;">
              <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#64748b;">
                Head-to-Head
              </div>
              <div style="font-family:monospace;font-size:24px;font-weight:800;color:#0f172a;margin-top:2px;">
                {escape(record_label)}
              </div>
            </td>
          </tr>
        </table>
        {profile_html}
      </div>

      {body_sections}
      {tendencies_html}
      {bouts_html}
    </div>
    <p style="text-align:center;font-size:11px;color:#94a3b8;margin-top:14px;">
      Sent from {html.escape(app_name)}
    </p>
  </div>
</body>
</html>"""

    return subject, plain_text, html_body


async def send_gmail_html(
    *,
    http_client: HttpTransportProtocol,
    access_token: str,
    to_email: str,
    subject: str,
    plain_text: str,
    html_body: str,
) -> None:
    msg = MIMEMultipart("alternative")
    msg["To"] = to_email
    msg["From"] = to_email
    msg["Subject"] = subject
    msg.attach(MIMEText(plain_text, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    raw_b64 = base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")
    resp = await http_client.request(
        "POST",
        GMAIL_SEND_URL,
        headers={"Authorization": f"Bearer {access_token}"},
        json_body={"raw": raw_b64},
        timeout=25.0,
    )
    if resp.status >= 400:
        body_text = resp.text
        if resp.status in (401, 403) and (
            "insufficient" in body_text.lower()
            or "scope" in body_text.lower()
            or "permission" in body_text.lower()
        ):
            raise PermissionError(
                "Please sign out and sign back in once to approve sending HTML reports via Gmail."
            )
        if resp.status == 403 and "gmail api has not been used" in body_text.lower():
            raise PermissionError(
                "Gmail API is not enabled yet in Google Cloud Console. Enable 'Gmail API' under APIs & Services."
            )
        raise RuntimeError(f"Gmail send failed ({resp.status}): {body_text[:300]}")
