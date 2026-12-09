-- 印刷業務システムのデータモデル
-- 旧運用の 受付台帳 / 見積書 / 受注台帳 / 作業指示書 / 工程表 / 出荷台帳 / 納品明細
-- に分散していた情報を、案件(jobs)を中心に一元管理する。

DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS shipments;
DROP TABLE IF EXISTS production_runs;
DROP TABLE IF EXISTS reservations;
DROP TABLE IF EXISTS jobs;
DROP TABLE IF EXISTS price_list;
DROP TABLE IF EXISTS machines;
DROP TABLE IF EXISTS customers;

-- 顧客。statement_columns は顧客指定の納品明細の列順（JSON）
CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    statement_columns TEXT NOT NULL
);

-- 印刷機・加工ライン（旧 工程表.xlsx の行）
CREATE TABLE machines (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    daily_capacity INTEGER NOT NULL CHECK (daily_capacity > 0)
);

-- 単価表（旧 単価表.xlsx）
CREATE TABLE price_list (
    id INTEGER PRIMARY KEY,
    product TEXT NOT NULL,
    paper TEXT NOT NULL,
    setup_fee INTEGER NOT NULL,
    unit_price REAL NOT NULL,
    machine_id INTEGER NOT NULL REFERENCES machines(id),
    UNIQUE (product, paper)
);

-- 案件。見積依頼から納品完了までを1行で追跡する
CREATE TABLE jobs (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    product TEXT NOT NULL,
    paper TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    desired_due TEXT NOT NULL,          -- 顧客の希望納期
    due_date TEXT,                      -- 合意した納期
    proposed_due TEXT,                  -- 希望に間に合わない場合の提案納期
    status TEXT NOT NULL,
    list_price INTEGER,                 -- 単価表から自動計算した定価
    discount_rate REAL NOT NULL DEFAULT 0,
    discount_reason TEXT,
    quote_amount INTEGER,               -- 値引き後の見積金額
    approval_comment TEXT,              -- 経理の差し戻し理由など
    quote_version INTEGER NOT NULL DEFAULT 0,
    quoted_at TEXT,
    requote INTEGER NOT NULL DEFAULT 0, -- 発注内容の変更による再見積中
    data_file TEXT,                     -- 入稿データの保存名
    data_file_name TEXT,                -- 入稿データの元のファイル名
    ordered_at TEXT,
    ship_qty INTEGER,                   -- 次回出荷予定数
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_status ON jobs(status);

-- 工程表の予約（印刷機 × 日 × 数量）
CREATE TABLE reservations (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    machine_id INTEGER NOT NULL REFERENCES machines(id),
    work_date TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX idx_reservations_machine_date ON reservations(machine_id, work_date);

-- 印刷・加工の実績（旧 紙の作業指示書への良品数手書き）
CREATE TABLE production_runs (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    good_count INTEGER NOT NULL CHECK (good_count >= 0),
    note TEXT,
    recorded_at TEXT NOT NULL
);

-- 出荷（旧 出荷台帳.xlsx）。分納時は1案件に複数行
CREATE TABLE shipments (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    shipped_on TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    carrier TEXT,
    tracking_no TEXT NOT NULL,
    statement_sent_at TEXT
);

-- 操作履歴（旧 メール・チャットでのやり取り）
CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    at TEXT NOT NULL,
    role TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT
);
CREATE INDEX idx_events_job ON events(job_id);
