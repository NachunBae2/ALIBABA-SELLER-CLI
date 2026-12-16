"""Exercise the paired UI against the same private, temporary SQLite job as the CLI."""
from pathlib import Path
import subprocess
import os
from playwright.sync_api import sync_playwright

out = Path(os.environ.get("AMY_CAPTURE_DIR", "docs/evidence/amy-002"))
out.mkdir(parents=True, exist_ok=True)


def check(page, url, width):
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(url.split("#")[0]) else route.abort())
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(url)
    page.wait_for_selector("#logo")
    page.click("#analysisTab")
    root = page.locator("#amy")
    refresh = root.locator(".refresh")
    selector = root.locator('select[aria-label="고객사"]')

    def capture(name):
        page.mouse.move(0, 0)
        page.wait_for_timeout(120)
        assert root.evaluate("n=>n.scrollWidth<=n.clientWidth")
        page.screenshot(path=out / f"e2e-{name}-{width}.png")

    def execute():
        with page.expect_response(lambda r: r.url.endswith("/codex/analysis") and
                                  r.request.post_data_json.get("action") == "refresh") as response:
            refresh.click()
        assert response.value.ok
        run = response.value.json()["id"]
        root.locator("details").filter(has_text=run[:12]).first.wait_for(state="attached")
        return run

    assert refresh.inner_text() == "분석 실행"
    assert selector.input_value() == "가상 A"
    capture("start")
    first = execute()
    assert refresh.inner_text() == "분석 갱신"
    assert "완료 15명" in root.inner_text()
    sales = root.locator(".sheet").first
    counts = sales.locator("tbody tr").first.locator(".count")
    assert [int(v.split()[0]) for v in counts.all_inner_texts()] == [15, 0, 0, 14, 6, 6, 6, 1]
    assert "14" in sales.locator("tbody tr").nth(1).locator(".count").first.inner_text()
    capture("sales")
    counts.last.click()
    modal = root.locator("dialog[open]")
    assert modal.locator(":scope > details").count() == 1
    assert "다음 도매 발주 조건 협의" in modal.inner_text()
    assert "100점" in modal.inner_text()
    capture("evidence")
    page.keyboard.press("Escape")
    assert first != execute()
    root.locator(".tabs button").last.click()
    countries = root.locator(".sheet").first
    assert "15명" in countries.locator("h3").first.inner_text()
    rows = countries.locator("tbody tr")
    assert rows.count() == 3
    assert sorted(rows.locator("td:first-child button").all_inner_texts()) == ["DE", "JP", "미상"]
    assert all(row.locator(".count").nth(1).inner_text().startswith("5") for row in rows.all())
    capture("country")
    jp = rows.filter(has_text="JP")
    jp.locator(".count").nth(1).click()
    assert modal.locator(":scope > details").count() == 5
    assert "JP" in modal.inner_text()
    page.keyboard.press("Escape")
    jp.locator(".count").first.click()
    page.wait_for_selector(".months")
    root.locator(".primary-menu button").last.click()
    assert root.locator(".tabs").count() == 0
    ad = root.locator(".sheet").filter(has=page.get_by_role("heading", name="AI 광고", exact=True))
    totals = ad.locator("table").first.locator("tbody td").all_inner_texts()
    assert totals[:3] == ["200", "30", "20"]
    assert totals[8:11] == ["15", "14", "6"]
    ad.locator("summary").first.click()
    capture("marketing")
    ad.locator(".event-link").first.click()
    assert modal.locator(":scope > details").count() == 15
    assert "귀속 근거" in modal.inner_text()
    page.keyboard.press("Escape")
    root.locator(".primary-menu button").first.click()
    selector.select_option(label="가상 B")
    page.get_by_text("첫 분석을 실행하세요.", exact=False).first.wait_for()
    execute()
    assert "완료 1명" in root.inner_text()
    assert counts.first.inner_text().startswith("1 ")
    selector.select_option(label="가상 C")
    page.get_by_text("첫 분석을 실행하세요.", exact=False).first.wait_for()
    execute()
    assert "auth 15명" in root.inner_text()
    assert root.locator(".screening [role=alert]").inner_text() == "연결 불가"
    assert root.locator(".ranking,.shortlist").count() == 0
    root.locator(".screening").evaluate("n=>n.scrollIntoView({block:'center'})")
    capture("failed")
    selector.select_option(label="가상 D")
    page.get_by_text("첫 분석을 실행하세요.", exact=False).first.wait_for()
    execute()
    held = root.locator(".hold-row")
    assert held.count() == 2
    assert all("보류(검토 필요: 항목 제외 1개)" in text for text in held.all_inner_texts())
    ids = set(held.locator(".alias").all_inner_texts())
    for block in [".ranking", ".shortlist"]:
        assert not ids.intersection(root.locator(block+" .alias").all_inner_texts())
    root.locator(".screen-holds").evaluate("n=>n.scrollIntoView({block:'start'})")
    capture("holds")
    held.first.click()
    assert modal.locator(".retained tbody tr").count() == 2
    assert "구매 후 재문의" in modal.inner_text()
    assert "다음 도매 발주 조건 협의" in modal.inner_text()
    assert modal.locator(".breakdown").count() == 0
    assert "discarded-fixture-text" not in modal.inner_text()
    capture("held-evidence")
    page.keyboard.press("Escape")
    root.locator(".mismatch-link").click()
    assert modal.locator(".mismatch").count() == 2
    assert "후속 문의 신호 없음" in modal.inner_text()
    assert "주문서 없음" in modal.inner_text()
    page.keyboard.press("Escape")
    selector.select_option(label="가상 A")
    root.locator(".ranking").wait_for()
    assert root.locator(".ranking .screen-row").count() == 10
    assert root.locator(".shortlist .screen-row").count() == 10
    assert not errors, errors
    print(width, "passed")


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox", "--disable-background-networking"])
    for width, height in [(1440, 1000), (390, 844)]:
        with subprocess.Popen(["node", "scripts/amy-e2e.mjs"], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as server:
            page = browser.new_page(viewport={"width": width, "height": height}, color_scheme="light")
            try:
                check(page, server.stdout.readline().strip(), width)
            finally:
                page.close()
    browser.close()
