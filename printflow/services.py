"""業務ロジック: 見積・納期判定・値引き承認・受注・生産・分納・出荷・納品明細の状態遷移。

画面(views)からは必ずこのモジュールの関数を通して案件を更新する。
ここの関数は commit しないので、呼び出し側がまとめて commit / rollback する。

旧フローとの対応:
  見積依頼メール → create_request（受付台帳への手入力が不要）
  チャットでの納期確認 + 工程表.xlsx → earliest_delivery による自動判定
  見積書.xlsx + 単価表.xlsx → calc_list_price による自動計算
  値引き承認メール → submit_quote / approve / reject
  受注台帳.xlsx・作業指示書.xlsx への転記 → place_order（同じ案件データをそのまま使う）
  紙の指示書への良品数手書き → record_production
  出荷台帳.xlsx への手入力 → ship
  納品明細.xlsx への転記 → statement.build_statement（自動生成）
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

# この割合を超える値引きは経理の承認が必要
APPROVAL_THRESHOLD = 0.05
MAX_DISCOUNT = 0.5
# 印刷完了から納品までに見込む営業日数
SHIPPING_LEAD_DAYS = 1
# 生産枠を探す最大営業日数
PLANNING_HORIZON_DAYS = 250

# 状態: (表示名, 次に対応する担当)
STATUSES = {
    "date_proposed": ("別の納期を提案中", "customer"),
    "pricing": ("見積作成中", "sales"),
    "approval": ("値引き承認待ち", "accounting"),
    "quoted": ("見積回答済み", "customer"),
    "in_production": ("印刷・加工中", "production"),
    "shortage": ("良品不足", "production"),
    "split_negotiation": ("分納調整中", "sales"),
    "ready_to_ship": ("出荷待ち", "shipping"),
    "statement": ("納品明細の送付待ち", "sales"),
    "delivered": ("納品済み（受領確認待ち）", "customer"),
    "completed": ("完了", None),
    "closed": ("見積終了", None),
}


class WorkflowError(Exception):
    """業務ルール上その操作ができないときに送出する。メッセージは画面にそのまま出す。"""


# ---------------------------------------------------------------- 共通

def _now():
    return datetime.now().isoformat(timespec="seconds")


def status_label(status):
    return STATUSES.get(status, (status, None))[0]


def status_owner(status):
    return STATUSES.get(status, (None, None))[1]


def job_no(job_id):
    return f"J{job_id:05d}"


def parse_date(value):
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise WorkflowError(f"日付の形式が正しくありません: {value}") from None


def parse_int(value, label, minimum=0):
    try:
        number = int(str(value).strip())
    except ValueError:
        raise WorkflowError(f"{label}は整数で入力してください") from None
    if number < minimum:
        raise WorkflowError(f"{label}は{minimum}以上で入力してください")
    return number


def next_business_day(day):
    day += timedelta(days=1)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return day


def add_business_days(day, count):
    for _ in range(count):
        day = next_business_day(day)
    return day


def log_event(db, job_id, role, action, detail=""):
    db.execute(
        "INSERT INTO events (job_id, at, role, action, detail) VALUES (?, ?, ?, ?, ?)",
        (job_id, _now(), role, action, detail),
    )


def get_job(db, job_id):
    row = db.execute(
        "SELECT j.*, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.id = ?",
        (job_id,),
    ).fetchone()
    if row is None:
        raise WorkflowError("案件が見つかりません")
    return row


def _require_status(job, *statuses):
    if job["status"] not in statuses:
        raise WorkflowError(f"現在の状態（{status_label(job['status'])}）ではこの操作はできません")


def _update(db, job_id, **fields):
    fields["updated_at"] = _now()
    assignments = ", ".join(f"{name} = ?" for name in fields)
    db.execute(f"UPDATE jobs SET {assignments} WHERE id = ?", (*fields.values(), job_id))


# ---------------------------------------------------------------- 金額

def price_rule(db, product, paper):
    rule = db.execute(
        "SELECT * FROM price_list WHERE product = ? AND paper = ?", (product, paper)
    ).fetchone()
    if rule is None:
        raise WorkflowError(f"単価表に「{product}／{paper}」がありません")
    return rule


def calc_list_price(rule, quantity):
    return int(round(rule["setup_fee"] + rule["unit_price"] * quantity))


def apply_discount(list_price, rate):
    return int(round(list_price * (1 - rate)))


# ---------------------------------------------------------------- 工程表

def reserved_quantity(db, machine_id, day):
    return db.execute(
        "SELECT COALESCE(SUM(quantity), 0) FROM reservations WHERE machine_id = ? AND work_date = ?",
        (machine_id, day.isoformat()),
    ).fetchone()[0]


def plan_production(db, machine_id, quantity, today):
    """翌営業日から空き枠に詰めて生産計画 [(日付, 数量), ...] を作る。"""
    machine = db.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
    plan, left, day = [], quantity, today
    for _ in range(PLANNING_HORIZON_DAYS):
        if left <= 0:
            break
        day = next_business_day(day)
        free = machine["daily_capacity"] - reserved_quantity(db, machine_id, day)
        if free > 0:
            take = min(free, left)
            plan.append((day, take))
            left -= take
    if left > 0:
        raise WorkflowError(f"{machine['name']}の生産枠が計画期間内に確保できません")
    return plan


def earliest_delivery(db, machine_id, quantity, today):
    """最短納品日と、そのときの生産計画を返す。"""
    plan = plan_production(db, machine_id, quantity, today)
    return add_business_days(plan[-1][0], SHIPPING_LEAD_DAYS), plan


def _reserve(db, job_id, machine_id, plan):
    db.executemany(
        "INSERT INTO reservations (job_id, machine_id, work_date, quantity) VALUES (?, ?, ?, ?)",
        [(job_id, machine_id, day.isoformat(), qty) for day, qty in plan],
    )


# ---------------------------------------------------------------- 数量

def quantities(db, job):
    good = db.execute(
        "SELECT COALESCE(SUM(good_count), 0) FROM production_runs WHERE job_id = ?", (job["id"],)
    ).fetchone()[0]
    shipped = db.execute(
        "SELECT COALESCE(SUM(quantity), 0) FROM shipments WHERE job_id = ?", (job["id"],)
    ).fetchone()[0]
    remaining = job["quantity"] - shipped
    available = good - shipped
    return {
        "ordered": job["quantity"],
        "good": good,
        "shipped": shipped,
        "remaining": remaining,
        "available": available,
        "shortfall": max(0, remaining - available),
    }


# ---------------------------------------------------------------- 見積依頼〜見積回答

def _validate_spec(db, product, paper, quantity, desired_due, today):
    quantity = parse_int(quantity, "部数", minimum=1)
    due = parse_date(desired_due)
    if due <= today:
        raise WorkflowError("希望納期は明日以降の日付を指定してください")
    price_rule(db, product, paper)
    return quantity, due


def _evaluate(db, job_id, today, reason):
    """工程表の空きから納期を判定し、単価表で定価を計算する。"""
    job = get_job(db, job_id)
    rule = price_rule(db, job["product"], job["paper"])
    earliest, _ = earliest_delivery(db, rule["machine_id"], job["quantity"], today)
    desired = parse_date(job["desired_due"])
    common = dict(
        list_price=calc_list_price(rule, job["quantity"]),
        discount_rate=0,
        discount_reason=None,
        quote_amount=None,
        approval_comment=None,
    )
    if earliest <= desired:
        _update(db, job_id, status="pricing", due_date=desired.isoformat(), proposed_due=None, **common)
        log_event(db, job_id, "system", "納期確認", f"{reason}: 希望納期 {desired} に間に合います（最短 {earliest}）")
    else:
        _update(db, job_id, status="date_proposed", due_date=None, proposed_due=earliest.isoformat(), **common)
        log_event(db, job_id, "system", "納期確認",
                  f"{reason}: 希望納期 {desired} に間に合いません。{earliest} を提案します")


def create_request(db, customer_id, product, paper, quantity, desired_due, note, today):
    """顧客の見積依頼を登録し、納期と定価を自動判定する。"""
    quantity, due = _validate_spec(db, product, paper, quantity, desired_due, today)
    now = _now()
    cur = db.execute(
        """INSERT INTO jobs (customer_id, product, paper, quantity, desired_due, status, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pricing', ?, ?, ?)""",
        (customer_id, product, paper, quantity, due.isoformat(), note or None, now, now),
    )
    job_id = cur.lastrowid
    log_event(db, job_id, "customer", "見積依頼", f"{product}／{paper}／{quantity:,}部／希望納期 {due}")
    _evaluate(db, job_id, today, "見積依頼")
    return job_id


