from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import call, patch


PATH = Path(__file__).resolve().parents[1] / 'accio' / 'gateway-server' / 'mcp_server.py'
SPEC = importlib.util.spec_from_file_location('seller_mcp_server', PATH)
MCP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MCP)


def body(answer):
    return json.loads(answer['content'][0]['text'])


def tool(name, **arguments):
    return MCP.dispatch({'method': 'tools/call', 'params': {'name': name, 'arguments': arguments}})


class McpCoverage(unittest.TestCase):
    def test_tools_list_has_each_cli_group_and_async_result(self):
        tools = MCP.dispatch({'method': 'tools/list'})['tools']
        names = {tool['name'] for tool in tools}
        self.assertEqual(names, {'seller_central_read', 'seller_cli',
                                'seller_ads_locked', 'seller_central_result', 'seller_onboarding_status',
                                'seller_onboarding_guidance', 'seller_weekly_ads', 'seller_weekly_report',
                                'seller_campaigns'})
        self.assertEqual(len(tools), len(names))
        for entry in tools:
            if entry['name'] in MCP.TASK_TOOLS:
                self.assertTrue(entry['annotations']['readOnlyHint'])
                self.assertFalse(entry['inputSchema']['additionalProperties'])
        programs = next(t for t in tools if t['name'] == 'seller_cli')['inputSchema']['properties']['program']['enum']
        self.assertEqual(set(programs), {'data', 'inquiry', 'manage', 'accio', 'ads'})

    def test_ads_write_and_campaign_create_are_exit_69_without_execution(self):
        for command in ('campaign create', 'campaign set-budget'):
            answer = MCP.dispatch({'method': 'tools/call', 'params': {
                'name': 'seller_ads_locked',
                'arguments': {'command': command, 'account': 'fixture', 'confirm': True}}})
            self.assertTrue(answer['isError'])
            self.assertEqual(body(answer)['rc'], 69)
            self.assertEqual(body(answer)['reason'], 'ads_write_locked')

    def test_write_groups_require_literal_confirm_true(self):
        for program, command in (('manage', 'products hide'), ('inquiry', 'reply'),
                                 ('inquiry', 'flow'), ('data', 'auth refresh')):
            answer = MCP.grouped_cli({'program': program, 'command': command,
                                      'account': 'fixture', 'confirm': False})
            self.assertTrue(answer['isError'])
            self.assertEqual(body(answer)['reason'], 'confirm_true_required')

    def test_ads_group_is_locked_before_cli_lookup(self):
        answer = MCP.grouped_cli({'program': 'ads', 'command': 'campaign create',
                                  'account': 'fixture', 'confirm': True})
        self.assertEqual(body(answer)['rc'], 69)


