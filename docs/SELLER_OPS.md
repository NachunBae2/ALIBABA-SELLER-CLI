# Seller Ops (W3a)

## 영역 지도 (area map)

`alibaba-ops --company ID <area> <command>` and MCP `<area>_<command>` share one registry. Existing binaries remain unchanged.

| Area | New commands | Existing bin commands | Read/write |
|---|---|---|---|
| setup | `company init/get`, `docs add/list/get/remove` | `alibaba-manage` | read/write |
| flow | `create/get/list`, `step add/update/move/remove`, `validate/activate/deactivate` | `alibaba-accio` | read/write |
| sales | `ingest`, `case get/list/timeline`, `fields define/get`, `reply draft/send`, `doc-send`, `run event/get/list` | `alibaba-inquiry` | read/write |
| deal | `order create/get/list`, `quote create/get/list`, `official status` | `alibaba-manage` | read/write; status read-only |
| notify | `channel add/list/test`, `send`, `log` | — | mock read/write |
| ads | `report`, `campaigns` | `alibaba-data ads`, `alibaba-ads` | read-only |
| cert | `list` | `alibaba-manage` | read-only, unverified |
| report | `summary` | `alibaba-data` | read-only |
| listing | `connect/status`, `shipping`, `init/import`, `keywords import/list`, `plan/approve/run/reconcile`, `validate/upload/list/get` | — | 로컬 우선 OpenAPI 읽기/쓰기; 발행 이중 게이트 |

`setup status`, `setup check`, and `setup pricelist` are reserved for W3a-2.

`bin/alibaba-ops`와 `seller_ops_*` MCP 도구는 모두 `seller_ops.service.call`을 호출한다. 데이터는
`SELLER_OPS_HOME/<company_id>/ops.db`에 분리되며 실제 전송은 기본적으로 mock/preview이다.

## CLI examples

```sh
alibaba-ops --company synthetic setup company init
alibaba-ops --company synthetic setup docs add --file "$SELLER_OPS_HOME/synthetic/docs/intro.pdf" --kind brochure --title Intro
alibaba-ops --company synthetic sales ingest --input '{"inquiry_id":"i1","cid":"c1","message_id":"m1","sender":"fixture","timestamp":"2026-01-01T00:00:00Z","body":"Company: Example"}'
alibaba-ops --company synthetic deal order create --input '{"case_id":"case_ID","items":[{"sku":"S1","qty":"2","unit_price":"3.10","currency":"USD"}],"shipping_fee":{"amount":"1.00","currency":"USD"},"incoterm":"EXW","valid_until":"2026-02-01","idempotency_key":"order-1"}'
alibaba-ops --company synthetic report summary --input '{"start":"2026-01-01","end":"2026-01-31"}'
```

## MCP client

AI 연결 화면은 앱을 실행 중인 Python 인터프리터의 절대 경로(`sys.executable`)를
`command`로 사용한 설정을 생성한다. 서버 경로도 저장소 레이아웃에서 계산한 절대 경로로
`args`에 별도로 두므로, MCP 클라이언트를 저장소 밖에서 실행해도 서버를 찾을 수 있다.
이 자동 설정은 `accio/gateway-server/mcp_server.py`가 있는 **소스 checkout 실행**을 기준으로
한다. 설치 레이아웃 등에서 해당 파일을 찾지 못하면 잘못된 경로를 설정으로 내보내지 않고
`client_config: null`과 `mcp_server_not_found` 오류 및 수동 설정 안내를 화면과 API에 표시한다.

```json
{"mcpServers":{"seller-ops":{"command":"/absolute/path/to/python","args":["/path/to/accio/gateway-server/mcp_server.py"],"env":{"SELLER_OPS_HOME":"/private/seller-ops"}}}}
```

수동으로 설정할 때는 macOS/Linux에서 `command: "python3"`를 쓸 수 있다. Windows의
Python Launcher를 쓰면 `command: "py"`, `args: ["-3", "C:\\\\path\\\\to\\\\mcp_server.py"]`로
설정하고, launcher가 없으면 `command: "python"`과 서버 경로 `args`를 사용한다.

도구는 회사(`company_init/get`), 문서(`doc_add/list/get/remove/send`), 문의
(`case_ingest/get/list`), 추출(`field_define/case_extract`), 답변(`reply_draft/send`), 주문
(`order_draft_create/get/list`), 견적(`quote_create/get/list`), 플로우 편집/실행
(`flow_create/get/list`, `flow_step_add/update/move/remove`, `flow_validate/activate/deactivate`,
`flow_run_event`), 실행 조회(`run_get/list`, `case_timeline`), 분석(`analytics_summary`)을 각각
`seller_ops_<name>`으로 노출한다. `tools/list`의 `annotations.readOnlyHint`가 읽기/쓰기를 구분하고,
각 input schema는 `company_id`와 주요 필수 입력을 명시한다.

공식 주문 API는 아직 `unverified`이며 요청 필드와 네트워크 구현은 의도적으로 비워 두었다.

## 경량 상품 업로드

