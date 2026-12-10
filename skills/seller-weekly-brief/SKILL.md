---
name: "seller-weekly-brief"
description: "Create the Korean 23-row weekly seller brief from the one-row weekly CLI result without double-counting shared accounts."
---

# 셀러 주간 브리프

1. 원장의 활성 대상이 23행인지 확인한다. 각 행의 고객사와 `account`, `shared_account_key`를 읽되 로그인 이메일·비밀번호·쿠키는 출력하거나 새 파일에 복사하지 않는다.
2. `shared_account_key`가 같은 행을 먼저 한 그룹으로 묶는다. 그룹마다 대표 `account` 하나만 조회한다. 같은 계정을 여러 번 로그인·조회하거나 합계에 여러 번 더하지 않는다.
3. 미국 태평양 기준으로 집계가 끝난 연속 7일을 정한다. 그룹마다 `alibaba-data weekly --account <계정키> --start YYYY-MM-DD --end YYYY-MM-DD --json`을 1회 실행한다. 기존 덤프가 있으면 같은 명령에 `--from <덤프 폴더>`를 반복해 네트워크 조회 없이 재사용한다.
4. 결과는 `weekly` 배열 1행이어야 한다. `period_days=7`, 요청 기간 일치, `ad_spend_currency` 단일 통화를 확인한다. 값이 `null`이면 대응 `*_reason`을 그대로 남긴다. `0`은 정상 수집 결과가 실제 0인 경우이므로 `null`이나 빈칸으로 바꾸지 않는다.
5. 검증이 끝난 그룹만 원장에 갱신한다. 공유계정 그룹은 같은 측정값을 해당 고객사 행에 복제하고 `공유계정`으로 표시하되 전체 합계에는 1회만 포함한다. 실패·부분 집계는 기존 수치를 덮지 않고 조회 불가 사유와 시각만 기록한다.
6. 최종 표는 한국어로 `고객사 | 신규문의 | TM | 주문 | 방문자 일별합(상한) | 광고비 | 비고` 순서로 작성한다. 광고비에는 통화를 붙인다. 표 아래 합계는 공유계정 그룹별 1회만 계산한다.
7. raw 응답, 문의 본문, 계정 비밀값은 원장·브리프·로그에 저장하지 않는다.
