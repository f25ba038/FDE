"""画面。担当（顧客・営業・制作・経理・出荷）ごとに「自分の対応待ち」を表示する。

認証は未実装で、トップ画面で担当を選ぶ（社内検証用）。
"""
import os
import uuid
from datetime import date
from functools import wraps

from flask import (Blueprint, abort, current_app, flash, g, redirect, render_template,
                   request, send_file, session, url_for)

from . import services
from .db import get_db
from .services import WorkflowError
from .statement import build_statement, customer_columns, statement_rows

bp = Blueprint("main", __name__)

ROLES = {
    "customer": "顧客",
    "sales": "営業",
    "production": "制作",
    "accounting": "経理",
    "shipping": "出荷",
}
STAFF = ("sales", "production", "accounting", "shipping")
# 担当ごとの「対応待ち」になる状態
INBOX = {role: [s for s, (_, owner) in services.STATUSES.items() if owner == role] for role in ROLES}


def today():
    value = current_app.config.get("TODAY")
    return date.fromisoformat(value) if isinstance(value, str) else (value or date.today())


@bp.app_context_processor
def inject_globals():
    return {"ROLES": ROLES, "role": g.get("role"), "current_customer": g.get("customer")}


@bp.before_app_request
def load_role():
    g.role = session.get("role")
    g.customer = None
    if g.role == "customer":
        g.customer = get_db().execute(
            "SELECT * FROM customers WHERE id = ?", (session.get("customer_id"),)).fetchone()
        if g.customer is None:
            session.clear()
            g.role = None


