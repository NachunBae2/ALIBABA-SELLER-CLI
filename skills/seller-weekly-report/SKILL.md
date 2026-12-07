---
name: "seller-weekly-report"
description: "Prepare an Alibaba.com weekly seller report from advertising, store traffic and inquiry statistics."
---

# 셀러 주간 리포트

1. 대상 셀러 계정 키와 집계가 끝난 미국 태평양 날짜 기준 연속 7일을 확인한다. 시작 요일은 관계없고 기본 프리셋은 PST 일~토다. `seller_weekly_report`에 `account`, `start`, `end`를 전달한다. `state=running`이면 같은 `job_id`로 `seller_central_result`를 호출한다.
2. `data.requested_period`에 요청 기간이 나온다. `data.sections`에서 각 표의 성공 여부와 원천을 확인한다. 실패한 표는 `reason`과 함께 조회 불가로 표기한다. 일부 표만 성공하면 리포트가 부분 집계임을 표시한다.
3. 계정 광고비는 전체 사이트(AI+수동)와 수동 `account_day` 표가 겹치므로 단순 합산하지 않고, 결과의 `account_spend_basis`에 따라 `campaign_day` 합계를 사용한다. 하위 호환 변경으로 기간 노출·클릭·문의 합계도 중복 가능한 계정표 대신 캠페인 합을 사용한다. 통화별 합계는 `spend_by_currency`에서 보고, 복수 통화나 `spend_unknown_currency_rows`가 있으면 `spend`를 전체 합계로 해석하지 않는다. `store_summary`는 날짜별 상점 조회·방문, `inquiry_stats`의 `us_date`는 일별 문의를 확인하는 데 사용한다. 상점 날짜는 서버 표기를 유지한다. 문의 통계는 같은 문의를 여러 분류에 집계하므로 전체 문의 수는 `us_date`만 합산한다.
4. 원천의 단위, 값 없음, 실제 0을 유지한다. 광고 문의와 전체 문의를 따로 표시한다. 광고 계정표만으로 캠페인이나 상품의 실적을 판단하기 어려우면 같은 기간의 `seller_weekly_ads` 결과를 확인한다.
5. 계정, 기간, 광고, 상점, 문의, 미확인 지표 순으로 요청한 리포트를 작성한다.
