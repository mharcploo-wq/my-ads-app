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
    """Meta จำลอง: replies = คำตอบระดับแคมเปญเรียงตามคำขอ (calls เก็บคำขอ)
    kids = คำตอบระดับชุดโฆษณา/โฆษณา (ถูกถามพร้อมกัน ลำดับไม่แน่นอน จึงแยกตามระดับ)"""
    class Fake:
        def get(self, url, params=None, timeout=None):
            level = (params or {}).get("level")
            if level in ("adset", "ad"):
                self.kid_calls.append(params)
                return self.kids.get(level, Resp({"data": []}))
            self.calls.append((url, params))
            r = self.replies.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
    f = Fake()
    f.replies, f.calls, f.kids, f.kid_calls = [], [], {}, []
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
    assert len(meta.calls) == 1 and meta.kid_calls == []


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
                                 {"adset_ids": ["x"]}, {"ad_ids": ["1,2"]},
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


def tree(meta):
    """แคมเปญ 1 = ชุด 11 (โฆษณา 111 + 112) + ชุด 12 (โฆษณา 121)"""
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "100"}]})]
    meta.kids = {"adset": Resp({"data": [{"campaign_id": "1", "adset_id": "11", "spend": "70.5"},
                                         {"campaign_id": "1", "adset_id": "12", "spend": "29.5"}]}),
                 "ad": Resp({"data": [{"adset_id": "11", "ad_id": "111", "spend": "50.5"}, {"adset_id": "11", "ad_id": "112", "spend": "20"},
                                      {"adset_id": "12", "ad_id": "121", "spend": "29.5"}]})}


def test_adset_and_ad_rows_get_their_own_amount(server, meta):
    tree(meta)
    r = server.campaign_spend(spec(server, campaign_ids=["1"], adset_ids=["11", "12", "13"], ad_ids=["111", "112", "121"]))
    assert r["amount_spent"] == {"1": 100.0, "11": 70.5, "12": 29.5, "13": 0.0, "111": 50.5, "112": 20.0, "121": 29.5}
    assert r["hidden"] == {} and r["table_total"] == r["total"] == 100.0   # ยอดรวมนับระดับแคมเปญเท่านั้น ไม่นับซ้ำ


def test_children_without_row_are_reported_under_parent_once(server, meta):
    tree(meta)
    r = server.campaign_spend(spec(server, campaign_ids=["1"], adset_ids=["11"], ad_ids=["111"]))
    # ชุด 12 ไม่มีแถว → บอกใต้แคมเปญ · โฆษณา 121 อยู่ในชุดที่ไม่มีแถว → ไม่บอกซ้ำ
    assert r["hidden"] == {"1": {"rows": 1, "amount": 29.5}, "11": {"rows": 1, "amount": 20.0}}


def test_children_are_asked_only_for_campaigns_in_table(server, meta):
    meta.replies = [Resp({"data": []})]
    server.campaign_spend(spec(server, campaign_ids=["1"], other_ids=["8"]))
    assert sorted(p["level"] for p in meta.kid_calls) == ["ad", "adset"]
    assert all(json.loads(p["filtering"])[0]["value"] == ["1"] for p in meta.kid_calls)


@pytest.mark.parametrize("level", ["adset", "ad"])
def test_child_failure_is_an_error_not_partial(server, meta, level):
    tree(meta)
    meta.kids[level] = Resp({"error": {"message": "limit", "code": 17}}, 400)
    r = server.campaign_spend(spec(server, campaign_ids=["1"]))
    assert not r["success"] and "amount_spent" not in r


def bought(*pairs):
    return [{"action_type": t, "value": v} for t, v in pairs]


def test_purchase_value_is_asked_and_not_double_counted(server, meta):
    # Meta ส่งการซื้อเดียวกันมาหลายชนิดซ้อนกัน → ใช้ omni_purchase ตัวเดียว
    meta.replies = [Resp({"data": [
        {"campaign_id": "1", "spend": "100", "action_values": bought(
            ("offsite_conversion.fb_pixel_purchase", "400"), ("purchase", "400"), ("omni_purchase", "450.25"), ("add_to_cart", "999"))},
        {"campaign_id": "2", "spend": "50", "action_values": bought(("add_to_cart", "999"))}]})]
    r = server.campaign_spend(spec(server))
    assert "action_values" in meta.calls[0][1]["fields"].split(",")
    assert r["purchase_value"] == {"1": 450.25}   # แคมเปญ 2 ไม่มีการซื้อ → ไม่มี key (ไม่ใช่ 0)


def test_purchase_value_falls_back_to_pixel(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "1", "action_values": bought(("offsite_conversion.fb_pixel_purchase", "70"))}]})]
    assert server.campaign_spend(spec(server))["purchase_value"] == {"1": 70.0}


def test_purchase_value_of_children_only_for_rows_in_table(server, meta):
    tree(meta)
    meta.kids["adset"].body["data"][0]["action_values"] = bought(("omni_purchase", "300"))
    meta.kids["adset"].body["data"][1]["action_values"] = bought(("omni_purchase", "80"))
    r = server.campaign_spend(spec(server, campaign_ids=["1"], adset_ids=["11"], ad_ids=["111"]))
    assert r["purchase_value"] == {"11": 300.0}


def test_token_never_leaks_in_network_error(server, meta):
    meta.replies = [requests.ConnectionError(f"url: /insights?access_token={FAKE_TOKEN}")]
    r = server.campaign_spend(spec(server))
    assert not r["success"] and FAKE_TOKEN not in json.dumps(r)


def test_purchase_count_and_meta_roas_per_campaign(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "100", "actions": bought(("omni_purchase", "3"), ("purchase", "3"), ("like", "9")),
                                    "action_values": bought(("omni_purchase", "450.25")), "purchase_roas": bought(("omni_purchase", "4.5025"))}]})]
    r = server.campaign_spend(spec(server))
    assert {"spend", "actions", "action_values", "purchase_roas"} <= set(meta.calls[0][1]["fields"].split(","))
    assert r["purchases"] == {"1": 3} and r["meta_roas"] == {"1": 4.5025} and r["purchase_value"] == {"1": 450.25}


def test_value_from_purchase_roas_when_action_values_missing(server, meta):
    meta.replies = [Resp({"data": [{"campaign_id": "1", "spend": "200", "purchase_roas": bought(("omni_purchase", "2.5"))}]})]
    assert server.campaign_spend(spec(server))["purchase_value"] == {"1": 500.0}
