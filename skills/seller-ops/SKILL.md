# Seller Ops agent workflow

운영자 요청은 `company_init` → `setup_check(account, mock)` → 승인된 `docs_add`와
`pricelist_set` → `flow_create`/단계 추가·이동 → `flow_preview` →
`flow_activate` 순서로 변환한다. 활성화 전에는 반드시 미리보기 결과와 질문 순서를
확인한다. 상태는 `setup_status`, 실제 진행은 `sales_board`와
`sales_case_position`으로 읽는다.

비밀값을 저장하거나 출력하지 않는다. 가격·MOQ·납기·운임을 추정하지 않으며,
승인되지 않은 문서나 확정되지 않은 가격·운임·도착일을 발송하지 않는다. 네트워크,
실계정, 실제 발송 및 주문 생성은 사용하지 않고 mock transport만 사용한다.
