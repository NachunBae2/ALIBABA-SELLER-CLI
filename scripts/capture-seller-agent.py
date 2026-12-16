"""From the repo root with Python Playwright, Chromium and Playwright ffmpeg."""
import os
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

OUT = Path("docs/evidence/seller-agent")
OUT.mkdir(parents=True, exist_ok=True)
fixture = """
import { createBridge } from './lib/codex-bridge.mjs';
import { spawn } from 'node:child_process';
const bridge = await createBridge({root:'workspace',agent:{accountsFile:process.env.FIXTURE,
  launch:()=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'],{env:{}})}});
process.stdout.write(bridge.url+'\\n');
process.stdin.on('end',async()=>await bridge.close()).resume();
"""


def exercise(browser, width, height, folder):
    accounts = Path(folder) / 'accounts.json'
    accounts.write_text('{"Studio Seoul":{}, "Sample Store":{}}')
    size = {'width': width, 'height': height}
    with subprocess.Popen(['node', '--input-type=module', '-e', fixture],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, 'FIXTURE': str(accounts), 'SELLER_ACCOUNT': 'Studio Seoul'}) as server:
        ctx = browser.new_context(viewport=size, record_video_dir=folder, record_video_size=size,
                                  reduced_motion='reduce', color_scheme='light')
        page = ctx.new_page()
        page.set_default_timeout(5000)
        page.goto(server.stdout.readline().strip())
        page.wait_for_selector('#logo')
        assert not page.evaluate('location.hash || document.cookie || sessionStorage.bridge')
        assert not page.locator('article, #settingsTab').count()

        def capture(name):
            page.mouse.move(0, 0)
            page.wait_for_timeout(600)
            assert page.evaluate('''[document.body,document.documentElement,...document.querySelectorAll("main,#log,form,footer")].every(e=>e.scrollWidth<=e.clientWidth)''')
            assert page.locator('form').bounding_box()['y'] > height * .65
            page.screenshot(path=OUT / f'{name}-{width}.png')

        def ask(text):
            page.fill('#question', text)
            page.click('#send')

        def sidebar():
            if width == 390:
                page.click('#menu')

        capture('new')
        ask('오늘 미답변 문의가 몇 건이야?')
        page.get_by_text('작업 중…', exact=False).first.wait_for()
        page.wait_for_selector('.answer table')
        page.wait_for_selector('#send')
        answer = page.locator('.answer').first
        assert 'Studio Seoul 계정' in answer.inner_text()
        assert answer.locator('tbody tr').count() == 2
        assert answer.locator('strong').inner_text() == '3건'
        assert answer.locator('li code').inner_text() == '--unread'
        assert answer.locator('a').get_attribute('href') == 'https://example.org/'
        assert not page.locator('details[open]').count()
        assert page.locator('#question').get_attribute('placeholder') == '답장하기'
        page.click('article > details > summary')
        page.click('details details summary')
        assert '미답변 문의 3건' in page.inner_text('details details pre')
        capture('chat')
        page.click('article > details > summary')
        ask('답장을 영어로 작성하고 발송 전에 보여 줘.')
        page.wait_for_selector('.approval button')
        assert page.locator('article').count() == 2
        page.locator('.approval').scroll_into_view_if_needed()
        capture('approval')
        page.get_by_text('거절', exact=True).click()
        page.wait_for_selector('#send')
        assert '거절됨' in page.inner_text('.approval')
        ask('답장 발송 내용을 다시 검토할게.')
        page.locator('.approval button.primary').click()
        page.wait_for_selector('#send')
        assert '승인됨' in page.locator('.approval').last.inner_text()
        page.reload()
        page.wait_for_selector('#logo')
        sidebar()
        page.click('.row button:first-child')
        assert page.locator('article').count() == 3
        assert page.locator('.answer table').count() == 1
        sidebar()
        page.click('#fresh')
        page.select_option('#permission', 'ask')
        ask('폴더 확인')
        page.wait_for_selector('.approval button')
        assert '파일·폴더 정보 조회 · /sample/reports' in page.inner_text('.approval')
        assert not page.locator('.approval pre').is_visible()
        capture('command')
        page.click('.approval summary')
        assert 'ls -ld' in page.inner_text('.approval pre')
        page.get_by_text('거절', exact=True).click()
        page.wait_for_selector('#send')
        ask('patch')
        page.wait_for_selector('.approval button')
        page.click('#stop')
        page.get_by_text('중지됨').wait_for()
        ask('pwd')
        page.get_by_text('승인', exact=True).click()
        page.get_by_text('resume pwdaccept').wait_for()
        page.wait_for_selector('#send')
        page.select_option('#account', 'Sample Store')
        page.click('#options')
        page.select_option('#model','gpt-5.4')
        page.select_option('#effort','high')
        page.keyboard.press('Escape')
        for permission, policy in [('read','never'),('ask','untrusted'),('auto','on-request')]:
            page.select_option('#permission',permission)
            ask('options ' + permission)
            page.get_by_text(policy + '/gpt-5.4/high/Sample Store', exact=True).wait_for()
            page.wait_for_selector('#send')
        page.evaluate(r"""() => {
          const chats = JSON.parse(localStorage.sellerChats);
          chats[0].turns[0].events = [{type:'message', id:'x', text:
            '~~~html\n<b>code</b>\n~~~\n<img src=x onerror=alert(1)> <script>alert(1)</script> [bad](javascript:alert(1)) ![pixel](https://example.org/x)'}];
          localStorage.sellerChats = JSON.stringify(chats);
        }""")
        page.reload()
        page.wait_for_selector('#logo')
        sidebar()
        page.locator('.row button:first-child').first.click()
        answer = page.locator('.answer').first
        assert answer.locator('pre code').inner_text().strip() == '<b>code</b>'
        assert not answer.locator('img,script,a,b').count()
        ctx.close()
        page.video.save_as(OUT / f'flow-{width}.webm')


with tempfile.TemporaryDirectory() as folder, sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path='/usr/bin/chromium')
    for viewport in [(1440, 960), (390, 900)]:
        exercise(browser, *viewport, folder)
    browser.close()