class SellerTasks(unittest.TestCase):
    week = {'account': 'fixture', 'start': '2026-01-04', 'end': '2026-01-10'}

    def test_onboarding_uses_only_certification_read_and_guidance_uses_no_cli(self):
        fixture = {'certifications_list': [{'certStatus': 'fixture-status', 'certExistStatus': 'fixture-exists'}]}
        with patch.object(MCP, 'read', return_value=MCP.result({'data': fixture})) as read:
            self.assertEqual(body(tool('seller_onboarding_status', account='fixture'))['data'], fixture)
            read.assert_called_once_with({'command': 'certifications list', 'account': 'fixture'})
        with patch.object(MCP, 'cli_argv') as cli:
            guidance = body(tool('seller_onboarding_guidance'))
            self.assertTrue(guidance['success'])
            self.assertEqual(guidance['skill_uri'], 'skill://seller-onboarding/SKILL.md')
            self.assertIn('Compliance Management', guidance['guidance'])
            cli.assert_not_called()

    def test_ads_uses_only_ads_report_for_the_given_week(self):
        with patch.object(MCP, 'read', return_value=MCP.result({'state': 'running', 'job_id': 'aaaaaaaaaaaa'})) as read:
            self.assertEqual(body(tool('seller_weekly_ads', **self.week))['state'], 'running')
            read.assert_called_once_with({'command': 'ads report', **self.week}, require_full_week=True)

    def test_ads_accepts_any_consecutive_seven_days_and_preserves_dates(self):
        monday_week = {'account': 'fixture', 'start': '2026-11-30', 'end': '2026-12-06'}
        with patch.object(MCP, 'read', return_value=MCP.result({'state': 'running', 'job_id': 'aaaaaaaaaaaa'})) as read:
            self.assertEqual(body(tool('seller_weekly_ads', **monday_week))['state'], 'running')
            read.assert_called_once_with({'command': 'ads report', **monday_week}, require_full_week=True)

    def test_clipped_ads_week_is_an_error_that_preserves_rows_inline_and_on_disk(self):
        fixture = {'account_day': [{'date': self.week['start'], 'clicks': 4}]}
        proc = subprocess.CompletedProcess([], 0, json.dumps(fixture), '주의: 아직 집계 전이라 종료일을 자름')
        self.addCleanup(MCP.JOBS.clear)
        with tempfile.TemporaryDirectory() as runs, \
             patch.object(MCP, 'cli_argv', return_value=('node', str(PATH))), \
             patch.object(MCP, 'RUNS', runs), \
             patch.object(MCP.subprocess, 'run', return_value=proc):
            for limit in (MCP.INLINE_LIMIT, 1):
                with self.subTest(inline_limit=limit), patch.object(MCP, 'INLINE_LIMIT', limit):
                    answer = tool('seller_weekly_ads', **self.week)
                    contents = body(answer)
                    self.assertTrue(answer['isError'])
                    self.assertEqual(contents['state'], 'done')
                    self.assertFalse(contents['success'])
                    self.assertEqual(contents['reason'], 'period_clipped')
                    saved = json.loads((Path(runs) / (contents['job_id'] + '.json')).read_text(encoding='utf-8'))
                    self.assertEqual(saved['data'], fixture)
                    self.assertEqual(saved['reason'], 'period_clipped')
                    if limit == 1:
                        self.assertEqual(contents['result_file'], str(Path(runs) / (contents['job_id'] + '.json')))
                    else:
                        self.assertEqual(contents['data'], fixture)

    def test_missing_date_metadata_is_primary_full_week_failure_signal(self):
        fixture = {'account_day': [], 'missing_dates': ['2026-01-10'], 'incomplete': True,
                   'reason': 'partial_period'}
        proc = subprocess.CompletedProcess([], 0, json.dumps(fixture), '')
        with patch.object(MCP.subprocess, 'run', return_value=proc):
            out = MCP.execute_cli(['node', str(PATH)], require_full_week=True)
        self.assertFalse(out['success'])
        self.assertTrue(out['incomplete'])
        self.assertEqual(out['reason'], 'partial_period')

    def test_tasks_refuse_extra_missing_and_malformed_arguments_before_cli_lookup(self):
        with patch.object(MCP, 'cli_argv') as cli:
            self.assertEqual(body(tool('seller_onboarding_status'))['reason'], 'bad_arguments')
            self.assertEqual(body(tool('seller_onboarding_status', account='fixture', confirm=True))['reason'],
                             'bad_arguments')
            self.assertEqual(body(tool('seller_weekly_ads', **dict(self.week, account='--yes')))['reason'],
                             'account_refused')
            for end in ('2026-1-10', '2026-01-11', '2026-01-01', '2026-02-30'):
                for name in ('seller_weekly_ads', 'seller_weekly_report'):
                    self.assertEqual(body(tool(name, **dict(self.week, end=end)))['reason'],
                                     'seven_day_range_required')
            cli.assert_not_called()

    def test_report_refuses_a_missing_allowlist_source(self):
        with patch.object(MCP, 'read_commands', return_value={'ads report', 'inquiries stats'}), \
             patch.object(MCP, 'cli_argv') as cli:
            answer = tool('seller_weekly_report', **self.week)
            self.assertTrue(answer['isError'])
            self.assertEqual(body(answer)['reason'], 'not_a_read_command')
            cli.assert_not_called()

    def test_report_runs_the_fixed_sources_and_keeps_partial_failures(self):
        ads = [{'date': '2026-01-04', 'clicks': 0}]
        responses = [
            {'success': True, 'rc': 0, 'data': {'account_day': ads, 'campaign_day': []}, 'stderr': ''},
            {'success': False, 'rc': 5, 'data': {'store_summary': []}},
            {'success': True, 'rc': 0, 'data': {'inquiry_stats': []}, 'stderr': ''},
        ]
        with tempfile.TemporaryDirectory() as runs, \
             patch.object(MCP, 'cli_argv', return_value=('node', str(PATH))), \
             patch.object(MCP, 'RUNS', runs), \
             patch.object(MCP, 'execute_cli', side_effect=responses) as run:
            try:
                answer = tool('seller_weekly_report', **self.week)
                contents = body(answer)
                self.assertEqual(contents['state'], 'done')
                self.assertTrue(answer['isError'])
                self.assertEqual(contents['data']['requested_period'], {'start': self.week['start'], 'end': self.week['end']})
                self.assertEqual(contents['data']['sections'], {
                    'account_day': {'source': 'ads report', 'success': True, 'rc': 0, 'rows': ads,
                                    'account_spend_basis': 'campaign_day sum (account tables overlap by source_table)',
                                    'campaign_day': []},
                    'store_summary': {'source': 'store summary', 'success': False, 'rc': 5,
                                      'rows': None, 'reason': 'read_failed'},
                    'inquiry_stats': {'source': 'inquiries stats', 'success': True, 'rc': 0, 'rows': []},
                })
                flags = ['--account', 'fixture', '--transport', 'api', '--json',
                         '--start', self.week['start'], '--end', self.week['end']]
                self.assertEqual(run.call_args_list, [
                    call(['node', str(PATH), 'ads', 'report', *flags]),
                    call(['node', str(PATH), 'store', 'summary', *flags]),
                    call(['node', str(PATH), 'inquiries', 'stats', *flags]),
                ])
                self.assertEqual(body(tool('seller_central_result', job_id=contents['job_id'])), contents)
            finally:
                MCP.JOBS.clear()

    def test_report_passes_a_monday_to_sunday_period_to_every_source(self):
        monday_week = {'account': 'fixture', 'start': '2026-11-30', 'end': '2026-12-06'}
        response = {'success': True, 'rc': 0, 'data': {}, 'stderr': ''}
        with patch.object(MCP, 'cli_argv', return_value=('node', str(PATH))), \
             patch.object(MCP, 'start_job', return_value=('job', MCP.result({'state': 'running'}))) as start:
            self.assertEqual(body(tool('seller_weekly_report', **monday_week))['state'], 'running')
            start.assert_called_once_with(unittest.mock.ANY, 'seller_weekly_report', MCP.weekly_report,
                                          'node', str(PATH), 'fixture', '2026-11-30', '2026-12-06')
        with patch.object(MCP, 'execute_cli', return_value=response) as run:
            MCP.weekly_report('node', str(PATH), **monday_week)
        flags = ['--account', 'fixture', '--transport', 'api', '--json',
                 '--start', '2026-11-30', '--end', '2026-12-06']
        self.assertEqual(run.call_args_list, [
            call(['node', str(PATH), 'ads', 'report', *flags]),
            call(['node', str(PATH), 'store', 'summary', *flags]),
            call(['node', str(PATH), 'inquiries', 'stats', *flags]),
        ])

    def test_report_distinguishes_a_clipped_period_from_a_missing_table(self):
        responses = [
            {'success': True, 'rc': 0, 'data': {'account_day': []}, 'stderr': '주의: 아직 집계 전'},
            {'success': True, 'rc': 0, 'data': {}, 'stderr': ''},
            {'success': True, 'rc': 0, 'data': {'inquiry_stats': []}, 'stderr': ''},
        ]
        with patch.object(MCP, 'execute_cli', side_effect=responses):
            out = MCP.weekly_report('node', 'fixture.mjs', **self.week)
        self.assertFalse(out['success'])
        self.assertEqual(out['data']['sections']['account_day']['reason'], 'period_clipped')
        self.assertEqual(out['data']['sections']['store_summary']['reason'], 'missing_table')

    def test_report_preserves_zero_notices_and_marks_rc3_incomplete(self):
        responses = [
            {'success': True, 'rc': 0, 'data': {'account_day': [], 'campaign_day': []},
             'stderr': '안내: 이 기간 광고 일별표 0행 — 광고 기록 없음'},
            {'success': False, 'rc': 3, 'data': {'store_summary': []}, 'stderr': ''},
            {'success': True, 'rc': 0, 'data': {'inquiry_stats': []},
             'stderr': '안내: 광고비·클릭 0'},
        ]
        with patch.object(MCP, 'execute_cli', side_effect=responses):
            out = MCP.weekly_report('node', 'fixture.mjs', **self.week)
        self.assertEqual(out['data']['sections']['account_day']['notices'],
                         ['안내: 이 기간 광고 일별표 0행 — 광고 기록 없음'])
        self.assertEqual(out['data']['sections']['inquiry_stats']['notices'], ['안내: 광고비·클릭 0'])
        self.assertEqual(out['data']['sections']['store_summary']['reason'], 'incomplete_or_auth')

    def test_consecutive_seven_days_are_allowed_regardless_of_weekday(self):
        with patch.object(MCP, 'cli_argv', return_value=('node', str(PATH))), \
             patch.object(MCP, 'start_job', return_value=('job', MCP.result({'state': 'running'}))) as start:
            answer = tool('seller_weekly_report', account='fixture', start='2026-01-05', end='2026-01-11')
            self.assertEqual(body(answer)['state'], 'running')
            start.assert_called_once()

    def test_sunday_to_saturday_preset_range_remains_allowed(self):
        sunday_week = {'account': 'fixture', 'start': '2026-11-29', 'end': '2026-12-05'}
        with patch.object(MCP, 'read', return_value=MCP.result({'state': 'running'})) as read:
            self.assertEqual(body(tool('seller_weekly_ads', **sunday_week))['state'], 'running')
            read.assert_called_once_with({'command': 'ads report', **sunday_week}, require_full_week=True)

    def test_six_and_eight_day_ranges_are_rejected(self):
        with patch.object(MCP, 'cli_argv') as cli:
            for end in ('2026-12-05', '2026-12-07'):
                for name in ('seller_weekly_ads', 'seller_weekly_report'):
                    with self.subTest(name=name, end=end):
                        answer = tool(name, account='fixture', start='2026-11-30', end=end)
                        self.assertEqual(body(answer)['reason'], 'seven_day_range_required')
            cli.assert_not_called()

    def test_campaign_task_joins_allowlisted_reads_by_campaign_id(self):
        responses = [
            {'success': True, 'rc': 0, 'data': {'campaigns': [{'campaign_id': 'c1', 'title': 'fixture'}]}, 'stderr': ''},
            {'success': True, 'rc': 0, 'data': {'campaign_day': [{'campaign_id': 'c1', 'clicks': 2}]}, 'stderr': ''},
        ]
        with patch.object(MCP, 'execute_cli', side_effect=responses):
            out = MCP.campaign_report('node', 'fixture.mjs', 'fixture', '2026-01-01', '2026-01-31')
        self.assertTrue(out['success'])
        self.assertEqual(out['data']['campaigns'][0]['campaign_day'][0]['clicks'], 2)
        self.assertEqual(out['data']['sources'], ['ads campaigns', 'ads report'])

    def test_campaign_without_daily_rows_has_unknown_spend(self):
        responses = [
            {'success': True, 'rc': 0, 'data': {'campaigns': [{'campaign_id': 'c1'}]}, 'stderr': ''},
            {'success': True, 'rc': 0, 'data': {'campaign_day': []}, 'stderr': ''},
        ]
        with patch.object(MCP, 'execute_cli', side_effect=responses):
            out = MCP.campaign_report('node', 'fixture.mjs', 'fixture', '2026-01-01', '2026-01-07')
        campaign = out['data']['campaigns'][0]
        self.assertIsNone(campaign['period_spend'])
        self.assertEqual(campaign['period_spend_reason'], 'no_raw_rows')

    def test_campaign_spend_is_currency_safe_and_timeout_is_preserved(self):
        responses = [
            {'success': True, 'rc': 0, 'data': {'campaigns': [{'campaign_id': 'c1'}]}, 'stderr': ''},
            {'success': True, 'rc': 0, 'data': {'campaign_day': [
                {'campaign_id': 'c1', 'spend': 10, 'spend_currency': 'USD'},
                {'campaign_id': 'c1', 'spend': 20, 'spend_currency': 'CNY'},
                {'campaign_id': 'c1', 'spend': None, 'spend_currency': ''}]}, 'stderr': ''},
        ]
        with patch.object(MCP, 'execute_cli', side_effect=responses):
            campaign = MCP.campaign_report('node', 'fixture', 'fixture', '2026-01-01', '2026-01-07')['data']['campaigns'][0]
        self.assertIsNone(campaign['period_spend'])
        self.assertEqual(campaign['period_spend_by_currency'], {'CNY': 20, 'USD': 10})
        self.assertEqual(campaign['period_spend_unknown_currency_rows'], 1)
        self.assertEqual(campaign['period_spend_missing_cost_rows'], 0)
        timeout = {'success': False, 'rc': 124, 'reason': 'timeout', 'stderr': 'fixture timeout', 'data': None}
        with patch.object(MCP, 'execute_cli', side_effect=[timeout, timeout]):
            out = MCP.campaign_report('node', 'fixture', 'fixture', '2026-01-01', '2026-01-07')
        self.assertEqual(out['data']['source_failures']['ads report'], {
            'success': False, 'rc': 124, 'reason': 'timeout', 'stderr': 'fixture timeout'})

    def test_rc3_reason_distinguishes_auth_range_and_unknown(self):
        for stderr, expected in [('{"auth_reason":"session_expired"}', 'auth_failed'),
                                 ('range tables short of totalRows: 1', 'incomplete'),
                                 ('{"rangeIncomplete" :  true}', 'incomplete'),
                                 ('--login 없이 재실행', 'incomplete_or_auth'),
                                 ('date range is fixture', 'incomplete_or_auth')]:
            failed = {'success': False, 'rc': 3, 'data': {'account_day': []}, 'stderr': stderr}
            ok = {'success': True, 'rc': 0, 'data': {}, 'stderr': ''}
            with patch.object(MCP, 'execute_cli', side_effect=[failed, ok, ok]):
                section = MCP.weekly_report('node', 'fixture', **self.week)['data']['sections']['account_day']
            self.assertEqual(section['reason'], expected)
            if expected == 'auth_failed':
                self.assertEqual(section['auth_reason'], 'session_expired')

    def test_rc3_rejects_unstructured_auth_reasons_without_forwarding_them(self):
        for value in (['session_expired'], {'reason': 'session_expired'}, 3, 'Bad Reason!'):
            failed = {'success': False, 'rc': 3, 'data': {'account_day': []},
                      'stderr': json.dumps({'auth_reason': value})}
            ok = {'success': True, 'rc': 0, 'data': {}, 'stderr': ''}
            with self.subTest(value=value), patch.object(MCP, 'execute_cli', side_effect=[failed, ok, ok]):
                section = MCP.weekly_report('node', 'fixture', **self.week)['data']['sections']['account_day']
            self.assertEqual(section['reason'], 'incomplete_or_auth')
            self.assertNotIn('auth_reason', section)

    def test_missing_cost_is_structured_and_stderr_secrets_are_redacted(self):
        responses = [
            {'success': False, 'rc': 3, 'reason': 'fixture', 'data': {'campaigns': []},
             'stderr': r'C:\Users\alice\dump token=abc cookie = yummy secret=hush'},
            {'success': True, 'rc': 0, 'data': {'campaign_day': [
                {'campaign_id': 'c1', 'spend': 10, 'spend_currency': 'USD'},
                {'campaign_id': 'c1', 'spend': None, 'cost_reason': 'missing_cost'}]}, 'stderr': ''},
        ]
        with patch.object(MCP, 'execute_cli', side_effect=responses):
            out = MCP.campaign_report('node', 'fixture', 'fixture', '2026-01-01', '2026-01-07')
        campaign = next(row for row in out['data']['campaigns'] if row['campaign_id'] == 'c1')
        self.assertIsNone(campaign['period_spend'])
        self.assertEqual(campaign['period_spend_missing_cost_rows'], 1)
        stderr = out['data']['source_failures']['ads campaigns']['stderr']
        self.assertNotIn('alice', stderr)
        for secret in ('abc', 'yummy', 'hush'):
            self.assertNotIn(secret, stderr)


