import io

import pytest

from printflow import create_app
from printflow.db import get_db

# 2026-12-07 は月曜日
TODAY = "2026-12-07"


@pytest.fixture
def app(tmp_path):
    app = create_app({
        "TESTING": True,
        "SECRET_KEY": "test",
        "DATABASE": str(tmp_path / "test.sqlite3"),
        "UPLOAD_DIR": str(tmp_path / "uploads"),
        "TODAY": TODAY,
    })
    yield app


@pytest.fixture
def db(app):
    with app.app_context():
        yield get_db()


class Actor:
    """担当を切り替えながら画面操作する。"""

    def __init__(self, client):
        self.client = client

    def be(self, role, customer_id=None):
        data = {"role": role}
        if customer_id:
            data["customer_id"] = customer_id
        self.client.post("/role", data=data)
        return self

    def act(self, job_id, action, **form):
        return self.client.post(f"/jobs/{job_id}/{action}", data=form, follow_redirects=True)

    def request_quote(self, item=1, quantity=10000, desired_due="2026-12-18", note=""):
        self.be("customer", 1)
        resp = self.client.post("/customer/new", data={
            "item": item, "quantity": quantity, "desired_due": desired_due, "note": note})
        assert resp.status_code == 302, resp.get_data(as_text=True)
        return int(resp.headers["Location"].rstrip("/").split("/")[-1])

    def order(self, job_id, item=1, quantity=10000, due="2026-12-18", with_file=True):
        self.be("customer", 1)
        data = {"item": item, "quantity": quantity, "due": due}
        if with_file:
            data["data_file"] = (io.BytesIO(b"%PDF-1.4 dummy"), "入稿データ.pdf")
        return self.client.post(f"/jobs/{job_id}/order", data=data,
                                content_type="multipart/form-data", follow_redirects=True)


@pytest.fixture
def actor(app):
    return Actor(app.test_client())


def status_of(app, job_id):
    with app.app_context():
        return get_db().execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()[0]