def accept_proposed_due(db, job_id):
    job = get_job(db, job_id)
    _require_status(job, "date_proposed")
    _update(db, job_id, status="pricing", due_date=job["proposed_due"], proposed_due=None)
    log_event(db, job_id, "customer", "提案納期で進める", f"納期 {job['proposed_due']}")


def change_request(db, job_id, product, paper, quantity, desired_due, today):
    """提案納期を受けて顧客が条件を変更した。再度判定する。"""
    job = get_job(db, job_id)
    _require_status(job, "date_proposed")
    quantity, due = _validate_spec(db, product, paper, quantity, desired_due, today)
    _update(db, job_id, product=product, paper=paper, quantity=quantity, desired_due=due.isoformat())
    log_event(db, job_id, "customer", "条件変更", f"{product}／{paper}／{quantity:,}部／希望納期 {due}")
    _evaluate(db, job_id, today, "条件変更")


def decline(db, job_id, role, reason=""):
    job = get_job(db, job_id)
    _require_status(job, "date_proposed", "quoted")
    _update(db, job_id, status="closed")
    log_event(db, job_id, role, "見積終了", reason)


def _issue_quote(db, job, role, amount):
    _update(db, job["id"], status="quoted", quote_amount=amount,
            quote_version=job["quote_version"] + 1, quoted_at=_now())
    log_event(db, job["id"], role, "見積書を発行",
              f"第{job['quote_version'] + 1}版 {amount:,}円（納期 {job['due_date']}）")