class JobFailures(unittest.TestCase):
    fixture_message = 'fixture exception text'
    job = 'bbbbbbbbbbbb'

    def assert_done_failure(self, response, reason):
        contents = body(response)
        self.assertTrue(response['isError'])
        self.assertEqual(contents['state'], 'done')
        self.assertFalse(contents['success'])
        self.assertEqual(contents['reason'], reason)
        self.assertNotIn('result_file', contents)
        self.assertNotIn(self.fixture_message, json.dumps(response))

    def test_operation_exception_completes_and_can_be_polled(self):
        def fail():
            raise RuntimeError(self.fixture_message)

        self.addCleanup(MCP.JOBS.clear)
        with tempfile.TemporaryDirectory() as runs, patch.object(MCP, 'RUNS', runs), patch.object(MCP, 'WAIT', 2):
            _, answer = MCP.start_job(self.job, 'fixture', fail)
            self.assert_done_failure(answer, 'RuntimeError')
            self.assertEqual(tool('seller_central_result', job_id=self.job), answer)
            saved = (Path(runs) / (self.job + '.json')).read_text(encoding='utf-8')
            self.assertEqual(json.loads(saved), body(answer))
            self.assertNotIn(self.fixture_message, saved)

    def test_result_persistence_exception_completes_without_a_partial_file(self):
        self.addCleanup(MCP.JOBS.clear)
        with tempfile.TemporaryDirectory() as runs, patch.object(MCP, 'RUNS', runs), patch.object(MCP, 'WAIT', 2), \
             patch.object(MCP.json, 'dump', side_effect=RuntimeError(self.fixture_message)):
            _, answer = MCP.start_job(self.job, 'fixture', lambda: {'success': True, 'data': ['fixture']})
            self.assert_done_failure(answer, 'RuntimeError')
            self.assertEqual(tool('seller_central_result', job_id=self.job), answer)
            self.assertEqual(list(Path(runs).iterdir()), [])

    def test_small_result_stays_inline_on_file_write_error(self):
        self.addCleanup(MCP.JOBS.clear)
        result = {'success': True, 'rc': 0, 'data': ['fixture']}
        with tempfile.TemporaryDirectory() as runs, patch.object(MCP, 'RUNS', runs), patch.object(MCP, 'WAIT', 2), \
             patch.object(MCP.os, 'replace', side_effect=PermissionError(self.fixture_message)):
            _, answer = MCP.start_job(self.job, 'fixture', lambda: result)
            contents = body(answer)
            self.assertFalse(answer['isError'])
            self.assertEqual(contents['state'], 'done')
            self.assertEqual({key: contents[key] for key in result}, result)
            self.assertNotIn('reason', contents)
            self.assertNotIn('result_file', contents)
            self.assertNotIn(self.fixture_message, json.dumps(answer))
            self.assertEqual(tool('seller_central_result', job_id=self.job), answer)
            self.assertEqual(list(Path(runs).iterdir()), [])

    def test_large_result_reports_file_write_error_without_a_file_reference(self):
        self.addCleanup(MCP.JOBS.clear)
        with tempfile.TemporaryDirectory() as runs, patch.object(MCP, 'RUNS', runs), patch.object(MCP, 'WAIT', 2), \
             patch.object(MCP, 'INLINE_LIMIT', 1), \
             patch.object(MCP.os, 'replace', side_effect=PermissionError(self.fixture_message)):
            _, answer = MCP.start_job(self.job, 'fixture', lambda: {'success': True, 'rc': 0, 'data': ['fixture']})
            self.assert_done_failure(answer, 'runs_file_failed')
            self.assertIsNone(body(answer)['rc'])
            self.assertEqual(tool('seller_central_result', job_id=self.job), answer)
            self.assertEqual(list(Path(runs).iterdir()), [])


