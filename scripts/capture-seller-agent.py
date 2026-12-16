"""Run from repository root with Python Playwright and Chromium installed."""
import subprocess
from playwright.sync_api import sync_playwright

fixture = """
import { createBridge } from './lib/codex-bridge.mjs';
import { spawn } from 'node:child_process';
const bridge = await createBridge({root:'workspace',approve:async()=>true,
  agent:{launch:()=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'])}});
process.stdout.write(bridge.url+'\\n');
process.stdin.on('end',async()=>await bridge.close()).resume();
"""
with subprocess.Popen(['node', '--input-type=module', '-e', fixture],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as server:
    url = server.stdout.readline().strip()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path='/usr/bin/chromium')
        page = browser.new_page(reduced_motion='reduce')
        page.set_default_timeout(5000)
        page.goto(url)
        page.click('#pair')
        page.fill('#question', '오늘 미답변 문의가 몇 건이야?')
        page.click('#send')
        page.fill('#question', '답장을 영어로 작성하고 발송 전에 보여 줘.')
        page.click('#send')
        page.wait_for_selector('.approval button')
        assert page.locator('article').count() == 2
        answer = page.locator('.answer').first
        assert answer.locator('tbody tr').count() == 2
        assert answer.locator('strong').inner_text() == '3건'
        assert answer.locator('li code').inner_text() == '--unread'
        assert answer.locator('a').get_attribute('href') == 'https://example.org/'
        assert not page.locator('details[open]').count()
        assert page.locator('summary').first.inner_text().endswith('…')
        for width, height in [(1440, 960), (390, 900)]:
            page.set_viewport_size({'width': width, 'height': height})
            assert page.evaluate('document.body.scrollWidth <= innerWidth')
            page.locator('.approval').evaluate("card => card.scrollIntoView({block: 'nearest'})")
            page.screenshot(path=f'docs/evidence/seller-agent/chat-{width}.png')
        page.get_by_text('거절', exact=True).click()
        page.wait_for_selector('#send')
        page.reload()
        page.wait_for_selector('article')
        assert page.locator('article').count() == 2
        assert page.locator('.answer table').count() == 1
        page.click('#fresh')
        page.click('#settingsTab')
        page.select_option('#sandbox', 'read-only')
        page.click('#chatTab')
        page.fill('#question', 'patch')
        page.click('#send')
        page.wait_for_selector('.approval button')
        page.click('#stop')
        page.get_by_text('중지됨').wait_for()
        page.click('#settingsTab')
        page.select_option('#sandbox', 'danger-full-access')
        page.click('#chatTab')
        page.fill('#question', 'pwd')
        page.click('#send')
        page.get_by_text('승인', exact=True).click()
        page.get_by_text('start pwdaccept').or_(page.get_by_text('resume pwdaccept')).wait_for()
        page.wait_for_selector('#send')
        page.evaluate("""() => {
          const chats = JSON.parse(localStorage.sellerChats);
          chats[0].turns[0].events = [{type:'message', id:'x', text:
            '~~~html\\n<b>code</b>\\n~~~\\n<img src=x onerror=alert(1)> <script>alert(1)</script> [bad](javascript:alert(1)) ![pixel](https://example.org/x)'}];
          localStorage.sellerChats = JSON.stringify(chats);
        }""")
        page.reload()
        page.wait_for_selector('.answer')
        assert page.locator('.answer pre code').inner_text().strip() == '<b>code</b>'
        assert not page.locator('.answer :is(img,script,a,b)').count()
        browser.close()
