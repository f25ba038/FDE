"""納品明細.xlsx の自動生成（受注データと出荷データから作る。転記・照合は不要）。"""
import json
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from .db import STATEMENT_FIELDS
from .services import job_no


def customer_columns(customer):
    """顧客指定の [(項目キー, 見出し), ...]。未知のキーは無視する。"""
    columns = json.loads(customer["statement_columns"])
    return [(key, label or STATEMENT_FIELDS[key]) for key, label in columns if key in STATEMENT_FIELDS]


def statement_rows(db, job):
    """出荷1回につき1行。累計・残数は出荷順に積み上げる。"""
    shipments = db.execute(
        "SELECT * FROM shipments WHERE job_id = ? ORDER BY shipped_on, id", (job["id"],)
    ).fetchall()
    unit = job["quote_amount"] / job["quantity"] if job["quote_amount"] else 0
    rows, total = [], 0
    for s in shipments:
        total += s["quantity"]
        remaining = job["quantity"] - total
        rows.append({
            "job_no": job_no(job["id"]),
            "ordered_at": (job["ordered_at"] or "")[:10],
            "product": job["product"],
            "paper": job["paper"],
            "ordered_qty": job["quantity"],
            "shipped_on": s["shipped_on"],
            "shipped_qty": s["quantity"],
            "shipped_total": total,
            "remaining": remaining,
            "next_due": job["due_date"] if remaining > 0 else "",
            "carrier": s["carrier"] or "",
            "tracking_no": s["tracking_no"],
            "amount": round(unit * s["quantity"]),
        })
    return rows


def build_statement(db, job, customer):
    columns = customer_columns(customer)
    wb = Workbook()
    ws = wb.active
    ws.title = "納品明細"
    ws.append([label for _, label in columns])
    for cell in ws[1]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="DDEBF7")
        cell.alignment = Alignment(horizontal="center")
    for row in statement_rows(db, job):
        ws.append([row[key] for key, _ in columns])
    for idx, (key, label) in enumerate(columns, start=1):
        letter = ws.cell(row=1, column=idx).column_letter
        ws.column_dimensions[letter].width = max(10, len(label) * 2 + 4, 14 if key == "tracking_no" else 0)
    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf
