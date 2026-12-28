"""ยอดใช้จ่ายจริงราย campaign_id ตามช่วงวันที่ (server.campaign_spend)"""
import json
from datetime import datetime, timedelta

import pytest
import requests

from conftest import FAKE_TOKEN


class Resp:
    def __init__(self, body, status=200):
        self.body, self.status_code, self.text = body, status, json.dumps(body)

    def json(self):
        return self.body


@pytest.fixture
def meta(server, monkeypatch):
    """Meta จำลอง: ใส่คำตอบเรียงตามคำขอ · calls เก็บคำขอที่ถูกยิงจริง"""
    class Fake:
        replies, calls = [], []

        def get(self, url, params=None, timeout=None):
            self.calls.append((url, params))
            r = self.replies.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
    f = Fake()
    f.replies, f.calls = [], []
    monkeypatch.setattr(server.requests, "get", f.get)
    return f


def portfolio(monkeypatch, n, token, account="act_222"):
    monkeypatch.setenv(f"META_PORTFOLIO_{n}_TOKEN", token)
    monkeypatch.setenv(f"META_PORTFOLIO_{n}_AD_ACCOUNT_ID", account)


DENIED = {"error": {"message": "(#200) NOT grant ads_read", "code": 200}}


def day(server, back=0):
    return (datetime.now(server.TH_TZ).date() - timedelta(days=back)).isoformat()


def spec(server, **kw):
    return {"campaign_ids": ["1", "2"], "since": day(server, 7), "until": day(server, 1), **kw}


def test_returns_amount_spent_per_campaign_and_total(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "0.10"}, {"campaign_id": "2", "spend": "0.20"}]})]
    r = server.campaign_spend(spec(server))
    assert r["success"] and r["amount_spent"] == {"1": 0.1, "2": 0.2}
    assert r["total"] == 0.3   # ไม่มีเศษทศนิยมเพี้ยน


def test_sends_selected_dates_ids_and_env_token(server, meta):
    meta.replies = [Resp({"data": []})]
    s = spec(server)
    server.campaign_spend(s)
    url, p = meta.calls[0]
    assert url.endswith("/act_111/insights")
    assert json.loads(p["time_range"]) == {"since": s["since"], "until": s["until"]}
    assert json.loads(p["filtering"]) == [{"field": "campaign.id", "operator": "IN", "value": ["1", "2"]}]
    assert p["level"] == "campaign" and p["access_token"] == FAKE_TOKEN
    assert "date_preset" not in p


def test_other_account_uses_its_own_token_then_restores_main(server, meta, monkeypatch):
    portfolio(monkeypatch, 2, "PF2-TOKEN")
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "7"}]})]
    r = server.campaign_spend(spec(server, account="act_222"))
    url, p = meta.calls[0]
    assert r["total"] == 7.0 and url.endswith("/act_222/insights") and p["access_token"] == "PF2-TOKEN"
    assert server.META_ACCESS_TOKEN == FAKE_TOKEN and server.META_AD_ACCOUNT_ID == "act_111"


def test_tries_next_token_of_same_account_when_denied(server, meta, monkeypatch):
    portfolio(monkeypatch, 2, "PF2-TOKEN")
    portfolio(monkeypatch, 3, "PF3-TOKEN")
    meta.replies = [Resp(DENIED, 403), Resp({"data": [{"campaign_id": "1", "spend": "7"}]})]
    assert server.campaign_spend(spec(server, account="act_222"))["total"] == 7.0
    assert [p["access_token"] for _, p in meta.calls] == ["PF2-TOKEN", "PF3-TOKEN"]


def test_rate_limit_does_not_burn_other_tokens(server, meta, monkeypatch):
    portfolio(monkeypatch, 2, "PF2-TOKEN")
    portfolio(monkeypatch, 3, "PF3-TOKEN")
    meta.replies = [Resp({"error": {"message": "limit", "code": 17}}, 400)]
    assert not server.campaign_spend(spec(server, account="act_222"))["success"]
    assert len(meta.calls) == 1


