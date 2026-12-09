"""印刷会社の受注〜納品業務システム。"""
import os

from flask import Flask

from . import services


def create_app(test_config=None):
    app = Flask(__name__, instance_relative_config=True)
    app.config.from_mapping(
        SECRET_KEY=os.environ.get("PRINTFLOW_SECRET_KEY", "dev"),
        DATABASE=os.path.join(app.instance_path, "printflow.sqlite3"),
        UPLOAD_DIR=os.path.join(app.instance_path, "uploads"),
        MAX_CONTENT_LENGTH=200 * 1024 * 1024,
        TODAY=None,  # テスト用に「今日」を固定できる（"YYYY-MM-DD"）
    )
    if test_config:
        app.config.update(test_config)
    os.makedirs(app.instance_path, exist_ok=True)
    os.makedirs(app.config["UPLOAD_DIR"], exist_ok=True)

    from . import db, views
    db.init_app(app)
    app.register_blueprint(views.bp)

    app.jinja_env.filters["yen"] = lambda v: "" if v is None else f"¥{v:,}"
    app.jinja_env.filters["num"] = lambda v: "" if v is None else f"{v:,}"
    app.jinja_env.filters["pct"] = lambda v: f"{(v or 0) * 100:g}%"
    app.jinja_env.globals.update(
        job_no=services.job_no,
        status_label=services.status_label,
        status_owner=services.status_owner,
        APPROVAL_THRESHOLD=services.APPROVAL_THRESHOLD,
    )
    return app
