"""SQLite 接続と初期データ。"""
import json
import os
import sqlite3

import click
from flask import current_app, g

# 納品明細に出力できる項目。顧客ごとに列順と見出しを指定する。
STATEMENT_FIELDS = {
    "job_no": "注文番号",
    "ordered_at": "受注日",
    "product": "品名",
    "paper": "用紙",
    "ordered_qty": "注文数",
    "shipped_on": "出荷日",
    "shipped_qty": "出荷数",
    "shipped_total": "累計出荷数",
    "remaining": "残数",
    "next_due": "次回納品予定日",
    "carrier": "配送業者",
    "tracking_no": "追跡番号",
    "amount": "金額",
}

SEED_MACHINES = [
    (1, "オフセット印刷機A", 5000),
    (2, "デジタル印刷機B", 1500),
    (3, "製本・加工ライン", 800),
]

SEED_PRICES = [
    ("チラシ A4", "コート紙 90kg", 8000, 4.5, 1),
    ("チラシ A4", "上質紙 70kg", 7000, 3.8, 1),
    ("名刺", "マットコート 220kg", 1500, 12.0, 2),
    ("ポスター B2", "コート紙 135kg", 6000, 180.0, 2),
    ("パンフレット A4 8P", "コート紙 110kg", 25000, 48.0, 3),
]

SEED_CUSTOMERS = [
    (
        "サンプル商事株式会社",
        "order@example.com",
        [
            ("job_no", "発注No."),
            ("product", "品名"),
            ("shipped_on", "納品日"),
            ("shipped_qty", "納品数"),
            ("remaining", "残数"),
            ("next_due", "次回納品日"),
            ("tracking_no", "伝票番号"),
        ],
    ),
    (
        "みどり書房",
        "info@example.org",
        [
            ("shipped_on", "出荷日"),
            ("job_no", "注文番号"),
            ("product", "品名"),
            ("paper", "用紙"),
            ("ordered_qty", "注文数"),
            ("shipped_qty", "出荷数"),
            ("shipped_total", "累計出荷数"),
            ("remaining", "残数"),
            ("next_due", "次回納品予定日"),
            ("amount", "金額"),
        ],
    ),
]


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(current_app.config["DATABASE"])
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


def close_db(_exc=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def seed(db):
    db.executemany("INSERT INTO machines (id, name, daily_capacity) VALUES (?, ?, ?)", SEED_MACHINES)
    db.executemany(
        "INSERT INTO price_list (product, paper, setup_fee, unit_price, machine_id) VALUES (?, ?, ?, ?, ?)",
        SEED_PRICES,
    )
    for name, email, columns in SEED_CUSTOMERS:
        db.execute(
            "INSERT INTO customers (name, email, statement_columns) VALUES (?, ?, ?)",
            (name, email, json.dumps(columns, ensure_ascii=False)),
        )


def init_db(with_seed=True):
    db = get_db()
    with current_app.open_resource("schema.sql") as f:
        db.executescript(f.read().decode("utf-8"))
    if with_seed:
        seed(db)
    db.commit()


@click.command("init-db")
@click.option("--no-seed", is_flag=True, help="初期データ（単価表・印刷機・顧客）を入れない")
def init_db_command(no_seed):
    """データベースを作り直す（既存データは消える）。"""
    init_db(with_seed=not no_seed)
    click.echo("データベースを初期化しました。")


def init_app(app):
    app.teardown_appcontext(close_db)
    app.cli.add_command(init_db_command)
    if not os.path.exists(app.config["DATABASE"]):
        with app.app_context():
            init_db()
