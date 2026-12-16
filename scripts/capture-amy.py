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
            assert page.locator(".barrow .peak").count() > 0

            def capture(name):
                page.mouse.move(0, 0)
                page.wait_for_timeout(150)
                assert page.evaluate('document.querySelector("#amy").scrollWidth <= document.querySelector("#amy").clientWidth')
                page.screenshot(path=out / f"{name}-{width}.png")

            capture("sales")
            page.locator(".months").evaluate("n=>n.scrollIntoView({block:'center'})")
            capture("monthly")
            page.locator(".bar").first.click()
            page.wait_for_selector("dialog[open] details[open]")
            capture("evidence")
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
