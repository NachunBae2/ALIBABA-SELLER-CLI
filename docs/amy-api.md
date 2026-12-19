# Amy 로컬 API 약속

`alibaba-seller app` → `http://127.0.0.1:47631/`. 앱 모드만 해당한다. `/codex/keys`, `/codex/requests` 및 하위 경로는 별도 시험 모드 전용으로 앱에는 없음.
근거: `bin/alibaba-seller.mjs:6`, `lib/seller-app.mjs:44`, `lib/codex-local.mjs:190`, `lib/codex-bridge.mjs:130`.

## 연결과 요청

아래 `B`는 `lib/codex-bridge.mjs`, `A`는 `lib/codex-agent-api.mjs`, `T`는 `lib/codex-agent.mjs`, `M`은 `lib/amy/mcp-read.mjs`. 중괄호는 JSON 필드, `?`는 선택, `빈`은 본문 0바이트(`{}`와 다름). 성공은 200.

- 모두 같은 Origin의 POST, `Content-Type: application/json`만 허용. 빈 요청 본문은 `{}`. 공통 오류는 `{"error":"코드"}`: 421 host, 403 method(OPTIONS), 400 path/request/json(파싱 실패 또는 null), 415 content-type, 413 body(98,304바이트 초과 등). 다른 Origin, API Origin 누락·다른 메서드는 403 빈. 미등록 경로 404 빈. B:65,99,130,162,188.
- 앱 링크 `/#bridge=…`로 진입하면 pair 후 status. 새로고침은 status. 링크는 기본 120초, 본문 검사 전 한 번 소비. 새 링크 발급 시 이전 링크 대체, 새 페어링 성공 시 이전 기기 인증 무효. pair 외 인증 실패는 403 `{"error":"device"}`. 앱은 1시간 초과 유휴를 매분 검사하며 인증된 요청이 시간을 갱신한다. B:27,133,409, A:29, `lib/seller-app.mjs:41`, `workspace/agent.js:97`.

| 주소 | 요청 → 응답 | 개별 오류 | 근거 |
|---|---|---|---|
| `/codex/pair` | `{}` + `X-Seller-Bridge`에 링크 값 → `{}` + 쿠키(Path=/codex/; HttpOnly; SameSite=Strict) | 링크 불일치·만료 403 빈 | B:133, A:29 |
| `/codex/status` | `{}` → `{account:string,accounts:string[]}` | 공통만 | A:36 |
| `/codex/bind` | `{account}` → status와 동일 | 재선택·목록 밖 403 `{"error":"account_mismatch"}` | A:37 |
| `/codex/turn` | `{account,question,threadId?,permission?,model?,effort?}` → 아래 NDJSON | 실행 중 409 빈, 형식·미등록 계정 400 빈, 미결속·다른 계정 403 `{"error":"account_mismatch"}`, 재개 불가 403 `{"error":"thread_mismatch"}` | A:61 |
| `/codex/stop` | `{id}`(running의 id) → `{}`, 중지 요청 접수 | 실행 ID 불일치·없음 409 빈 | A:56 |
| `/codex/decision` | `{id,accept:boolean}`(approval의 id) → `{}` | 대기 없음·불일치·형식 오류 409 빈. 현재 앱은 대기 없음 | A:49, T:175 |
| `/codex/amy-tool` | `{account,name,args?}` → `{success:true,data}` 또는 `{success:false,reason:string}` | 계정 403 빈, 미등록·쓰기 도구 400 빈. 조회 예외는 200 실패(query_failed) | A:42, `lib/amy/app-adapter.mjs:28` |
| `/codex/analysis` | `{account}` → `{customers:string[]}`. `{account,customer,run?}` → 아래 스냅샷. `{account,customer,action:"refresh"}` → `{id,state}` | 계정 403 빈, 설정·작업·범위·실행 오류 404 빈 | A:43, `lib/amy/jobs.mjs:25`, `bin/amy-analysis.mjs:46` |

`AMY_ACCOUNT` 지정 또는 단일 계정이면 자동 결속. 미선택이면 `account:""`, 시작 시 복수 후보 중 유효한 것만 `accounts`에 표시. 결속 후엔 해당 계정 하나만, 사라지면 빈 목록. 실행 중 전환·해제 없음(다른 계정은 서버 재시작 필요). 새 대화는 threadId 생략. 같은 서버가 해당 계정에 발급한 ID만 재개 가능하며 재시작 시 목록 소실. `lib/amy/app-adapter.mjs:5`, A:13,79.

## 채팅 스트림

