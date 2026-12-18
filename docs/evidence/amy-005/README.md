# AMY-005 UI 재설계 전후 캡처

합성 자료(`scripts/amy-demo.mjs`, `test/fixtures/seller-agent.mjs`)만 사용했다. 실제 고객사 이름·수치·문의 원문·개인정보는 없다.

- `before/`: 변경 전 `workspace` 화면 (1440×900, 390×844, 라이트·다크)
- `after/`: 변경 후 같은 화면·상태·크기
- `interaction-check.txt`: 로컬 실행에서 직접 조작한 기록(시작 질문 전송, 답변·도구 카드, 승인 3단계 모의 완료, 도구 버튼, 대시보드 Sales→국가→Marketing 왕복, 390 드로어·오버플로 확인)

기획 산출물은 `~/OpenBot/Shared/amy/amy-005-design/`에 있다. 설계 요약은 `docs/amy-005-ui-redesign.md`.
- `review-check.txt`: 검수 4항목 확인(목업 경고 박스 인라인·컴포저 글꼴·390 빠른질문 줄바꿈과 메뉴 버튼·Marketing Funnel 단계명과 모의 데이터 카드 표시)
- `review-check-2.txt`: 검수 2차 P1~P3 확인(820 전/후 겹침·행 분리, 390 표·터치 크기·드로어 포커스/inert/역할)
- `review-check-3.txt`: 3차 검수 1~7 확인(리사이즈 inert 해제, 같은 대화 재선택, 820 드로어 40/40 Tab, 표 열 폭·가로 스크롤, 분석 상태 카드, CSP 0건)
- `review-check-4.txt`: 4차 검수 확인(스크리닝 360·390 겹침 20행→0, 최초 분석 버튼 2→1, markdown 폴백 textContent)