def submit_quote(db, job_id, discount_percent, reason):
    """営業が値引きを決めて見積を出す。しきい値を超える値引きは経理承認へ回す。"""
    job = get_job(db, job_id)
    _require_status(job, "pricing")
    try:
        rate = float(str(discount_percent or "0").strip()) / 100
    except ValueError:
        raise WorkflowError("値引き率は数値で入力してください") from None
    if not 0 <= rate <= MAX_DISCOUNT:
        raise WorkflowError(f"値引き率は0〜{MAX_DISCOUNT:.0%}で入力してください")
    reason = (reason or "").strip()
    amount = apply_discount(job["list_price"], rate)
    if rate > APPROVAL_THRESHOLD:
        if not reason:
            raise WorkflowError(f"{APPROVAL_THRESHOLD:.0%}を超える値引きには理由が必要です")
        _update(db, job_id, status="approval", discount_rate=rate, discount_reason=reason,
                quote_amount=amount, approval_comment=None)
        log_event(db, job_id, "sales", "値引き承認を依頼", f"{rate:.1%} 引き {amount:,}円：{reason}")
    else:
        _update(db, job_id, discount_rate=rate, discount_reason=reason or None)
        _issue_quote(db, get_job(db, job_id), "sales", amount)


def approve(db, job_id, comment=""):
    job = get_job(db, job_id)
    _require_status(job, "approval")
    _update(db, job_id, approval_comment=comment or None)
    log_event(db, job_id, "accounting", "値引きを承認", comment)
    _issue_quote(db, get_job(db, job_id), "accounting", job["quote_amount"])


