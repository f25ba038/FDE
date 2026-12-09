"""業務フロー図の各分岐をエンドツーエンドで確認する。"""
from io import BytesIO

from openpyxl import load_workbook

from printflow import services
from printflow.db import get_db

from .conftest import status_of


def job_row(app, job_id):
    with app.app_context():
        return dict(get_db().execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone())


def test_happy_path_from_request_to_receipt(app, actor):
    # 顧客：見積依頼 → 自動で納期判定・定価計算
    job_id = actor.request_quote(quantity=10000, desired_due="2026-12-18")
    job = job_row(app, job_id)
    assert job["status"] == "pricing"
    assert job["due_date"] == "2026-12-18"
    assert job["list_price"] == 8000 + 45000  # 版代 + 4.5円 × 10,000部

    # 営業：値引きなしで見積 → 承認不要でそのまま回答
    actor.be("sales").act(job_id, "submit_quote", discount_percent="0")
    assert status_of(app, job_id) == "quoted"
    assert actor.client.get(f"/jobs/{job_id}/quote").status_code == 200

    # 顧客：見積どおり発注 → 受注確定・作業指示書・工程表へ自動登録
    actor.order(job_id)
    assert status_of(app, job_id) == "in_production"
    with app.app_context():
        reserved = get_db().execute(
            "SELECT work_date, quantity FROM reservations WHERE job_id = ? ORDER BY work_date", (job_id,)).fetchall()
    assert [tuple(r) for r in reserved] == [("2026-12-08", 5000), ("2026-12-09", 5000)]
    actor.be("production")
    assert actor.client.get(f"/jobs/{job_id}/workorder").status_code == 200
    assert actor.client.get(f"/jobs/{job_id}/datafile").status_code == 200

    # 制作：良品数を記録 → 部数がそろったので出荷へ
    actor.act(job_id, "record_production", good_count="10000")
    assert status_of(app, job_id) == "ready_to_ship"

    # 出荷：ラベル印刷・出荷記録
    actor.be("shipping")
    assert actor.client.get(f"/jobs/{job_id}/label").status_code == 200
    actor.act(job_id, "ship", quantity="10000", carrier="〇〇運輸", tracking_no="1234-5678")
    assert status_of(app, job_id) == "statement"

    # 営業：顧客指定の列順で納品明細を自動作成して送付
    actor.be("sales")
    resp = actor.client.get(f"/jobs/{job_id}/statement.xlsx")
    ws = load_workbook(BytesIO(resp.data)).active
    rows = list(ws.iter_rows(values_only=True))
    assert rows[0] == ("発注No.", "品名", "納品日", "納品数", "残数", "次回納品日", "伝票番号")
    assert rows[1] == (services.job_no(job_id), "チラシ A4", "2026-12-07", 10000, 0, None, "1234-5678")
    actor.act(job_id, "send_statement")
    assert status_of(app, job_id) == "delivered"

    # 顧客：受領確認
    actor.be("customer", 1).act(job_id, "confirm_receipt")
    assert status_of(app, job_id) == "completed"


def test_due_not_met_proposes_alternative(app, actor):
    # 名刺 4,000部 は デジタル印刷機B（1,500/日）で3日 → 最短 12/11
    job_id = actor.request_quote(item=3, quantity=4000, desired_due="2026-12-09")
    job = job_row(app, job_id)
    assert job["status"] == "date_proposed"
    assert job["proposed_due"] == "2026-12-11"

    actor.act(job_id, "accept_due")
    job = job_row(app, job_id)
    assert job["status"] == "pricing"
    assert job["due_date"] == "2026-12-11"


def test_change_conditions_and_decline(app, actor):
    job_id = actor.request_quote(item=3, quantity=4000, desired_due="2026-12-09")
    # 条件変更：部数を減らせば間に合う
    actor.act(job_id, "change_request", item=3, quantity="1500", desired_due="2026-12-09")
    assert status_of(app, job_id) == "pricing"

    other = actor.request_quote(item=3, quantity=4000, desired_due="2026-12-09")
    actor.act(other, "decline")
    assert status_of(app, other) == "closed"