`question`은 공백만 불가, JS 길이 1~16,000. `threadId`는 영숫자·밑줄·하이픈 1~128자. `permission`은 read만(기본), `model`은 ASCII 영숫자·점·밑줄·하이픈 0~80자, `effort`는 빈 문자열 또는 low/medium/high/xhigh. 모델과 강도 기본값은 빈 문자열(엔진에 미전달). A:69, T:124.

`application/x-ndjson; charset=utf-8`, 줄마다 JSON 하나. 아래 첫 단어가 `type`. A:81, T:132,187.

1. `running {id}` → 스레드 생성·재개 성공 시 `thread {threadId}`.
2. 엔진 순서대로 0회 이상 섞여 도착. `delta {id,text}`는 같은 id에 이어 붙이고 `message {id,text}`는 완성본으로 교체. 둘 다 온다는 보장 없음.
3. 2번 중 `tool {kind,id,title,input,output,status}`도 도착. 시작 running, 중간 진행 이벤트 없음, 끝은 엔진 status(없으면 completed). 같은 id로 갱신하며 끝만 올 수도 있음. kind는 commandExecution/fileChange/mcpToolCall/dynamicToolCall/webSearch. input·output은 각각 최대 16,000자의 표시 문자열. T:75,193.
4. 정상 `done`, 승인 자동 거절 `done {denied:true}`, 예외 `error`, 중단 예외 `stopped` 후 종료. 실패는 thread 전에도 가능. 중지·연결 단절·30분 제한은 abort, 연결이 끊기면 종료 줄 수신 보장 없음. A:66,96, T:96,175.

승인용 `approval {id,title,preview,summary?}` → `decision {id,accept}` 형식은 정의돼 있지만 read에서는 발행되지 않는다. A:49,92, T:175.

## 조회 데이터

analysis는 run 생략 시 최신. `{state,canRefresh:boolean}`(새 작업 new 또는 저장 본문 없음) 또는 저장 결과에 canRefresh와 attribution을 추가하고 fingerprints 제외. 주요 필드는 `{id,state,now,coverage,changes,confirmed,inferred}`, 두 관점 각각 `{people,routeBuyers,routeTotals,ads,values,fundsKnown,edges,reviews,insights}`. refresh는 서버 작업만 실행. `lib/amy/publish.mjs:9`, `lib/amy/report.mjs:54`, `lib/amy/report.mjs:97`, `lib/amy/jobs.mjs:31`.

amy-tool의 args 기본 `{}`, 추가 키 금지. 날짜는 YYYY-MM-DD, start ≤ end. 잘못된 인수·날짜·설정 등은 HTTP 200이어도 success 확인. 지표는 `{value:number|null,reason:string|null}`로 null은 0이 아님. M:22,337.

| name | args | 성공 data | 근거 |
|---|---|---|---|
| amy_weekly_brief | `{start,end}` 양끝 포함 7일 | `{account,period:{start,end,days:7},status,metrics}`. complete/partial, 지표 new_inquiries, tm_chats, orders, visitors(+basis), ad_spend(+currency) | `lib/amy/weekly-brief.mjs:47` |
| amy_ads_review | `{start,end}` | `{coverage,metrics}`. coverage는 requested_dates, covered_dates, missing_dates, missing_date_reasons, period_total_basis, report_timezone, server_available_until. 지표 spend(+currency), inquiries, conversions, conversion_rate | M:236 |
| amy_sales_funnel | `{run?}` 영숫자·밑줄·하이픈 1~128자 | `{state:"new"}` 또는 `{run,state}`(running/failed). 완료·부분 결과면 now, coverage, stages, transitions, stalled 추가. 흐름 자료가 불완전하면 flowReason 포함, transitions·stalled는 null 가능 | M:276,318 |
| amy_morning_inbox | `{start,end,status?}` 전체/신규/대기 | `{inquiries,cases}`. 태평양 날짜 기준 문의 항목 `{inquiry_id,created_us_pacific,reply_status,read_status,next_action}`, 기간 무관 cases는 amy_read 형식 | M:182,219 |
| amy_read | `{}` | 대기 목록 항목 `{case_id,status,last_message_at,review_started_at,next_action,overdue}` | M:205, `seller_ops/amy_read.py:98` |
| amy_case_review | `{case_id}` case_ 뒤 소문자 16진수 16자리 | `{case_id,status,deal_stage,current_stage,waiting_reason,next_action,review_started_at,missing_fields,timeline}` | M:349, `seller_ops/amy_read.py:130` |
| amy_product_lookup | `{offset?,limit?}` 또는 `{product_id}` | `{source:"saved_inquiries",state,total,items:[{product_id,inquiry_count}],unassigned_count}` | `lib/amy/mcp-read.mjs`의 productLookup |

amy_read 목록은 `{state:"ok",count,counts,items:[]}`. inbox는 각 영역이 독립적으로 `{state:"filtered" 또는 오류 코드,count:null}`일 수 있다. M:202,219, `seller_ops/amy_read.py:103`.