def reject(db, job_id, comment):
    job = get_job(db, job_id)
    _require_status(job, "approval")
    if not (comment or "").strip():
        raise WorkflowError("差し戻しの理由を入力してください")
    _update(db, job_id, status="pricing", approval_comment=comment.strip())
    log_event(db, job_id, "accounting", "値引きを差し戻し", comment.strip())


# ---------------------------------------------------------------- 受注

def place_order(db, job_id, product, paper, quantity, due, data_file, data_file_name, today):
    """顧客の発注。見積時と同じなら受注確定、違えば再見積に戻す。

    戻り値: "ordered"（受注確定）または "requote"（再見積）
    """
    job = get_job(db, job_id)
    _require_status(job, "quoted")
    quantity, due = _validate_spec(db, product, paper, quantity, due, today)
    if data_file:
        _update(db, job_id, data_file=data_file, data_file_name=data_file_name)
    elif not job["data_file"]:
        raise WorkflowError("入稿データを添付してください")

    same = (product, paper, quantity, due.isoformat()) == (
        job["product"], job["paper"], job["quantity"], job["due_date"])
    if not same:
        _update(db, job_id, product=product, paper=paper, quantity=quantity,
                desired_due=due.isoformat(), requote=1)
        log_event(db, job_id, "customer", "発注（見積から変更あり）",
                  f"{product}／{paper}／{quantity:,}部／納期 {due}")
        _evaluate(db, job_id, today, "発注内容の変更")
        return "requote"
    return _confirm_order(db, get_job(db, job_id), today)


def _confirm_order(db, job, today):
    rule = price_rule(db, job["product"], job["paper"])
    earliest, plan = earliest_delivery(db, rule["machine_id"], job["quantity"], today)
    if earliest > parse_date(job["due_date"]):
        # 見積後に工程が埋まった場合は、受注せずに納期を再提案する
        _update(db, job["id"], desired_due=job["due_date"], requote=1)
        log_event(db, job["id"], "system", "受注保留", "見積後に工程表の空きが減ったため納期を再確認します")
        _evaluate(db, job["id"], today, "受注時の再確認")
        return "requote"
    _reserve(db, job["id"], rule["machine_id"], plan)
    _update(db, job["id"], status="in_production", ordered_at=_now(), requote=0)
    log_event(db, job["id"], "customer", "発注", f"{job['quantity']:,}部／{job['quote_amount']:,}円")
    log_event(db, job["id"], "system", "受注確定・作業指示書発行",
              f"工程表に登録 {plan[0][0]}〜{plan[-1][0]}（{len(plan)}日）")
    return "ordered"


# ---------------------------------------------------------------- 生産

def record_production(db, job_id, good_count, note=""):
    job = get_job(db, job_id)
    _require_status(job, "in_production")
    good_count = parse_int(good_count, "良品数")
    db.execute(
        "INSERT INTO production_runs (job_id, good_count, note, recorded_at) VALUES (?, ?, ?, ?)",
        (job_id, good_count, note or None, _now()),
    )
    q = quantities(db, job)
    log_event(db, job_id, "production", "良品数を記録", f"{good_count:,}部（出荷可能 {q['available']:,}部）")
    if q["available"] >= q["remaining"]:
        _update(db, job_id, status="ready_to_ship", ship_qty=q["remaining"])
    else:
        _update(db, job_id, status="shortage")
        log_event(db, job_id, "system", "良品不足", f"不足 {q['shortfall']:,}部")


def reprint_outlook(db, job, today):
    """不足分を刷り直した場合の最短納品日と、納期に間に合うか。"""
    q = quantities(db, job)
    if q["shortfall"] <= 0:
        return None
    rule = price_rule(db, job["product"], job["paper"])
    earliest, plan = earliest_delivery(db, rule["machine_id"], q["shortfall"], today)
    return {"earliest": earliest, "plan": plan, "shortfall": q["shortfall"],
            "in_time": earliest <= parse_date(job["due_date"])}