class SkillsOverMcp(unittest.TestCase):
    def test_skill_discovery_get_and_read_over_stdio(self):
        skill_names = ('seller-onboarding', 'seller-weekly-ads', 'seller-weekly-report')
        uris = [f'skill://{name}/SKILL.md' for name in skill_names]
        requests = [
            ('initialize', {'protocolVersion': '2025-06-18'}),
            ('skills/list', {}),
            ('resources/list', {}),
            *((method, {'uri': uri}) for uri in uris for method in ('skills/get', 'resources/read')),
            ('skills/get', {'uri': 'skill://seller-onboarding'}),
            ('resources/read', {'uri': 'skill://seller-onboarding/../commands.json'}),
            ('resources/read', {'uri': []}),
        ]
        proc = subprocess.run(
            [sys.executable, str(PATH)], check=True, text=True, capture_output=True, timeout=10,
            input=''.join(json.dumps({'jsonrpc': '2.0', 'id': i, 'method': method, 'params': params}) + '\n'
                          for i, (method, params) in enumerate(requests)),
        )
        answers = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual([answer['id'] for answer in answers], list(range(len(requests))))
        self.assertEqual(answers[0]['result']['capabilities'],
                         {'tools': {}, 'resources': {}, 'extensions': {'io.modelcontextprotocol/skills': {}}})
        skills = answers[1]['result']['skills']
        self.assertEqual([entry['uri'] for entry in skills], uris)
        self.assertEqual([entry['uri'] for entry in answers[2]['result']['resources']], uris)
        for i, (name, uri, entry) in enumerate(zip(skill_names, uris, skills)):
            self.assertEqual(answers[3 + 2 * i]['result']['skill'], entry)
            content, = answers[4 + 2 * i]['result']['contents']
            self.assertEqual(content['uri'], uri)
            self.assertEqual(content['mimeType'], 'text/markdown')
            raw = (PATH.parents[2] / 'skills' / name / 'SKILL.md').read_bytes()
            self.assertEqual(content['text'].encode('utf-8'), raw)
            head = content['text'].split('---', 2)[1].strip().splitlines()
            self.assertEqual(entry['frontmatter'], {key: json.loads(value) for key, value in
                                                    (line.split(': ', 1) for line in head)})
            self.assertEqual(set(entry['frontmatter']), {'name', 'description'})
            self.assertEqual(entry['frontmatter']['name'], name)
            self.assertEqual(entry['resources'], [{'uri': uri, 'digest': 'sha256:' + sha256(raw).hexdigest(),
                                                   'size': len(raw)}])
            self.assertNotRegex(content['text'], r'(?m)^\s*(allowed-tools|hooks|model):|!\x60|(^|\s)@[\w./-]+')
        self.assertEqual([answer['error']['code'] for answer in answers[-3:]], [-32602] * 3)


if __name__ == '__main__':
    unittest.main()