`listing connect`는 회사별 AppKey/AppSecret을 받아 OAuth 승인 URL을 만들며 비밀과 토큰은
`SELLER_OPS_HOME/<company>/listing/.credentials.json`(0600)에만 저장한다. `shipping`은 기존
EMS 포함 물류 템플릿을 선택할 뿐 새 템플릿을 만들지 않는다. `init`은 Products, Logistics,
Images, SKUs, _meta 시트가 든 `products.xlsx`와 로컬 DB를 만든다. 고객은 엑셀과 `images/`
폴더를 채우고 `import`로 행별 검증 결과를 먼저 본 뒤 `confirm:true`로 적용한다. `confirm`을
생략하거나 `false`로 지정하면 검증만 수행하고 로컬 상품 데이터도 변경하지 않는다. 무게, 재고,
가격 구간, MOQ, 카테고리 속성, 이미지 확장자/크기/존재 여부를 검사하며 준비 게이트를 통과한
상품만 다음 단계에 들어간다. Products 시트의 `language*`는 고객이 반드시 입력해야 하며 시스템은
언어를 추정하거나 자동으로 채우지 않는다. 워크북 계약 v2에서 이 열이 필수가 되었으므로 v1
워크북은 가져올 수 없다. 기존 파일의 값을 새로 만든 v2 템플릿으로 옮겨 다시 가져와야 한다.
가격, MOQ, 설명도 엑셀 값을 그대로 쓸 뿐 생성하지 않는다.

`keywords import`는 HotKeyword XLS(선택적 `xlrd`; 없으면 CSV 변환 안내), CSV, JSON을
정규화·블록리스트 적용 후 SQLite에 저장한다. `plan`은 상품 사실과 측정 키워드의 토큰 겹침만
사용해 draft 조합과 JSON/CSV 검토 파일을 만들고, `approve`가 승인한 조합만 pending이 된다.
`run`은 미등록 상품 우선 라운드로빈 큐, 상품별 직렬화, 기본 3 작업자, 일일 상한과 오류/인프라
중지 규칙을 적용한다. `upload`, `import`, `run`의 `confirm` 생략 또는 `false`는 로컬 상태를
바꾸지 않고 네트워크도 0회인 dry-run이다. 불명확한 발행 결과는 재전송하지 않고 `reconcile`에서
60분 뒤 release/adopt/ambiguous로 판정한다. 판정에 원격 목록이 필요하므로 `reconcile`의
`confirm` 생략 또는 `false`는 `/icbu/product/list` 읽기 전용 조회를 정확히 1회 수행하지만 원격
쓰기와 로컬 상태 변경은 하지 않으며 `applied:false`, `dry_run:true`를 반환한다. 자격 증명이
없으면 네트워크 요청 전에 명확한 오류로 중단한다. 일일 상한 예약에는 예약 당시의
UTC 날짜가 함께 저장되며 성공/adopt는 그 날짜의 성공 수로 전환하고 확정 실패/release는 그 날짜에
반환한다. 마이그레이션 전 예약처럼 날짜가 NULL인 행은 어느 날짜의 상한도 변경하지 않는다.

`upload`는 기본적으로 XML, 이미지 순서와 SHA256만 보여 주는 네트워크 없는 미리보기다.
실제 발행은 쓰기 확인 `confirm:true`와 `ALIBABA_SELLER_ALLOW_PUBLISH=owner-approved`가 모두
필요하다. 실제 계정 시험은 포함하지 않으며 HTTP 모의 시험만 허용한다.

```text
listing/
├── inbox/<product-key>/product.json
├── inbox/<product-key>/images/01.jpg
├── uploaded/
├── failed/
├── schema-cache/
├── products.xlsx
├── listing-plan.json
├── listing-plan.csv
├── product.schema.json
├── product.example.json
└── listing.db
```

경량판에는 LLM/임베딩 관련성 판정, 호스팅·공유 키워드 풀, 영상 결합, VLM 이미지 QA,
고객별 규칙 DB, 자동 삭제, 인증서·최종검토 영수증, lane quota와 메모리 게이팅을 넣지 않았다.

앱 HTML과 `/api`는 사용자 정의 필드를 포함한 변경 이력을 기본적으로 가린다.

MCP의 `sales_case_get`과 `sales_fields_get`은 로컬 에이전트 처리용이므로 주소와 전화 원문을 반환한다.

## 알림 채널과 신규 문의 감시

`notify channel-add`는 `slack`, `telegram`, `mock`을 지원한다.

Slack incoming webhook 또는 `chat.postMessage` 채널 ID를 `target`으로 지정한다.

Telegram은 `chat_id`를 `target`으로 지정한다.

비밀 원문 대신 허용 접두어를 사용한 `env:SELLER_OPS_SECRET_SLACK_A` 또는 `env:SELLER_OPS_SECRET_TELEGRAM_A` 형식의 `secret_ref`만 등록한다.

운영자는 해당 환경 변수에 토큰을 별도로 준비해야 한다.

기본 실행은 네트워크를 사용하지 않는 mock이며 실제 발송은 `SELLER_OPS_NOTIFY_LIVE=1`을 명시한 경우에만 허용된다.

`SELLER_OPS_NOTIFY_FAKE`와 `SELLER_OPS_NOTIFY_TEST_SLEEP_ZERO`는 합성 응답 파일과 대기 없는 재시도를 사용하는 시험 전용 환경 변수다.

시험 전용 가짜 전송기와 `SELLER_OPS_NOTIFY_LIVE=1`은 동시에 사용할 수 없다.

게이트웨이 작업 결과는 기본적으로 `accio/gateway-server/runs`에 저장되며 `SELLER_GW_RUNS`로 위치를 바꿀 수 있다.

신규 문의 감시는 상주 프로세스가 아니라 `sales watch --source snapshot.json --once true`로 한 번 실행한다.

cron 예시는 `*/5 * * * * alibaba-ops --company seller-a sales watch --source "$SELLER_OPS_HOME/seller-a/inbox/inquiries.json" --once true`이다.

launchd에서는 같은 명령을 `ProgramArguments`에 두고 `StartInterval`을 운영 정책에 맞게 설정한다.

소스 JSON은 완전한 경우 `{"complete":true,"items":[...]}`이고 페이지가 덜 읽힌 경우 `complete:false`로 표시한다.

불완전한 스냅샷은 `partial:true`를 반환하며 커서를 전진시키지 않는다.