def reprint(db, job_id, today):
    job = get_job(db, job_id)
    _require_status(job, "shortage")
    outlook = reprint_outlook(db, job, today)
    if not outlook["in_time"]:
        raise WorkflowError("納期までに刷り直せません。営業に分納の調整を依頼してください")
    rule = price_rule(db, job["product"], job["paper"])
    _reserve(db, job_id, rule["machine_id"], outlook["plan"])
    _update(db, job_id, status="in_production")
    log_event(db, job_id, "production", "刷り直し",
              f"不足 {outlook['shortfall']:,}部を {outlook['plan'][0][0]} から刷り直し")


def request_split(db, job_id):
    job = get_job(db, job_id)
    _require_status(job, "shortage")
    _update(db, job_id, status="split_negotiation")
    log_event(db, job_id, "production", "分納の調整を依頼", "納期までに刷り直せないため")


def agree_split(db, job_id, next_due, today):
    """営業が顧客と合意した分納内容を登録する。"""
    job = get_job(db, job_id)
    _require_status(job, "split_negotiation")
    next_due = parse_date(next_due)
    q = quantities(db, job)
    rule = price_rule(db, job["product"], job["paper"])
    earliest, plan = earliest_delivery(db, rule["machine_id"], q["shortfall"], today)
    if next_due < earliest:
        raise WorkflowError(f"残りの納期は {earliest} 以降にしてください（工程表の空きより）")
    _reserve(db, job_id, rule["machine_id"], plan)
    if q["available"] > 0:
        _update(db, job_id, status="ready_to_ship", ship_qty=q["available"], due_date=next_due.isoformat())
        log_event(db, job_id, "sales", "分納で合意",
                  f"先に {q['available']:,}部、残り {q['shortfall']:,}部を {next_due} に納品")
    else:
        _update(db, job_id, status="in_production", due_date=next_due.isoformat())
        log_event(db, job_id, "sales", "納期変更で合意", f"全 {q['remaining']:,}部を {next_due} に納品")


# ---------------------------------------------------------------- 出荷・納品

def ship(db, job_id, quantity, carrier, tracking_no, today):
    job = get_job(db, job_id)
    _require_status(job, "ready_to_ship")
    quantity = parse_int(quantity, "出荷数", minimum=1)
    q = quantities(db, job)
    if quantity > min(q["available"], q["remaining"]):
        raise WorkflowError(f"出荷数は {min(q['available'], q['remaining']):,}部 以下にしてください")
    tracking_no = (tracking_no or "").strip()
    if not tracking_no:
        raise WorkflowError("追跡番号を入力してください")
    db.execute(
        "INSERT INTO shipments (job_id, shipped_on, quantity, carrier, tracking_no) VALUES (?, ?, ?, ?, ?)",
        (job_id, today.isoformat(), quantity, (carrier or "").strip() or None, tracking_no),
    )
    _update(db, job_id, status="statement", ship_qty=None)
    log_event(db, job_id, "shipping", "出荷", f"{quantity:,}部 追跡番号 {tracking_no}")


def send_statement(db, job_id):
    job = get_job(db, job_id)
    _require_status(job, "statement")
    db.execute("UPDATE shipments SET statement_sent_at = ? WHERE job_id = ? AND statement_sent_at IS NULL",
               (_now(), job_id))
    q = quantities(db, job)
    log_event(db, job_id, "sales", "納品明細を送付", f"累計出荷 {q['shipped']:,}部／残 {q['remaining']:,}部")
    if q["remaining"] <= 0:
        _update(db, job_id, status="delivered")
    elif q["available"] >= q["remaining"]:
        _update(db, job_id, status="ready_to_ship", ship_qty=q["remaining"])
    else:
        _update(db, job_id, status="in_production")


def confirm_receipt(db, job_id):
    job = get_job(db, job_id)
    _require_status(job, "delivered")
    _update(db, job_id, status="completed")
    log_event(db, job_id, "customer", "受領確認", "印刷物と納品明細を受領")
