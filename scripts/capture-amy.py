"""Browser checks using only synthetic data served by scripts/amy-demo.mjs."""
from pathlib import Path
import subprocess
from playwright.sync_api import sync_playwright

out = Path("docs/evidence/amy-002")
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    for width, height in [(1440, 1000), (390, 844)]:
        with subprocess.Popen(["node", "scripts/amy-demo.mjs"], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as server:
            page = browser.new_page(viewport={"width": width, "height": height}, color_scheme="light")
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.set_default_timeout(6000)
            page.goto(server.stdout.readline().strip())
            page.wait_for_selector("#logo")
            page.click("#analysisTab")
            page.wait_for_selector(".bar")
            charts = page.locator(".month-chart")
            assert charts.count() == 2
            assert charts.first.bounding_box()["x"] < charts.last.bounding_box()["x"]
            assert page.locator(".months .bar:disabled").count() == 16
            assert page.locator(".months table, .months line, .months path").count() == 0
            for idx, hue in enumerate(["rgb(80, 138, 255)", "rgb(121, 219, 255)"]):
                chart = charts.nth(idx)
                assert chart.locator("h4").evaluate("n=>getComputedStyle(n).color") == hue
                assert chart.locator(".barrow").count() == 8
                totals = page.locator(".sheet").first.locator("tbody tr").nth(idx).locator(".count").all_inner_texts()
                for stage, row in enumerate(chart.locator(".barrow").all()):
                    values = [int(v) if v != "—" else None for v in row.locator("text").all_text_contents()]
                    numbers = [v for v in values if v is not None]
                    assert sum(numbers) == int(totals[stage].split()[0])
                    fills = row.locator("rect").evaluate_all("ns=>ns.map(n=>getComputedStyle(n).fill)")
                    assert fills == [hue if len(set(numbers)) > 1 and v == max(numbers)
                                     else "rgb(179, 179, 179)" for v in values]

            def capture(name):
                page.mouse.move(0, 0)
                page.wait_for_timeout(150)
                assert page.evaluate('document.querySelector("#amy").scrollWidth <= document.querySelector("#amy").clientWidth')
                page.screenshot(path=out / f"{name}-{width}.png")

            capture("sales")
            page.locator(".months").evaluate("n=>n.closest('.sheet').scrollIntoView({block:'center'})")
            capture("monthly")
            if width == 390:
                charts.last.evaluate("n=>n.scrollIntoView({block:'nearest',inline:'start'})")
                capture("monthly-qualified")
            charts.last.locator(".bar").first.click()
            page.wait_for_selector("dialog[open] details[open]")
            assert "유효 바이어" in page.locator("dialog[open] > .actions h3").inner_text()
            page.keyboard.press("Escape")
            charts.first.locator(".bar").first.click()
            page.wait_for_selector("dialog[open] details[open]")
            capture("evidence")
            page.keyboard.press("Escape")
            screening = page.locator(".screening")
            screening.evaluate("n=>n.scrollIntoView({block:'start'})")
            assert "바이어 직접 발신일 수" in screening.locator(".ranking > small").inner_text()
            ranks = screening.locator(".ranking .screen-row")
            picks = screening.locator(".shortlist .screen-row")
            assert ranks.count() == picks.count() == 10
            assert picks.locator(".position").all_text_contents() == ["구매"]*5 + ["미주문"]*5
            assert ranks.locator(".alias").all_text_contents() != picks.locator(".alias").all_text_contents()
            assert screening.locator(".grade small").count() == 20
            assert "미확인" in screening.locator(".screen-lists").inner_text()
            scores = [int(v[:-1]) for v in ranks.locator(".score").all_text_contents()]
            assert scores == sorted(scores, reverse=True) and scores[0] == 100
            population = int(screening.locator(":scope > h3").first.inner_text().split()[-1][:-1])
            assert sum(int(v[:-1]) for v in screening.locator(".score-bin b").all_text_contents()) == population
            capture("screening")
            if width == 390:
                screening.locator(".shortlist").evaluate("n=>n.scrollIntoView({block:'center'})")
                capture("screening-shortlist")
            ranks.first.click()
            breakdown = page.locator("dialog[open] .breakdown")
            assert "마지막 발신일" in breakdown.locator(":scope > small").inner_text()
            assert breakdown.locator("details").count() == 6
            breakdown.locator("summary").last.click()
            assert breakdown.locator("details[open] tbody tr").count() == 2
            breakdown.locator("details[open] .event-link").first.click()
            assert "환불 후 잔액" in breakdown.locator(".event-info:visible").inner_text()
            capture("screening-evidence")
            page.keyboard.press("Escape")
            screening.locator(".histogram button").first.click()
            page.wait_for_selector("dialog[open] .breakdown")
            page.keyboard.press("Escape")
            for i, name in [(1, "country"), (2, "marketing")]:
                page.locator(".tabs button").nth(i).click()
                capture(name)
                if i == 1:
                    page.locator(".count").first.click()
                    page.wait_for_selector(".months")
            page.select_option("#amy select[aria-label=고객사]", label="가상 스튜디오 B")
            page.get_by_text("완료 1명", exact=False).first.wait_for()
            page.select_option("#account", "Other")
            page.get_by_text("완료 2명", exact=False).first.wait_for()
            assert page.locator("#amy select").first.input_value() == "가상 마켓 C"
            assert not errors, errors
            page.close()
    browser.close()
