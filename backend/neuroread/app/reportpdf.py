"""Signed EEG report PDF (A4)."""
from __future__ import annotations

import io
from datetime import timezone
from zoneinfo import ZoneInfo

from reportlab.graphics.shapes import Drawing, Line, PolyLine, Rect, String
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from xml.sax.saxutils import escape

from .config import get_settings

NAVY = colors.HexColor("#0f2a43")
TEAL = colors.HexColor("#0f9488")
GREY = colors.HexColor("#5b6b7b")
LIGHT = colors.HexColor("#eef3f6")
RED = colors.HexColor("#c2410c")


def _p(text: str, style) -> Paragraph:
    return Paragraph(escape(text or "").replace("\n", "<br/>"), style)


def _timeline(ai: dict, width: float, height: float = 26 * mm) -> Drawing | None:
    tl = (ai or {}).get("timeline") or {}
    probs, starts = tl.get("probs") or [], tl.get("starts_s") or []
    if len(probs) < 2:
        return None
    d = Drawing(width, height)
    label_h = 9
    height = height - label_h  # plot area; the label sits above it
    d.add(Rect(0, 0, width, height, fillColor=LIGHT, strokeColor=None))
    total = starts[-1] + tl.get("win_s", 10)
    for e in ai.get("events", []):
        x0, x1 = e["start_s"] / total * width, e["end_s"] / total * width
        d.add(Rect(x0, 0, max(1.5, x1 - x0), height, fillColor=colors.HexColor("#fde2d3"), strokeColor=None))
    thr = (ai.get("thresholds") or {}).get("event")
    if thr:
        y = thr * (height - 4) + 2
        d.add(Line(0, y, width, y, strokeColor=RED, strokeWidth=0.4, strokeDashArray=[2, 2]))
    pts = []
    for s, p in zip(starts, probs):
        pts += [(s + tl.get("win_s", 10) / 2) / total * width, p * (height - 4) + 2]
    d.add(PolyLine(pts, strokeColor=TEAL, strokeWidth=0.8))
    d.add(String(0, height + 2.5, "AI seizure probability over the recording (shaded = flagged; dashed = threshold)",
                 fontSize=6.5, fillColor=GREY))
    return d


