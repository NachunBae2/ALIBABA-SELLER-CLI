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
                                'seller_onboarding_guidance', 'seller_weekly_ads', 'seller_weekly_report'})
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
            read.assert_called_once_with({'command': 'ads report', **self.week})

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
                    'account_day': {'source': 'ads report', 'success': True, 'rc': 0, 'rows': ads},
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