def test_unknown_account_never_uses_main_token(server, meta):
    r = server.campaign_spend(spec(server, account="act_333"))
    assert not r["success"] and "token" in r["error"] and meta.calls == []


def test_spend_outside_table_is_reported_separately(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "10"}, {"campaign_id": "8", "spend": "300.5"},
                                   {"campaign_id": "9", "spend": "199.5"}]})]
    r = server.campaign_spend(spec(server, other_ids=["2", "7", "8", "9"]))
    assert r["amount_spent"] == {"1": 10.0, "2": 0.0} and r["table_total"] == 10.0
    assert r["outside"] == {"campaigns": 2, "amount": 500.0} and r["total"] == 510.0


def test_campaign_without_row_is_zero_and_stranger_is_ignored(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "5"}, {"campaign_id": "999", "spend": "100"}]})]
    r = server.campaign_spend(spec(server))
    assert r["amount_spent"] == {"1": 5.0, "2": 0.0} and r["total"] == 5.0


def test_reads_every_page(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "1"}], "paging": {"next": "https://next"}}),
                    Resp({"data": [{"campaign_id": "2", "spend": "2"}]})]
    assert server.campaign_spend(spec(server))["total"] == 3.0


def test_splits_many_ids_and_drops_duplicates(server, meta):
    ids = [str(i) for i in range(1, 151)]
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "1"}]}), Resp({"data": [{"campaign_id": "150", "spend": "2"}]})]
    r = server.campaign_spend(spec(server, campaign_ids=ids + ["1"]))
    assert len(meta.calls) == 2 and len(r["amount_spent"]) == 150 and r["total"] == 3.0


def test_single_day_today_is_allowed(server, meta):
    meta.replies = [Resp({"data": []})]
    assert server.campaign_spend(spec(server, since=day(server), until=day(server)))["success"]


@pytest.mark.parametrize("since,until,word", [
    (None, None, "ให้ครบ"), ("2026-02-30", "2026-03-01", "ให้ครบ"), ("28/12/2026", "28/12/2026", "ให้ครบ"),
    (1, 7, "ไม่อยู่หลัง"), (1, -1, "ไม่เกินวันนี้"), (1200, 1, "37 เดือน"),
])
def test_bad_dates_never_reach_meta(server, meta, since, until, word):
    as_day = lambda v: day(server, v) if isinstance(v, int) else v  # noqa: E731
    r = server.campaign_spend(spec(server, since=as_day(since), until=as_day(until)))
    assert not r["success"] and word in r["error"] and meta.calls == []


@pytest.mark.parametrize("bad", [{"campaign_ids": []}, {"campaign_ids": ["1", "x"]}, {"campaign_ids": ["1\n"]},
                                 {"account": "222"}, {"account": "act_1/../me"}])
def test_bad_ids_never_reach_meta(server, meta, bad):
    assert not server.campaign_spend(spec(server, **bad))["success"]
    assert meta.calls == []


def test_missing_token(server, meta, monkeypatch):
    monkeypatch.setattr(server, "META_ACCESS_TOKEN", "")
    r = server.campaign_spend(spec(server))
    assert not r["success"] and "token" in r["error"] and meta.calls == []


def test_no_permission_is_an_error_not_zero(server, meta):
    meta.replies = [Resp(DENIED, 403)]
    r = server.campaign_spend(spec(server))
    assert not r["success"] and "ไม่มีสิทธิ์" in r["error"] and "amount_spent" not in r


def test_second_page_failure_is_an_error_not_partial(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "1"}], "paging": {"next": "https://next"}}),
                    Resp({"error": {"message": "limit", "code": 17}})]
    r = server.campaign_spend(spec(server))
    assert not r["success"] and "amount_spent" not in r


def test_token_never_leaks_in_network_error(server, meta):
    meta.replies = [requests.ConnectionError(f"url: /insights?access_token={FAKE_TOKEN}")]
    r = server.campaign_spend(spec(server))
    assert not r["success"] and FAKE_TOKEN not in json.dumps(r)
