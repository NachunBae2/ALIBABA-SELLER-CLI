"""Run with --aside for the synthetic chat smoke test, or Playwright for full videos."""
import os
import re
import sys
from pathlib import Path
import subprocess
import tempfile

OUT = Path("docs/evidence/seller-agent")
OUT.mkdir(parents=True, exist_ok=True)
fixture = """
import { createSellerBridge } from './lib/codex-local.mjs';
import { spawn } from 'node:child_process';
const bridge = await createSellerBridge({port:0,accountsFile:process.env.FIXTURE,
  launch:()=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'],{env:{}})});
process.stdout.write(bridge.url+'\\n');
process.stdin.on('end',async()=>await bridge.close()).resume();
"""


def exercise(browser, width, height, folder):
    accounts = Path(folder) / 'accounts.json'
    accounts.write_text('{"Studio Seoul":{}}')
    size = {'width': width, 'height': height}
    with subprocess.Popen(['node', '--input-type=module', '-e', fixture],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, 'FIXTURE': str(accounts), 'AMY_ACCOUNT': 'Studio Seoul'}) as server:
        ctx = browser.new_context(viewport=size, record_video_dir=folder, record_video_size=size,
                                  reduced_motion='reduce', color_scheme='light')
        page = ctx.new_page()
        page.set_default_timeout(5000)
        page.goto(server.stdout.readline().strip())
        page.wait_for_selector('#question:enabled')
        assert not page.evaluate('location.hash || document.cookie || sessionStorage.bridge')
        assert not page.locator('article, #settingsTab').count()

        def capture(name):
            page.mouse.move(0, 0)
            page.wait_for_timeout(600)
            assert page.evaluate('''[document.body,document.documentElement,...document.querySelectorAll("main,#log,form,footer")].every(e=>e.scrollWidth<=e.clientWidth)''')
            if page.locator('#confirm').is_visible():
                assert not page.locator('#compose').is_visible()
            else:
                assert page.locator('#compose').is_visible()
            page.screenshot(path=OUT / f'{name}-{width}.png')

        def ask(text):
            page.fill('#question', text)
            page.click('#send')

        def sidebar():
            if width == 390:
                page.click('#menu')

        capture('new')
        ask('오늘 미답변 문의가 몇 건이야?')
        page.locator('article > details > summary').filter(has_text=re.compile(r'생각 중…|도구 \d+개')).first.wait_for()
        page.wait_for_selector('.answer table')
        page.wait_for_selector('#send')
        answer = page.locator('.answer').first
        assert 'Studio Seoul 계정' in answer.inner_text()
        assert answer.locator('tbody tr').count() == 2
        assert answer.locator('strong').inner_text() == '3건'
        assert answer.locator('li code').inner_text() == '--unread'
        assert answer.locator('a').get_attribute('href') == 'https://example.org/'
        assert not page.locator('details[open]').count()
        assert page.locator('#question').get_attribute('placeholder') == '답글'
        page.click('article > details > summary')
        page.click('details details summary')
        assert '미답변 문의 3건' in page.inner_text('details details pre')
        capture('chat')
        page.click('article > details > summary')
        for label in ['첫 답장', '자료 전달', '견적']:
            ask(label + ' 작성해줘')
            page.wait_for_selector('#confirm .primary')
            assert label in page.inner_text('#confirm')
            page.get_by_text('다른 지시', exact=True).click()
            assert page.input_value('#question') == label + ' 작성해줘'
            ask(label + ' 작성해줘')
            page.locator('#confirm .primary').click()
            page.locator('#confirm .primary').click()
            assert '보내기' in page.inner_text('#confirm')
            if label == '첫 답장':
                capture('approval')
            page.locator('#confirm .primary').click()
            assert '실제 발송 없음' in page.locator('.tool-card').last.inner_text()
        page.reload()
        page.wait_for_selector('#question:enabled')
        sidebar()
        page.locator('.row button:first-child').first.click()
        assert page.locator('.answer table').count() == 1
        sidebar()
        page.click('#fresh')
        assert page.input_value('#permission') == 'read'
        assert page.locator('#permission option').count() == 1
        page.click('#options')
        page.select_option('#effort','high')
        page.get_by_role('radio', name='gpt-5.4').click()
        page.keyboard.press('Escape')
        ask('options read')
        page.get_by_role('log').get_by_text('never/gpt-5.4/high/Studio Seoul', exact=True).wait_for()
        page.wait_for_selector('#send')
        capture('command')
        page.evaluate(r"""() => {
          const chats = JSON.parse(localStorage.sellerChats);
          chats[0].turns[0].events = [{type:'message', id:'x', text:
            '~~~html\n<b>code</b>\n~~~\n<img src=x onerror=alert(1)> <script>alert(1)</script> [bad](javascript:alert(1)) ![pixel](https://example.org/x)'}];
          localStorage.sellerChats = JSON.stringify(chats);
        }""")
        page.reload()
        page.wait_for_selector('#question:enabled')
        sidebar()
        page.locator('.row button:first-child').first.click()
        answer = page.locator('.answer').first
        assert answer.locator('pre code').inner_text().strip() == '<b>code</b>'
        assert not answer.locator('img,script,a,b').count()
        ctx.close()
        page.video.save_as(OUT / f'flow-{width}.webm')