def test_discount_approval_reject_and_approve(app, actor):
    job_id = actor.request_quote()
    actor.be("sales")
    # 理由なしの大幅値引きは不可
    resp = actor.act(job_id, "submit_quote", discount_percent="10")
    assert "理由が必要" in resp.get_data(as_text=True)
    assert status_of(app, job_id) == "pricing"

    actor.act(job_id, "submit_quote", discount_percent="10", discount_reason="年間契約")
    assert status_of(app, job_id) == "approval"

    # 経理：差し戻し → 営業へ戻る
    actor.be("accounting").act(job_id, "reject", comment="8%までにしてください")
    job = job_row(app, job_id)
    assert job["status"] == "pricing"
    assert job["approval_comment"] == "8%までにしてください"

    actor.be("sales").act(job_id, "submit_quote", discount_percent="8", discount_reason="年間契約")
    actor.be("accounting").act(job_id, "approve")
    job = job_row(app, job_id)
    assert job["status"] == "quoted"
    assert job["quote_amount"] == round(53000 * 0.92)
    assert job["quote_version"] == 1


def test_small_discount_needs_no_approval(app, actor):
    job_id = actor.request_quote()
    actor.be("sales").act(job_id, "submit_quote", discount_percent="5")
    assert status_of(app, job_id) == "quoted"


def test_order_with_changes_goes_back_to_requote(app, actor):
    job_id = actor.request_quote()
    actor.be("sales").act(job_id, "submit_quote", discount_percent="0")
    actor.order(job_id, quantity=12000)
    job = job_row(app, job_id)
    assert job["status"] == "pricing"
    assert job["requote"] == 1
    assert job["list_price"] == 8000 + 54000

    # 修正版の見積 → 了承して同じ内容で発注（入稿データは登録済みなので不要）
    actor.be("sales").act(job_id, "submit_quote", discount_percent="0")
    assert job_row(app, job_id)["quote_version"] == 2
    actor.order(job_id, quantity=12000, with_file=False)
    assert status_of(app, job_id) == "in_production"


def test_order_requires_data_file(app, actor):
    job_id = actor.request_quote()
    actor.be("sales").act(job_id, "submit_quote", discount_percent="0")
    resp = actor.order(job_id, with_file=False)
    assert "入稿データを添付" in resp.get_data(as_text=True)
    assert status_of(app, job_id) == "quoted"


def _ordered_job(actor, **kw):
    job_id = actor.request_quote(**kw)
    actor.be("sales").act(job_id, "submit_quote", discount_percent="0")
    actor.order(job_id, quantity=kw.get("quantity", 10000), due=kw.get("desired_due", "2026-12-18"),
                item=kw.get("item", 1))
    return job_id


def test_shortage_reprint_in_time(app, actor):
    job_id = _ordered_job(actor)
    actor.be("production").act(job_id, "record_production", good_count="9800")
    assert status_of(app, job_id) == "shortage"
    actor.act(job_id, "reprint")
    assert status_of(app, job_id) == "in_production"
    actor.act(job_id, "record_production", good_count="200")
    assert status_of(app, job_id) == "ready_to_ship"


