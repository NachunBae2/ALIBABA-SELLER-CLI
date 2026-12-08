---
name: "seller-weekly-ads"
description: "Read and present Alibaba.com daily advertising performance for one seven-day reporting period."
---

# 주간 광고 데이터 출력

1. 대상 셀러 계정 키와 집계가 끝난 미국 태평양 날짜 기준 연속 7일을 확인한다. 시작 요일은 관계없고 시작일과 종료일을 모두 포함한다. 기본 프리셋은 PST 일~토다.
2. `seller_weekly_ads`에 `account`, `start`, `end`를 전달한다. 날짜 형식은 YYYY-MM-DD다. `state=running`이면 같은 `job_id`로 `seller_central_result`를 호출한다.
3. 성공하면 `data`의 계정·캠페인·상품·키워드 일별 표를 필요한 단위로 출력한다. 같은 광고 활동이 여러 단위에 나타날 수 있으므로 단위별 합을 유지한다. 지출 통화와 원천 날짜를 함께 적는다.
4. CLI가 미집계 기간을 잘랐다고 표시하면 집계된 7일을 다시 확인한다. 조회 실패, 빈 표, 원천의 실제 0을 구분한다. 응답에 `result_file`만 있으면 결과 파일이 생성됐다고 표시하고 내용을 확인한 뒤 출력한다.

광고 변경, 생성, 삭제는 수행하지 않는다.
