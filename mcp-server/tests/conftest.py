"""เทสต์ห้ามแตะ Meta จริง — โหลด server.py แบบไม่ใช้ token จริง และปิดทางออกเน็ตทุกทาง"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_argv, sys.argv = sys.argv, ["server.py", "--agent", "claude"]   # server.py อ่าน argv ตอน import
import server as _server  # noqa: E402

sys.argv = _argv

FAKE_TOKEN = "TEST-TOKEN-NOT-REAL"


@pytest.fixture
def server(monkeypatch):
    def blocked(*a, **k):
        raise AssertionError("เทสต์ห้ามเรียกเน็ตจริง")
    monkeypatch.setattr(_server.requests, "get", blocked)
    monkeypatch.setattr(_server.requests, "post", blocked)
    monkeypatch.setattr(_server, "META_ACCESS_TOKEN", FAKE_TOKEN)
    monkeypatch.setattr(_server, "META_AD_ACCOUNT_ID", "act_111")
    for n in range(2, _server.MAX_PORTFOLIO + 1):   # .env จริงถูกโหลดตอน import — ล้างพอร์ตอื่นออก
        for f in _server.PORTFOLIO_FIELDS:
            monkeypatch.delenv(f"META_PORTFOLIO_{n}_{f}", raising=False)
    return _server