### 저장된 문의의 상품 조회

서버가 선택한 계정과 고객 범위의 기존 로컬 원장에서 유효한 문의만 읽는다. 같은 문의는 한 번만 세고, 최신 완전 수집에서 빠진 이전 항목은 제외한다. 수집이나 갱신은 실행하지 않는다. 판매자의 전체 등록 상품, 판매 상태, 가격, 재고는 알 수 없다.

- args 생략 또는 `{}`는 상품 ID 문자열 오름차순 목록이다. offset은 0 이상 정수(기본 0), limit은 1~100 정수(기본 20)다. total은 페이지를 자르기 전 상품 수다.
- product_id는 공백 없는 비어 있지 않은 문자열이다. 앞자리 0까지 정확히 비교하며 total은 0 또는 1이다. 페이지 인수와 섞거나 추가 키를 보내면 `bad_arguments`다.
- unassigned_count는 단건 조회에서도 전체 유효 문의 중 상품 ID를 확인할 수 없는 건수다. 정밀도를 잃은 숫자도 여기에 포함한다.
- 상품 필터와 결과 페이징 전에 선택 계정·고객의 문의 전체를 판정한다. 출처와 조회 기간(시작·종료)이 같은 묶음마다 각 쪽의 최신 기록을 본다. 1쪽부터 저장된 마지막 쪽까지 빠짐없이 성공하고 잠정 결과가 아니어야 한다. 확보한 쪽은 `complete=true`가 필요하며, 실제 0건으로 확인된 쪽만 `complete`를 생략할 수 있다. 한 묶음이라도 이 조건을 충족하지 못하면 `partial`이다.
- 모든 묶음이 조건을 충족하고 실제 0건이 확인되면 `state="ok"`, `total=0`, `items=[]`다. 일부만 확보했거나 최신 조회에 실패한 경우 `state="partial"`로 확인된 자료만 집계한다. 이때 일치 항목이 없어도 전체 기간에 문의가 없다고 단정할 수 없다. 문의를 확보한 적이 없거나 DB가 없으면 `{"success":false,"reason":"no_data"}`다.

합성 예시로 `POST /codex/amy-tool`에 다음 요청을 보낸다.

```json
{"account":"Sample Store","name":"amy_product_lookup","args":{"product_id":"00123"}}
```

```json
{"success":true,"data":{"source":"saved_inquiries","state":"ok","total":1,"items":[{"product_id":"00123","inquiry_count":2}],"unassigned_count":1}}
```

## 새 화면 판단

| 기능 | 서버에 없는 것과 처리 |
|---|---|
| 첫 화면·대화·중지·다시 시도 | status/turn/stop 사용. 전용 재시도·중복 방지 없음. 종료 후 사용자 요청으로 다시 turn (A:56,61). |
| 도구 진행·승인 카드 | 중간 진척률 없음. running부터 종료까지 표시. 실제 승인 없음, 모의 단계만 가능 (`workspace/desktop-tools.js:36`). |
| 최근 대화·검색 | 서버 목록·검색 없음. 브라우저 sellerChats에서 결속 계정별 제목 검색 (`workspace/agent.js:52`, `workspace/agent.js:140`). |
| 첨부·모델 선택 | 업로드·모델 목록 없음. txt/md/csv/json 64,000바이트 이하를 질문에 합산, 선택값은 turn으로 (`workspace/agent.js:116`, T:137). |
| 인사이트·문의·광고·상품 | analysis와 위 도구 사용. `amy_product_lookup`은 저장된 문의에 등장한 상품 ID와 상품별 문의 건수를 제공한다. 전체 상품 목록과 상품 상세는 제공하지 않는다. 채팅 지침에 상품 보고서 명령은 있으나 구조화된 결과 보장 없음 (`workspace/amy.js:145`, `workspace/amy.js:390`, T:49). |

따라서 새 주소 없음. 발송·광고 변경 권한도 추가하지 않는다.

## 정적 파일

GET `/`, `/index.html` → agent.html, `/demo` → index.html. 나머지는 루트에서 파일명 그대로: app.js, model.js, style.css, markdown-it.min.js, agent.js, agent.css, amy.js, amy-view.js, amy.css, desktop.js, desktop.css, desktop-tools.js. 그 외 404 빈. 추가 시 workspace에 파일을 두고 B:34의 agent 분기에 `files.set("/파일명", ["파일명", MIME, CSP여부])` 등록 후 계약 시험 목록 갱신. B:11,34,113.

공통 `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`. style.css, agent.css, markdown-it.min.js 외 허용 정적 응답의 Content-Security-Policy(B:9,72,125):

`default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