def _local(dt):
    """Stored times are UTC; reports show the clinic's local time (NEUROREAD_TIMEZONE, default India)."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(ZoneInfo(get_settings().timezone))


def render_pdf(st, report, signer, patient: dict) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm, topMargin=14 * mm,
                            bottomMargin=16 * mm, title=f"EEG report {st.code}", author="NeuroRead")
    ss = getSampleStyleSheet()
    body = ParagraphStyle("b", parent=ss["Normal"], fontName="Helvetica", fontSize=9.2, leading=12.5)
    small = ParagraphStyle("s", parent=body, fontSize=7.4, leading=9.5, textColor=GREY)
    h = ParagraphStyle("h", parent=body, fontName="Helvetica-Bold", fontSize=9.6, textColor=NAVY, spaceBefore=7, spaceAfter=2)
    title = ParagraphStyle("t", parent=body, fontName="Helvetica-Bold", fontSize=15, textColor=NAVY, leading=18)
    c = report.content
    W = A4[0] - 32 * mm
    story = []

    head = Table([[Paragraph("<b>NeuroRead</b> &nbsp;<font color='#5b6b7b' size='8'>tele-EEG reporting</font>", title),
                   _p(f"{st.clinic.name}\n{', '.join(x for x in [st.clinic.city, st.clinic.state] if x)}", small)]],
                 colWidths=[W * 0.6, W * 0.4])
    head.setStyle(TableStyle([("ALIGN", (1, 0), (1, 0), "RIGHT"), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                              ("LINEBELOW", (0, 0), (-1, 0), 1.2, TEAL), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    story += [head, Spacer(1, 5)]
    amended = f" (amended, version {report.version})" if report.version > 1 else ""
    story.append(Paragraph(f"<b>Electroencephalogram (EEG) report</b>{escape(amended)}",
                           ParagraphStyle("x", parent=body, fontSize=11.5, textColor=NAVY, spaceAfter=4)))

    rec_date = _local(st.created_at).strftime("%d %b %Y")
    age = patient.get("age_years")
    age_txt = "-" if age is None else (str(int(age)) if float(age).is_integer() else f"{age:.1f}")
    info = [
        ["Patient", patient.get("name") or "-", "Study ID", st.code],
        ["Age / sex", f"{age_txt} / {patient.get('sex') or '-'}",
         "Date", rec_date],
        ["Patient ID (MRN)", patient.get("mrn") or "-", "Duration", f"{round((st.duration_s or 0) / 60, 1)} min"],
        ["Referred for", (st.indication or "-")[:90], "Uploaded by", st.uploader.name],
    ]
    t = Table(info, colWidths=[W * 0.16, W * 0.40, W * 0.14, W * 0.30])
    t.setStyle(TableStyle([("FONT", (0, 0), (-1, -1), "Helvetica", 8.4), ("FONT", (0, 0), (0, -1), "Helvetica-Bold", 8.4),
                           ("FONT", (2, 0), (2, -1), "Helvetica-Bold", 8.4), ("TEXTCOLOR", (0, 0), (0, -1), GREY),
                           ("TEXTCOLOR", (2, 0), (2, -1), GREY), ("BACKGROUND", (0, 0), (-1, -1), LIGHT),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 3)]))
    story += [t, Spacer(1, 4)]

    def section(label, key):
        if (c.get(key) or "").strip():
            story.append(Paragraph(label, h))
            story.append(_p(c[key], body))

    section("Clinical history", "history")
    section("Technical description", "technical")
    section("Background activity", "background")
    section("Epileptiform abnormalities", "epileptiform")
    section("Seizures / events", "seizures")
    section("Other findings", "other")

    cls = (c.get("classification") or "").upper()
    col = "#0f9488" if cls == "NORMAL" else "#c2410c"
    imp = Table([[Paragraph(f"<font color='{col}'><b>{escape(cls)}</b></font>", body), _p(c.get("impression", ""), body)]],
                colWidths=[W * 0.16, W * 0.84])
    imp.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.8, NAVY), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                             ("BACKGROUND", (0, 0), (0, 0), LIGHT), ("TOPPADDING", (0, 0), (-1, -1), 5),
                             ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    story += [Paragraph("Impression", h), imp]
    section("Clinical correlation", "correlation")
    section("Recommendations", "recommendations")

    ai = st.ai or {}
    story.append(Paragraph("AI-assisted first read (decision support)", h))
    if ai and not ai.get("unavailable"):
        agree = {"agree": "Neurologist agrees with the AI flags", "partial": "Neurologist partially agrees with the AI flags",
                 "disagree": "Neurologist disagrees with the AI flags", "not_used": "AI output not used"}.get(c.get("ai_agreement"), "")
        m = ai.get("model") or {}
        story.append(_p(f"Priority assigned: {ai.get('priority')}. Segments flagged: {ai.get('n_events', 0)}. {agree}.", body))
        if c.get("ai_note"):
            story.append(_p(c["ai_note"], small))
        tl = _timeline(ai, W)
        if tl:
            story += [Spacer(1, 3), tl]
        story.append(_p(f"Model: {m.get('name')} v{m.get('version')} (backbone {m.get('backbone')}). "
                        "The AI does not make a diagnosis; this report reflects the signing neurologist's interpretation.", small))
    else:
        story.append(_p("AI first read not available for this study; read fully by the neurologist.", small))

    sl = _local(report.signed_at)
    signed = sl.strftime("%d %b %Y, %H:%M ") + (sl.tzname() or "")
    verify_url = f"{get_settings().public_url.rstrip('/')}/verify/{report.verify_code}"
    sig = Table([
        [_p(f"Electronically signed by\n{signer.name}" + (f", {signer.qualification}" if signer.qualification else ""), body),
         _p(f"Verification code: {report.verify_code}\nVerify at: {verify_url}", small)],
        [_p(f"Reg. no. {signer.registration_no}   |   {signed}", small),
         _p(f"Signature hash: {report.signature_hash[:32]}...", small)],
    ], colWidths=[W * 0.5, W * 0.5])
    sig.setStyle(TableStyle([("LINEABOVE", (0, 0), (-1, 0), 0.8, TEAL), ("TOPPADDING", (0, 0), (-1, -1), 4),
                             ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story += [Spacer(1, 8), KeepTogether([sig])]
    if report.amend_reason:
        story.append(_p(f"Amendment reason: {report.amend_reason}", small))

    def footer(canv, d):
        canv.saveState()
        canv.setFont("Helvetica", 6.8)
        canv.setFillColor(GREY)
        canv.drawString(16 * mm, 9 * mm, f"NeuroRead {st.code} v{report.version}  |  Confidential medical record  |  "
                                         "AI output is decision support; interpretation by the signing neurologist.")
        canv.drawRightString(A4[0] - 16 * mm, 9 * mm, f"Page {d.page}")
        canv.restoreState()

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()
