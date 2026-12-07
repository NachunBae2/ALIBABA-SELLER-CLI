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

`setup status`, `setup check`, and `setup pricelist` are reserved for W3a-2.

`bin/alibaba-ops`와 `seller_ops_*` MCP 도구는 모두 `seller_ops.service.call`을 호출한다. 데이터는
`SELLER_OPS_HOME/<company_id>/ops.db`에 분리되며 실제 전송은 기본적으로 mock/preview이다.

## CLI examples

```sh
alibaba-ops --company synthetic company_init
alibaba-ops --company synthetic docs add --file ./intro.pdf --kind brochure --title Intro
alibaba-ops --company synthetic case_ingest --input '{"inquiry_id":"i1","cid":"c1","message_id":"m1","sender":"fixture","timestamp":"2026-01-01T00:00:00Z","body":"Company: Example"}'
alibaba-ops --company synthetic order_draft_create --input '{"case_id":"case_ID","items":[{"sku":"S1","qty":"2","unit_price":"3.10","currency":"USD"}],"shipping_fee":{"amount":"1.00","currency":"USD"},"incoterm":"EXW","valid_until":"2026-02-01","idempotency_key":"order-1"}'
alibaba-ops --company synthetic analytics_summary --input '{"start":"2026-01-01","end":"2026-01-31"}'
```

## MCP client

```json
{"mcpServers":{"seller-ops":{"command":"python3","args":["/path/to/accio/gateway-server/mcp_server.py"],"env":{"SELLER_OPS_HOME":"/private/seller-ops"}}}}
```

도구는 회사(`company_init/get`), 문서(`doc_add/list/get/remove/send`), 문의
(`case_ingest/get/list`), 추출(`field_define/case_extract`), 답변(`reply_draft/send`), 주문
(`order_draft_create/get/list`), 견적(`quote_create/get/list`), 플로우 편집/실행
(`flow_create/get/list`, `flow_step_add/update/move/remove`, `flow_validate/activate/deactivate`,
`flow_run_event`), 실행 조회(`run_get/list`, `case_timeline`), 분석(`analytics_summary`)을 각각
`seller_ops_<name>`으로 노출한다. `tools/list`의 `annotations.readOnlyHint`가 읽기/쓰기를 구분하고,
각 input schema는 `company_id`와 주요 필수 입력을 명시한다.

공식 주문 API는 아직 `unverified`이며 요청 필드와 네트워크 구현은 의도적으로 비워 두었다.