def require_role(*roles):
    def decorator(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            if g.role not in roles:
                flash("この画面を開く権限がありません。担当を選び直してください。", "error")
                return redirect(url_for("main.home"))
            return view(*args, **kwargs)
        return wrapped
    return decorator


def load_job(job_id):
    try:
        job = services.get_job(get_db(), job_id)
    except WorkflowError:
        abort(404)
    if g.role == "customer" and job["customer_id"] != g.customer["id"]:
        abort(404)
    return job


def price_items():
    return get_db().execute("SELECT * FROM price_list ORDER BY id").fetchall()


def item_from_form(form):
    item = get_db().execute("SELECT * FROM price_list WHERE id = ?", (form.get("item"),)).fetchone()
    if item is None:
        raise WorkflowError("商品・用紙を選んでください")
    return item["product"], item["paper"]


# ---------------------------------------------------------------- 担当選択・一覧

@bp.route("/")
def home():
    db = get_db()
    customers = db.execute("SELECT * FROM customers ORDER BY id").fetchall()
    counts = {
        role: db.execute(
            f"SELECT COUNT(*) FROM jobs WHERE status IN ({','.join('?' * len(statuses))})", statuses
        ).fetchone()[0]
        for role, statuses in INBOX.items() if role != "customer"
    }
    return render_template("home.html", customers=customers, counts=counts)


@bp.post("/role")
def set_role():
    role = request.form.get("role")
    if role not in ROLES:
        abort(400)
    session.clear()
    session["role"] = role
    if role == "customer":
        session["customer_id"] = request.form.get("customer_id", type=int)
        return redirect(url_for("main.customer_home"))
    return redirect(url_for("main.inbox"))


@bp.route("/inbox")
@require_role(*STAFF)
def inbox():
    statuses = INBOX[g.role]
    jobs = get_db().execute(
        f"""SELECT j.*, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id
            WHERE j.status IN ({','.join('?' * len(statuses))}) ORDER BY COALESCE(j.due_date, j.desired_due)""",
        statuses,
    ).fetchall()
    return render_template("job_list.html", jobs=jobs, title=f"{ROLES[g.role]}の対応待ち", inbox=True)


@bp.route("/jobs")
@require_role(*STAFF)
def all_jobs():
    status = request.args.get("status")
    sql = "SELECT j.*, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id"
    params = []
    if status in services.STATUSES:
        sql += " WHERE j.status = ?"
        params.append(status)
    jobs = get_db().execute(sql + " ORDER BY j.id DESC", params).fetchall()
    return render_template("job_list.html", jobs=jobs, title="全案件", inbox=False,
                           statuses=services.STATUSES, current_status=status)


@bp.route("/customer")
@require_role("customer")
def customer_home():
    jobs = get_db().execute(
        "SELECT j.*, ? AS customer_name FROM jobs j WHERE customer_id = ? ORDER BY j.id DESC",
        (g.customer["name"], g.customer["id"]),
    ).fetchall()
    return render_template("customer_home.html", jobs=jobs, inbox_statuses=INBOX["customer"])


@bp.route("/customer/new", methods=["GET", "POST"])
@require_role("customer")
def new_request():
    if request.method == "POST":
        db = get_db()
        try:
            product, paper = item_from_form(request.form)
            job_id = services.create_request(
                db, g.customer["id"], product, paper, request.form.get("quantity"),
                request.form.get("desired_due"), request.form.get("note"), today())
        except WorkflowError as e:
            db.rollback()
            flash(str(e), "error")
        else:
            db.commit()
            flash("見積依頼を受け付けました。", "ok")
            return redirect(url_for("main.job_detail", job_id=job_id))
    return render_template("request_form.html", items=price_items(), today=today())


# ---------------------------------------------------------------- 案件詳細と操作

@bp.route("/jobs/<int:job_id>")
def job_detail(job_id):
    if g.role is None:
        return redirect(url_for("main.home"))
    db = get_db()
    job = load_job(job_id)
    q = services.quantities(db, job)
    outlook = None
    if job["status"] == "shortage":
        outlook = services.reprint_outlook(db, job, today())
    split_earliest = None
    if job["status"] == "split_negotiation" and q["shortfall"] > 0:
        rule = services.price_rule(db, job["product"], job["paper"])
        split_earliest, _ = services.earliest_delivery(db, rule["machine_id"], q["shortfall"], today())
    events = db.execute("SELECT * FROM events WHERE job_id = ? ORDER BY id", (job_id,)).fetchall()
    shipments = db.execute("SELECT * FROM shipments WHERE job_id = ? ORDER BY id", (job_id,)).fetchall()
    runs = db.execute("SELECT * FROM production_runs WHERE job_id = ? ORDER BY id", (job_id,)).fetchall()
    current_item = db.execute("SELECT id FROM price_list WHERE product = ? AND paper = ?",
                              (job["product"], job["paper"])).fetchone()
    return render_template(
        "job_detail.html", job=job, q=q, outlook=outlook, split_earliest=split_earliest,
        events=events, shipments=shipments, runs=runs, items=price_items(),
        current_item=current_item["id"] if current_item else None, today=today(),
    )


def _save_upload(job_id):
    file = request.files.get("data_file")
    if not file or not file.filename:
        return None, None
    ext = os.path.splitext(file.filename)[1].lower()[:10]
    stored = f"{services.job_no(job_id)}_{uuid.uuid4().hex[:8]}{ext}"
    file.save(os.path.join(current_app.config["UPLOAD_DIR"], stored))
    return stored, file.filename


def _order(db, job, f):
    stored, original = _save_upload(job["id"])
    try:
        product, paper = item_from_form(f)
        result = services.place_order(db, job["id"], product, paper, f.get("quantity"), f.get("due"),
                                      stored, original, today())
    except WorkflowError:
        if stored:
            os.remove(os.path.join(current_app.config["UPLOAD_DIR"], stored))
        raise
    if result == "requote":
        return "見積時と内容が異なるため、営業が金額・納期を再確認します。"
    return "発注を受け付けました。作業指示書を発行し、工程表に登録しました。"


def _change(db, job, f):
    product, paper = item_from_form(f)
    services.change_request(db, job["id"], product, paper, f.get("quantity"), f.get("desired_due"), today())
    return "条件を変更して再確認しました。"


# 操作名: (実行できる担当, 処理)。処理は完了メッセージを返す
ACTIONS = {
    "accept_due": ("customer", lambda db, job, f: services.accept_proposed_due(db, job["id"])
                   or "提案された納期で見積を進めます。"),
    "change_request": ("customer", _change),
    "decline": ("customer", lambda db, job, f: services.decline(db, job["id"], "customer", f.get("reason", ""))
                or "見積を終了しました。"),
    "submit_quote": ("sales", lambda db, job, f: services.submit_quote(
        db, job["id"], f.get("discount_percent"), f.get("discount_reason")) or "見積を処理しました。"),
    "approve": ("accounting", lambda db, job, f: services.approve(db, job["id"], f.get("comment", ""))
                or "承認し、見積書を発行しました。"),
    "reject": ("accounting", lambda db, job, f: services.reject(db, job["id"], f.get("comment", ""))
               or "営業へ差し戻しました。"),
    "order": ("customer", _order),
    "record_production": ("production", lambda db, job, f: services.record_production(
        db, job["id"], f.get("good_count"), f.get("note")) or "良品数を記録しました。"),
    "reprint": ("production", lambda db, job, f: services.reprint(db, job["id"], today())
                or "不足分の刷り直しを工程表に登録しました。"),
    "request_split": ("production", lambda db, job, f: services.request_split(db, job["id"])
                      or "営業に分納の調整を依頼しました。"),
    "agree_split": ("sales", lambda db, job, f: services.agree_split(db, job["id"], f.get("next_due"), today())
                    or "分納内容を登録しました。"),
    "ship": ("shipping", lambda db, job, f: services.ship(
        db, job["id"], f.get("quantity"), f.get("carrier"), f.get("tracking_no"), today())
             or "出荷を記録しました。営業に納品明細の送付を依頼しました。"),
    "send_statement": ("sales", lambda db, job, f: services.send_statement(db, job["id"])
                       or "納品明細を顧客に送付しました。"),
    "confirm_receipt": ("customer", lambda db, job, f: services.confirm_receipt(db, job["id"])
                        or "受領を確認しました。ありがとうございました。"),
}


@bp.post("/jobs/<int:job_id>/<action>")
def job_action(job_id, action):
    if action not in ACTIONS:
        abort(404)
    role, handler = ACTIONS[action]
    if g.role != role:
        flash(f"この操作は{ROLES[role]}担当のみ行えます。", "error")
        return redirect(url_for("main.job_detail", job_id=job_id))
    db = get_db()
    job = load_job(job_id)
    try:
        message = handler(db, job, request.form)
    except WorkflowError as e:
        db.rollback()
        flash(str(e), "error")
    else:
        db.commit()
        flash(message, "ok")
    return redirect(url_for("main.job_detail", job_id=job_id))


# ---------------------------------------------------------------- 帳票

@bp.route("/jobs/<int:job_id>/quote")
def quote_doc(job_id):
    if g.role is None:
        return redirect(url_for("main.home"))
    job = load_job(job_id)
    if not job["quote_version"]:
        abort(404)
    return render_template("print_quote.html", job=job)


@bp.route("/jobs/<int:job_id>/workorder")
@require_role(*STAFF)
def workorder_doc(job_id):
    db = get_db()
    job = load_job(job_id)
    if not job["ordered_at"]:
        abort(404)
    reservations = db.execute(
        """SELECT r.*, m.name AS machine_name FROM reservations r JOIN machines m ON m.id = r.machine_id
           WHERE r.job_id = ? ORDER BY r.work_date""", (job_id,)).fetchall()
    return render_template("print_workorder.html", job=job, reservations=reservations,
                           q=services.quantities(db, job))


@bp.route("/jobs/<int:job_id>/label")
@require_role("shipping")
def label_doc(job_id):
    job = load_job(job_id)
    customer = get_db().execute("SELECT * FROM customers WHERE id = ?", (job["customer_id"],)).fetchone()
    return render_template("print_label.html", job=job, customer=customer)


@bp.route("/jobs/<int:job_id>/statement.xlsx")
def statement_xlsx(job_id):
    if g.role is None:
        return redirect(url_for("main.home"))
    db = get_db()
    job = load_job(job_id)
    customer = db.execute("SELECT * FROM customers WHERE id = ?", (job["customer_id"],)).fetchone()
    if not statement_rows(db, job):
        abort(404)
    return send_file(build_statement(db, job, customer), as_attachment=True,
                     download_name=f"納品明細_{services.job_no(job_id)}.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@bp.route("/jobs/<int:job_id>/datafile")
@require_role(*STAFF)
def data_file(job_id):
    job = load_job(job_id)
    if not job["data_file"]:
        abort(404)
    return send_file(os.path.join(current_app.config["UPLOAD_DIR"], job["data_file"]),
                     as_attachment=True, download_name=job["data_file_name"] or job["data_file"])


# ---------------------------------------------------------------- マスタ

@bp.route("/schedule")
@require_role(*STAFF)
def schedule():
    db = get_db()
    days, day = [], today()
    for _ in range(15):
        day = services.next_business_day(day)
        days.append(day)
    machines = db.execute("SELECT * FROM machines ORDER BY id").fetchall()
    rows = db.execute(
        "SELECT r.machine_id, r.work_date, r.quantity, r.job_id FROM reservations r WHERE r.work_date BETWEEN ? AND ?",
        (days[0].isoformat(), days[-1].isoformat())).fetchall()
    cells = {}
    for r in rows:
        cell = cells.setdefault((r["machine_id"], r["work_date"]), {"total": 0, "jobs": set()})
        cell["total"] += r["quantity"]
        cell["jobs"].add(r["job_id"])
    return render_template("schedule.html", days=days, machines=machines, cells=cells)


@bp.route("/master")
@require_role(*STAFF)
def master():
    db = get_db()
    items = db.execute(
        "SELECT p.*, m.name AS machine_name FROM price_list p JOIN machines m ON m.id = p.machine_id ORDER BY p.id"
    ).fetchall()
    customers = db.execute("SELECT * FROM customers ORDER BY id").fetchall()
    return render_template("master.html", items=items,
                           customers=[(c, customer_columns(c)) for c in customers])