def capture_aside(folder):
    """Smoke test the live progress label and the final answer in an existing Aside browser."""
    import base64
    import json
    accounts = Path(folder) / 'accounts.json'
    accounts.write_text('{"Studio Seoul":{}}')
    with subprocess.Popen(['node', '--input-type=module', '-e', fixture],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, 'FIXTURE': str(accounts), 'AMY_ACCOUNT': 'Studio Seoul'}) as server:
        url = server.stdout.readline().strip()
        code = r"""
const tab = await openTab(URL_PLACEHOLDER);
try {
  await tab.setViewportSize({width:1440,height:900});
  await tab.locator('#question:enabled').waitFor({timeout:5000});
  await tab.locator('#question').fill('오늘 미답변 문의가 몇 건이야?');
  await tab.locator('#send').click();
  await tab.locator('article > details > summary').filter({hasText:/생각 중…|도구 \d+개/}).first().waitFor({timeout:5000});
  await tab.locator('.answer table').waitFor({timeout:5000});
  if (await tab.locator('.answer tbody tr').count() !== 2) throw Error('answer rows');
  display(await tab.screenshot());
  for (const label of ['첫 답장','자료 전달','견적']) {
    await tab.locator('#question').fill(label+' 작성해줘');
    await tab.locator('#send').click();
    for (const action of ['승인 요청','최종 확인','보내기']) {
      const button = tab.locator('#confirm .primary').filter({hasText:action});
      await button.click({timeout:3000});
    }
    if (!(await tab.locator('.tool-card').last().innerText()).includes('실제 발송 없음')) throw Error('simulation');
  }
} finally { await closeTab(tab); }
"""
        result = subprocess.run(['aside', 'repl', '--account', 'u0', '--host', 'local', '--agent', 'chatgpt', '--json', '--file', '-', '--title', 'Amy synthetic capture'],
                                input=code.replace('URL_PLACEHOLDER', json.dumps(url)), text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError('Aside capture failed. Check the local browser connection and progress label.')
        image = next(item for item in json.loads(result.stdout)['run']['content'] if item['type'] == 'image')
        (OUT / 'chat-aside.jpg').write_bytes(base64.b64decode(image['data']))


if '--aside' in sys.argv:
    with tempfile.TemporaryDirectory() as folder:
        capture_aside(folder)
    sys.exit(0)

from playwright.sync_api import sync_playwright

with tempfile.TemporaryDirectory() as folder, sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path='/usr/bin/chromium')
    for viewport in [(1440, 960), (390, 900)]:
        exercise(browser, *viewport, folder)
    browser.close()