def test_shortage_split_delivery(app, actor):
    # 名刺 3,000部 を 12/10 納期 → 機械B を 12/08・12/09 で使い切る
    job_id = _ordered_job(actor, item=3, quantity=3000, desired_due="2026-12-10")
    actor.be("production").act(job_id, "record_production", good_count="2000")
    assert status_of(app, job_id) == "shortage"
    with app.app_context():
        outlook = services.reprint_outlook(get_db(), services.get_job(get_db(), job_id),
                                           services.parse_date("2026-12-07"))
    assert outlook["in_time"] is False
    resp = actor.act(job_id, "reprint")
    assert "刷り直せません" in resp.get_data(as_text=True)

    actor.act(job_id, "request_split")
    assert status_of(app, job_id) == "split_negotiation"

    # 営業：先に2,000部、残り1,000部を後日で合意
    resp = actor.be("sales").act(job_id, "agree_split", next_due="2026-12-08")
    assert "以降にしてください" in resp.get_data(as_text=True)
    actor.act(job_id, "agree_split", next_due="2026-12-16")
    job = job_row(app, job_id)
    assert job["status"] == "ready_to_ship"
    assert job["ship_qty"] == 2000

    actor.be("shipping").act(job_id, "ship", quantity="2000", tracking_no="A-1")
    actor.be("sales").act(job_id, "send_statement")
    assert status_of(app, job_id) == "in_production"

    actor.be("production").act(job_id, "record_production", good_count="1000")
    actor.be("shipping").act(job_id, "ship", quantity="1000", tracking_no="A-2")

    actor.be("sales")
    ws = load_workbook(BytesIO(actor.client.get(f"/jobs/{job_id}/statement.xlsx").data)).active
    rows = list(ws.iter_rows(values_only=True))
    assert [r[4] for r in rows[1:]] == [1000, 0]               # 残数
    assert [r[5] for r in rows[1:]] == ["2026-12-16", None]    # 次回納品日
    actor.act(job_id, "send_statement")
    assert status_of(app, job_id) == "delivered"


def test_capacity_is_shared_between_jobs(app, actor):
    _ordered_job(actor, quantity=10000)  # 機械A 12/08・12/09 を満杯に
    job_id = actor.request_quote(quantity=5000, desired_due="2026-12-10")
    job = job_row(app, job_id)
    assert job["status"] == "date_proposed"
    assert job["proposed_due"] == "2026-12-11"


def test_ship_quantity_cannot_exceed_good_count(app, actor):
    job_id = _ordered_job(actor)
    actor.be("production").act(job_id, "record_production", good_count="10000")
    resp = actor.be("shipping").act(job_id, "ship", quantity="10001", tracking_no="X")
    assert "以下にしてください" in resp.get_data(as_text=True)
    assert status_of(app, job_id) == "ready_to_ship"


def test_role_and_customer_isolation(app, actor):
    job_id = actor.request_quote()
    # 顧客は営業の操作をできない
    resp = actor.act(job_id, "submit_quote", discount_percent="0")
    assert "営業担当のみ" in resp.get_data(as_text=True)
    assert status_of(app, job_id) == "pricing"
    # 他の顧客の案件は見えない
    actor.be("customer", 2)
    assert actor.client.get(f"/jobs/{job_id}").status_code == 404
    # 顧客は社内画面を開けない
    assert actor.client.get("/schedule").status_code == 302


def test_staff_pages_render(app, actor):
    job_id = _ordered_job(actor)
    actor.be("sales")
    for url in ["/", "/inbox", "/jobs", "/jobs?status=in_production", "/schedule", "/master", f"/jobs/{job_id}"]:
        resp = actor.client.get(url)
        assert resp.status_code == 200, url
    assert services.job_no(job_id) in actor.client.get("/schedule").get_data(as_text=True)
    actor.be("customer", 1)
    assert actor.client.get("/customer").status_code == 200
    assert actor.client.get("/customer/new").status_code == 200


def test_validation_errors(app, actor):
    actor.be("customer", 1)
    resp = actor.client.post("/customer/new", data={"item": 1, "quantity": "0", "desired_due": "2026-12-18"},
                             follow_redirects=True)
    assert "1以上" in resp.get_data(as_text=True)
    resp = actor.client.post("/customer/new", data={"item": 1, "quantity": "100", "desired_due": "2026-12-07"},
                             follow_redirects=True)
    assert "明日以降" in resp.get_data(as_text=True)
