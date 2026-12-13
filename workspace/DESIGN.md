# Seller Ops · 판매자 운영 워크스페이스

**결정안:** CLI를 없애지 않고 그 서비스 계층을 판매자별 읽기 API의 기반으로 삼는다. 첫 화면은 Chat이다. 왼쪽 탐색은 아래 표 순서대로 7개 경로만 허용한다. 브라우저 뒤로가기·앞으로가기를 지원하고 미등록 경로는 Chat으로 돌린다. 춘ERP에는 나중에 별도 하위 앱으로 편입하고 조직 로그인과 권한만 공유한다. 판매자 키, 작업 큐, 릴리스는 ERP와 분리한다. 이번 변경은 편입이나 운영 연결을 하지 않는다.

## 이번 프로토타입

브라우저에서 `workspace/index.html`을 연다. 서버와 빌드가 필요 없다. 스튜디오 A와 마켓 B는 합성 판매자다. Chat은 입력을 주제로만 분류해 정해진 질문과 답변을 보여 주며 원문은 대화 내역에 넣지 않는다. 설정 요청을 감지하면 선택창만 열고 대상과 값을 추측하지 않는다. 미수집 지표를 0건으로 보고하지 않는다.

**Chat → 설정 초안**에서 한 번에 한 항목을 바꾼다. Ops Data의 기본 기간, Buyer List의 문의 단계, Message Node의 모의 흐름, Product Data의 합성 제품, Ads Data의 표시 지표, Settings의 공통 시간대(운영·광고에도 표시)를 선택할 수 있다. 실제 수집·집행·발송은 없다.

**Message Node → 메시지 흐름**에서 검토 전 단계(응답 초안·문의 요약)와 조건(모든 문의·제품 지정 문의·재문의)을 조합한다. 노드 `{id, kind, label}`와 연결 `{from, to, when?}`은 이 여섯 가지 모의 흐름에서만 생성한다. 조건에 맞지 않으면 바로 담당자 검토로 간다. 어느 경로도 검토를 건너뛰지 않는다. Chat과 판매자별 확정 버전·복구 이력을 공유하며, 직전 변경이 흐름일 때만 이 화면에서도 복구할 수 있다. 전체 메시지·미답변으로 이동하면 미확정 편집은 버린다.

변경 전후를 미리 보고 **확정**해야 버전이 올라간다. 취소·Esc·탭 이동·판매자 전환은 초안을 버린다. **직전 설정 복구**도 미리보기 후 확정이 필요하며 한 단계만 되돌린다. 새 대화는 설정을 바꾸지 않는다.

Settings의 **테스트 값 입력 → 모의 확인**은 Alibaba App Key와 App Secret 두 필드가 정확히 데모 값일 때만 성공한다. 운영 키를 넣지 않는다. 키 필드는 마스킹하고 확인 성공·실패, 판매자·탭 전환, 페이지 이탈 때 비운다. 외부 연결, 폼 전송, 원문 로그, 브라우저 저장소 사용이 없다. 판매자별로 주제 최대 30건·모의 확인 여부·설정과 버전·직전 변경의 복구값만 탭 메모리에 둔다. 새로고침하면 초기화된다. 이 구분은 모의 화면용이며 운영 권한 검사를 대체하지 않는다. Alibaba 확인 후에도 Codex·Claude는 미연결이며 사용할 수 없다.

검증: `node --test test/seller-workspace.test.mjs`. 수동 검수: A의 모의 확인 및 질문 후 B로 전환하면 연결 전·빈 대화여야 한다. B에서 잘못된 값 확인 후 입력란이 모두 비어야 하고, A로 돌아오면 A의 모의 상태와 주제만 보여야 한다. 작은 화면에서 키보드 포커스와 탭 순서도 확인한다.

## 화면별 출처

아래는 저장소 코드·문서에서 대조한 명령 계열과 Alibaba Open API 범주다. 필수 인수 일부는 생략했다. 실제 호출·권한 검증은 하지 않았다. CLI에서 읽을 수 있어도 공식 API 권한이 확인되지 않으면 서버 수집을 허용하지 않는다.

| 화면 | CLI 근거 | Alibaba Open API 범주 및 한계 |
| --- | --- | --- |
| Chat | `alibaba-ops --company ID sales reply draft` ([sales.py](../seller_ops/domains/sales.py#L22)) | 다음 단계의 건별 초안 로직. 모델 호출이나 외부 API가 아님 |
| Ops Data | `alibaba-ops --company ID report summary`, `alibaba-data store summary` ([report.py](../seller_ops/domains/report.py#L8), [README](../README.md#L28)) | 매장 성과 API 미확인 |
| Buyer List | `alibaba-data inquiries list`, `alibaba-inquiry buyer` ([README](../README.md#L26)) | 문의에 연결된 바이어만 대상. 전체 명부·공식 조회 API 미확인 |
| Message Node | `alibaba-inquiry conversations`, `alibaba-inquiry messages` ([README](../README.md#L754)) | OneTalk 대화·메시지 목록. 공식 조회·발송 API 미확인 |
| Product Data | `alibaba-data analytics products` ([README](../README.md#L30), [listing.py](../seller_ops/listing.py#L526)) | 제품 조회 `/icbu/product/get`, `/icbu/product/list` 코드 확인. 제품별 성과 API 미확인 |
| Ads Data | `alibaba-data ads quality`, `alibaba-data ads daily` ([README](../README.md#L640)) | 광고 품질·일별 성과 API 미확인 |
| Settings | `alibaba-ops --company ID listing connect`, `listing status` ([listing.py](../seller_ops/listing.py#L282)) | 인가 코드 교환 `/auth/token/create`, 갱신 `/auth/token/refresh` 코드 확인 |

Product Data의 기준은 게시물이 아니라 `(tenant_id, seller_id, product_id)`로 구분한 제품이다. 기간별 성과를 합칠 때 같은 제품을 여러 번 세지 않는다.

## 운영 전환 설계 (미구현)

1. 로그인 세션의 조직과 역할을 서버가 검증한다. 판매자 선택 시 소속을 다시 검사해 `(tenant_id, seller_id)`를 확정한다. 요청의 판매자 ID만으로 권한을 부여하지 않는다. DB의 행 접근 정책, 복합 외래키, 캐시·검색·파일·작업 큐·AI 대화에도 같은 경계를 적용한다. 다른 조직의 ID나 만료된 권한은 데이터 조회 전에 거절한다.
2. `seller_ops/service.py`의 `SellerOps`를 호출하는 얇은 어댑터가 `listing_connect/status`, `listing_list`, `ops_board`, `analytics_summary`, `report_dashboard`의 도메인 로직을 재사용한다. 브라우저에서 임의 CLI 명령이나 파일 경로를 받지 않는다. 로컬 전용 `seller_ops/app/server.py`를 인터넷에 노출하지 않는다.
3. 메시지·문의·상품·성과별 공식 읽기 권한을 확인한 수집기만 사용한다. CLI의 브라우저 쿠키 기반 세션이나 개인 로그인은 서버로 옮기지 않는다. 승인받지 못한 데이터는 미연결로 남긴다. 수집 → 필수 필드만 정규화·민감정보 제거 → 판매자별 저장 → 조회 API → 화면 및 AI 요약 순이다. 메시지·문의는 원천 ID별 최근 상태, 상품은 상품 ID별 상태, 성과는 날짜·지표·집계 구간별 값으로 갱신한다. 판매자·종류·원천 키를 묶어 중복 입력을 방지하고 저장 성공 후에만 수집 위치를 전진시킨다.
4. AI에는 판매자가 볼 수 있는 최소 집계·마스킹된 발췌만 전달한다. 외부 메시지는 신뢰하지 않는 데이터로 취급한다. 답변에는 기간·출처·마지막 수집 시각을 표시한다. AI는 조회와 초안 생성만 하며 발송·상품 변경은 별도 승인 없이는 불가하다.

### Chat과 여섯 화면의 공통 설정 (다음 단계)

조직·판매자 쌍마다 서버의 설정 문서 하나만 원본으로 둔다. 문서에는 현재 버전, 대시보드 설정, 바이어 필터, 메시지 그래프, 제품별 옵션, 표시 기본값을 담는다. Chat과 각 화면은 서로의 복사본을 수정하지 않고 같은 원본의 버전과 변경 초안을 읽는다. 자격증명·인증 상태·역할·배정은 이 문서 밖에서 관리하며 Chat으로 바꿀 수 없다.

| 반영 화면 | Chat 또는 화면에서 작성할 수 있는 설정 | 경계 |
| --- | --- | --- |
| Ops Data | 운영 대시보드의 기간·비교 기간·지표와 배치 | 일별 합과 기간 순방문자 분리 |
| Buyer List | 문의 단계·담당자 필터, 표시 열과 정렬 | 필터 변경으로 배정 범위 확대 불가 |
| Message Node | 시작 조건·분기·응답 초안·종료와 연결 순서 | 그래프 검증 필수, 발송 안 함 |
| Product Data | 제품별 대시보드의 노출·클릭·문의, 비교 대상과 기준값 | 판매자 소속 제품 ID별 설정, 게시물·포스팅 단위 아님 |
| Ads Data | 광고 대시보드의 캠페인·기간·통화·비용·전환 지표 | 예산·입찰·집행 변경 불가 |
| Settings | 화면 공통 시간대·표시 언어·기본 기간 | 각 화면에 별도 값이 없을 때만 적용 |

1. **초안과 미리보기:** Chat에서 “이 제품의 문의를 운영 대시보드에 추가”하면 서버가 역할·제품 소속·허용 필드를 확인하고 기준 버전과 함께 변경안을 만든다. 대상 화면마다 변경 전후·영향 범위·미수집 지표를 표시한다. 취소하면 원본은 그대로다.
2. **확정:** 해당 판매자의 설정 편집 권한자가 확인한 뒤에만 서버가 권한과 버전을 다시 검사한다. 변경 전체를 한 번에 저장하고 버전을 하나 올린다. 같은 요청 ID 재시도는 같은 결과를 반환한다. Chat과 여섯 화면은 확정된 같은 버전을 다시 읽는다. 판매자 전환 시 이전 초안과 늦게 도착한 응답을 새 화면에 쓰지 않는다.
3. **충돌과 복구:** 기준 버전이 뒤처지면 저장을 거부하고 최신본과 초안의 차이를 보여 준다. 다시 검토·확정하기 전에는 덮어쓰지 않는다. 실패하면 직전 확정본을 유지한다. 복구는 이전 버전의 설정을 새 초안으로 불러와 현재 권한·유효성을 검사한 다음 새 버전으로 확정한다. 이력은 삭제하지 않는다.

### Chat ↔ Message Node (운영 편집기 설계)

Message Node는 메시지 흐름을 편집하는 화면이다. 시작·조건 분기·응답 초안·검토·종료를 **노드**, 조건과 다음 단계의 방향을 **간선**으로 시각화한다. 예: 문의 도착 → 제품 확인 → 제품이 있으면 응답 초안 후 담당자 검토, 없으면 바로 담당자 검토 → 종료. 그래프와 별도로 같은 순서·조건을 읽고 편집할 수 있는 키보드용 목록을 제공한다.

- Chat에서 작성한 흐름은 같은 초안 ID·버전으로 GUI에 표시한다. GUI에서 노드 추가·문구와 조건 수정·간선 재연결을 하면 Chat에도 바뀐 경로와 이전 버전 대비 차이가 반영된다. 양쪽이 같은 초안 버전을 동시에 수정하면 한쪽만 저장하고 나머지는 재검토한다.
- 저장 전 시작점 1개, 모든 연결의 대상 존재, 도달 불가 노드·순환·중복 분기 없음, 조건 불일치 시 기본 경로, 모든 경로의 종료 여부를 검증한다. 오류는 해당 노드·간선과 목록에 함께 표시하고 확정을 막는다. 합성 문의로 각 분기를 미리 확인한 뒤 위 공통 확정 절차를 따른다.
- 실제 대화는 보조 목록에서 고른다. 서버가 조직·판매자·바이어·대화 배정을 재검증한 뒤 허용된 원문과 답변 초안을 대조한다. 개별 대화 내용은 공통 설정에 복사하지 않는다. 흐름 확정과 개별 답변 편집 모두 발송 권한을 부여하지 않는다.

### Alibaba 연결

```mermaid
flowchart TD
  A[관리자: 판매자별 App Key와 Secret 등록] --> B[서버 암호화 보관 및 고정 콜백 확인]
  B --> C[10분 유효한 일회용 state 발급]
  C --> D[판매자가 Alibaba에서 OAuth 인가]
  D --> E{콜백의 세션·판매자·state 일치?}
  E -->|아니오| F[거부 및 재인가]
  E -->|예| G[state 원자적 소비 후 서버에서 code 교환]
  G --> H{예정된 판매자 ID 및 권한과 일치?}
  H -->|아니오 또는 미확인| F
  H -->|예| I[암호화한 토큰 활성화]
  I --> J[만료 5분 전 판매자별 단일 갱신]
  J -->|성공| I
  J -->|회수·갱신 불가| K[수집 중단 및 재연결 필요 표시]
  K --> C
```

`seller_ops/listing.py`의 `connect`, `_token`, `_credentials`, `status`를 기준으로 서명·인가 코드 교환(`/auth/token/create`)·갱신(`/auth/token/refresh`)을 재사용한다. 로컬 파일 저장은 서버 저장소 어댑터로 교체한다. 공유·미승인 App Key는 거절한다. 재인가는 새 state 발급부터 시작한다. 키 교체 시 이전 세대의 늦은 갱신이 새 토큰을 덮어쓰지 못하도록 버전 조건부 저장을 적용한다.

### 자격증명·역할

- 운영 전용 관리자 화면에서만 TLS로 자격증명을 등록한다. 서버는 조직별 데이터 키로 봉투 암호화하고, 키 관리 서비스에는 상위 키만 둔다. 조직·판매자·제공자·버전을 인증 데이터에 묶는다. 일반 조회 응답은 연결 상태와 만료 시각만 제공한다. 평문, 인가 코드, 쿼리 문자열, 헤더는 로그·추적·AI 요청에서 제외한다.
- 승인된 수집기만 실행 중 복호화한다. 새 버전 검증 후 전환하고 이전 토큰을 회수한다. 연결 해제 시 큐와 갱신을 정지하고 캐시를 무효화한 뒤 공급자 회수 결과를 기록한다.

| 역할 | 허용 범위 | 제한 |
| --- | --- | --- |
| 조직 관리자 | 자기 조직의 판매자 배정, 설정 확정·복구, Alibaba 자격증명 등록·교체·회수, 감사 기록 | 원문 키 재조회·다른 조직 접근 불가 |
| 배정 팀원 | 배정된 판매자 자료 조회와 설정·대화 초안 편집, 별도 편집 권한이 있을 때만 설정 확정 | 배정 밖 조회·자격증명 관리·자동 발송 불가 |
| 고객사 | 자기 회사에 공유된 판매자 보고서만 조회 | 내부 대화·초안·다른 고객사·설정 접근 불가 |

### 개인 모델 연결의 검토 경계

Aside와 같은 사용자별 직접 로그인 경험이 목표다. [Aside 구독 안내](https://docs.aside.com/help/subscription)와 [AI 도움말](https://docs.aside.com/help/ai)로 확인한 사용자 경로를 공급자의 공식 지원 범위와 구분한다. Aside 내부의 인증정보 전달 방식이나 별도 제휴는 두 회사 모두 미확인이다. 직접 로그인 시험을 한 것은 아니다.

| 회사 | Aside에서 확인한 경로 | 공식 경로와 이 제품의 판단 | 비공식 사용 위험 |
| --- | --- | --- | --- |
| OpenAI | Settings → Models → ChatGPT 선택 → 별도 로그인 창 → 앱 복귀. 필요 시 기기 코드 | [Codex App Server](https://developers.openai.com/codex/app-server/)의 관리형 ChatGPT 로그인만 사용자 기기에서 명시적으로 실행한다. 정적 화면은 미연결이다. | 개인 세션 재사용·서버 구독 중계는 승인된 방식으로 확인되지 않았다. 계정 제한 위험이 있어 사용하지 않는다. |
| Anthropic | Settings → Models에서 Claude 개인 구독 연결 안내. Pro·Max 지원은 확인했으나 구체적인 인증 절차는 미확인 | [Claude Code 이용 조건](https://code.claude.com/docs/en/legal-and-compliance)을 기준으로 공식 본체에서 본인이 직접 사용하는 경로만 안내한다. 웹 연결은 없다. | Claude.ai 로그인을 제3자 앱에 탑재하거나 개인 구독을 중계하지 않는다. 비공식 사용은 계정 제한 위험이 있다. |

| 배포본 | 로컬 정적 검토에서 확인한 경로 | 확인하지 못한 사항 |
| --- | --- | --- |
| Aside Daemon | `native/claude-agent-sdk/manifest.json`의 플랫폼별 Claude 실행 파일과 데몬의 해당 목록 → `CLAUDE_AGENT_CACHE` 설치 경로 | 개별 세션 실행 인수·인증과 구독 계약 |
| OpenBot | `app.asar`의 `@anthropic-ai/claude-agent-sdk`, `pathToClaudeCodeExecutable` 및 입출력 형식 `stream-json` 실행 경로 | 개별 세션 실행 인수·인증과 구독 계약 |

정적 화면은 둘 다 미연결이다. 개인 세션·쿠키·토큰에 접근하거나 이를 재사용·중계하지 않으며 개인 인증정보를 SaaS로 보내지 않는다. 모델 키 입력이나 대체 연결은 없다. 지금은 개인 연동 메타데이터도 저장하지 않는다. 향후 허용된 연결에서도 필요한 최소 상태만 사용자별로 분리·암호화하고 화면 식별자는 마스킹한다. 연동 메타데이터와 인증정보 모두 로그·추적·커밋에 남기지 않는다.

### U-7 개인 구독으로 답변을 받는 경로 (설계, 2026-12-13)

**판정 기준:** 로그인 확인과 답변 수신은 다르다. 사용자 PC에서 본인이 시작한 공개 질문 1건에 공식 본체가 정상 종료하고 비어 있지 않은 답변을 표시해야 해당 경로를 검증한 것으로 본다. 로컬 성공을 웹 Chat의 연결 성공으로 표시하지 않는다.

| 회사 | 개인 구독 사용 판정 | 현재 구현과 남은 조건 |
| --- | --- | --- |
| OpenAI | 가능. [공식 인증](https://developers.openai.com/codex/auth/)과 [App Server](https://developers.openai.com/codex/app-server/)가 ChatGPT 직접 로그인과 대화 실행을 지원한다. | 로컬에서 로그인 확인과 단건 질문을 분리한다. 질문 명령은 기존 ChatGPT 로그인만 사용하며 로그인 창을 열거나 계정을 바꾸지 않는다. 웹 Chat은 미연결이다. |
| Anthropic | [공식 본체에서 본인이 직접 사용](https://code.claude.com/docs/en/authentication)은 가능하다. [제3자 앱 로그인과 사용자 대신 구독으로 요청하는 방식](https://code.claude.com/docs/en/legal-and-compliance)은 불가하다. | #68의 단건 실행기는 실험용이다. 구독 인식과 별개로 주간 한도 소진으로 답변은 미검증이다. 로컬 실행만으로 제품 내 대리 호출이 허용되지는 않는다. |

**Codex 단건 질문.** 본인 기기의 로컬 터미널에서 `alibaba-seller codex-local ask`를 실행하고 공개 가능한 문장 하나만 입력한다. 질문을 명령행 인수로 받지 않는다. 고객 자료와 비밀은 입력하지 않는다.

1. 표준입출력으로 연결한 Codex App Server에서 `account/read`로 기존 ChatGPT 로그인을 확인한다. 미로그인 상태에서는 요청을 중단한다. 아래의 인증 명령과 달리 `account/login/start`를 호출하지 않는다.
2. 빈 작업 폴더에서 읽기 전용 임시 대화(`thread/start`)를 연다. 전역 `AGENTS.md` 등 지침 출처가 하나라도 남으면 격리 실패로 처리하고 질문 전송 전에 멈춘다. 격리가 확인된 경우에만 판매자 자료나 파일을 첨부하지 않고 입력 문장을 `turn/start`로 전달한다. 도구 실행·외부 연결 승인 요청은 거절한다.
3. 같은 대화·요청의 최종 답변(`item/completed`의 `agentMessage`)과 `turn/completed`의 `completed` 상태를 모두 확인한 뒤에만 로컬에 답변을 표시한다. 중간 메시지나 다른 요청의 결과는 답변으로 쓰지 않는다. 취소·한도 초과·인증 실패·빈 답변은 실패로 종료한다.

**Claude 사용 경계.** 사용자 PC에서 변경하지 않은 Claude Code 본체를 열어 본인이 직접 로그인하고 그 안에서 질문·답변을 주고받는다. 판매자 앱은 이용 안내만 제공한다. 앱이 질문을 자동 전달하거나 답변을 회수하지 않는다. 아래 실험용 [단건 명령](https://code.claude.com/docs/en/cli-reference)은 본체 기능 검토용이며, 제품 연동 허가의 근거가 아니다. 별도 허용 근거가 없으면 Chat·Message Node에 연결하지 않는다.

두 경로 모두 인증·갱신은 공식 본체만 담당한다. 공식 본체는 해당 공급자와 직접 통신한다. 판매자 앱은 인증정보, 질문, 답변을 자체 서버로 보내거나 기록하지 않는다. 한도 초과 시 자동 재시도·대체 인증·유료 전환 없이 중단한다.

**U-7 화면 연결: 로컬 브리지 (이 기기 전용).** 판매자 화면은 서버·빌드 없는 정적 페이지다. 그래서 앱이 요청을 만들고, 터미널 사용자가 직접 승인하고, 같은 앱 세션이 답변을 받는 세 단계만 연결한다. `alibaba-seller codex-local serve`가 127.0.0.1의 임의 포트에 `workspace/`의 다섯 파일(index.html, app.js, model.js, style.css, bridge.js)과 `/codex/` API만 제공하고, 일회용 링크 `<origin>/#bridge=<token>`을 터미널에 한 번만 출력한다. 링크는 공유 금지다.

1. **링크 소비.** 화면은 `http:` + `127.0.0.1` + 조각의 43자 토큰이 모두 맞을 때만 활성화하고, 곧바로 `history.replaceState`로 조각을 지운다. 토큰은 클로저에만 두며 저장소·로그·마크업에 남기지 않는다. 그 밖(file://, 다른 호스트)에서는 블록을 비활성으로 두고 터미널 명령만 안내한다.
2. **요청 만들기.** 질문은 미리보기 후 내용이 바뀌지 않았을 때만 보낼 수 있다. 서버가 `allowedQuestion`과 1건 제한을 다시 검사하고 상태 `awaiting-approval`, 2분 만료로 만든다.
3. **터미널 승인.** 터미널에 통제 문자를 제거한 미리보기와 요청마다 새로 만든 4자리 확인 코드(`ACDEFHJKMNPRTUVWXY3479`에서 무작위)를 표시하고, 첫 줄이 그 코드와 같을 때만(앞뒤 공백·대소문자 무시) 기존 격리 실행기 `runIsolatedAsk`(임시 폴더·읽기 전용·도구 차단·기존 ChatGPT 로그인 확인)를 실행한다. `y`/`yes`·이전 코드·그 밖의 첫 줄, Ctrl-C, EOF, 입력 스트림 오류, 중단은 그 요청만 거절하며 Ctrl-C가 브리지를 멈추지 않는다. 승인 여부는 한 번만 확정되고 프롬프트가 터미널을 놓으므로, 늦게 입력돼 버퍼에 남은 줄은 다음 질문의 새 코드와 다르기 때문에 승인이 될 수 없다. 화면은 승인할 수단이 없다.
4. **답변 회수.** 화면은 1초마다 GET 하나를 폴링하고, 답변은 GET 한 번으로만 전달되며 이후에는 410이다. 승인 2분·답변 2분·30초 무폴링이면 취소·만료된다. 거절·취소·만료·실패는 즉시 다음 질문을 받는다.
5. **가드.** 모든 응답에 `no-store`, `nosniff`, `no-referrer`, `X-Frame-Options: DENY`를 붙이고 `Access-Control-*` 헤더는 절대 보내지 않는다. Host가 `127.0.0.1:<port>`와 정확히 같아야 하고(아니면 421), OPTIONS는 403, API는 `x-seller-bridge` 토큰을 `timingSafeEqual`로 비교하며, Origin이 있으면 같은 origin이어야 한다. POST는 `application/json` 4KB 이하만 받는다. 정적 경로는 허용 목록 밖(인코딩·상대 경로 포함)이면 404다. HTML/JS의 CSP는 `default-src 'self'; connect-src 'self'; frame-ancestors 'none'`이다.
6. **원격 웹은 아무것도 실행할 수 없다.** 토큰이 없으면 403, 다른 origin에서 호출하면 CORS로 막히고 서버도 403으로 거절한다. 설령 토큰이 새어도 승인은 이 기기 터미널에서만 이뤄지므로 Codex는 실행되지 않는다.
7. **표시와 기록.** 질문·답변·토큰을 파일이나 로그에 쓰지 않고, 화면은 `textContent`로만 답변을 표시한다. index.html에는 인라인 스타일·스크립트가 없고(심볼 SVG는 인라인 요소라 CSP 대상이 아님) 메타 CSP의 `connect-src`만 `'none'` → `'self'`로 넓혔다. 같은 origin 밖에서는 여전히 아무 요청도 보낼 수 없고, file://에는 같은 origin이 없어 그대로 차단된다.

검증: `node --test test/codex-bridge.test.mjs test/codex-local.test.mjs test/seller-workspace.test.mjs`, 그리고 실제 Chromium으로 화면 왕복을 확인하는 `CHROMIUM_PATH=<chrome> node --test test/seller-workspace-bridge-ui.test.mjs`(모두 주입한 가짜 ask/approve만 사용).

### 로컬 Codex 인증 확인 (기본 비활성)

로그인할 본인의 기기에 공식 Codex 실행 파일이 필요하다. 사용자가 직접 로컬 터미널에서 아래 둘 중 하나를 실행할 때만 동작한다. 파이프·출력 리디렉션·CI·SSH에서는 실행하지 않는다. 이 명령은 개인 Codex 인증만 확인하며 판매자 데이터 접근, 모델 요청, SaaS 또는 정적 화면 연결을 열지 않는다.

- `alibaba-seller codex-local browser`: macOS·Linux에서 `chatgpt` 방식. HTTPS의 `auth.openai.com`, `chatgpt.com`만 셸 없이 기본 브라우저에 연다. 콜백은 Codex 본체가 관리한다.
- `alibaba-seller codex-local device`: `chatgptDeviceCode` 방식. 공식 확인 주소와 일회용 코드를 로컬 터미널에 한 번만 표시한다. 코드는 다른 사람에게 전달하거나 기록하지 않는다.

실행부는 표준입출력 전용 `codex app-server`에 `initialize` → `initialized` → `account/read`(`refreshToken: false`)를 보낸다. 기존 ChatGPT 로그인이 있으면 그대로 종료하고 다른 인증 수단을 대체하지 않는다. 미로그인일 때만 `account/login/start`를 호출한다. 같은 로그인 요청의 `account/login/completed` 성공 후 재조회에서 ChatGPT 계정을 확인해야 성공이다. 중단·3분 시간 초과 시 진행 중인 요청 ID가 있으면 `account/login/cancel`을 보낸다. 오류 원문, 계정 정보, 브라우저 주소는 표시하지 않는다. 판매자 CLI에 수신 서버나 인증 파일은 없으며 자격증명 관리는 Codex에 맡긴다.

### 로컬 Claude Code 단건 질문 (기본 비활성)

개인 기기에 공식 Claude Code 기본 설치본(`~/.local/bin/claude`, Windows는 `claude.exe`)과 본인이 이미 로그인한 개인 구독이 필요하다. 사용자·프로젝트 설정은 차단하지만 조직 관리 정책과 관리 플러그인의 훅은 CLI에 적용될 수 있어 관리 기기는 지원하지 않는다. SDK 세션을 복제하지 않으며, 이 명령으로 로그인하거나 계정을 바꾸지 않는다.

1. [사용량 설정](https://code.claude.com/docs/en/costs)에서 추가 사용 크레딧이 꺼져 있음을 직접 확인한 경우에만 `alibaba-seller claude-local --confirmed-credits-off`를 실행한다. 이 인수는 사용자의 확인이지 계정 설정 조회나 과금 차단이 아니다. CLI에 호출별 크레딧 차단 수단은 확인되지 않았다. 미확인·추가 인수·자동화·SSH·리디렉션은 거부한다.
2. 터미널에서 공개 가능한 문장 하나만 입력한다. 파일 참조·명령·일부 자격증명 형태를 거절하지만 모든 민감정보를 판별하지 못하므로 고객 자료와 비밀은 입력하지 않는다. [인증 상태](https://code.claude.com/docs/en/authentication)는 공식 CLI의 `auth status --json`으로만 검사한다. 로그인됨, Claude.ai, 직접 제공, 허용한 개인 구독 및 별도 키 출처 없음이 모두 맞아야 한다. 외부 인증·공급자 설정, 조회 실패, 미지원 옵션, 한도 오류 시 대체 호출이나 재시도 없이 종료한다.
3. 같은 실행 파일에 [공식 CLI 옵션](https://code.claude.com/docs/en/cli-reference) `-p`, `--tools ""`, `--strict-mcp-config`, `--safe-mode`, `--restricted`, `--no-session-persistence` 등을 적용한다. 셸 없이 질문만 표준입력으로 넘기고 공식 CLI가 Anthropic에 요청한다. 판매자 데이터나 프로젝트 파일은 추가하지 않는다. 응답만 터미널에 표시하고 판매자 CLI는 인증 내용·대화·진단 로그를 저장하거나 웹으로 전송하지 않는다. 공식 CLI 및 공급자 측 처리 정책은 별도다.

### 성과 화면

수집 전에는 빈 상태로 둔다. 연결 후에는 기간 추이는 선, 상품 간 비교는 막대, 정확한 값은 접근 가능한 표로 제공한다. 강조 색상은 1개만 쓰고 변화는 수치·한 줄 결론으로도 표시한다. 한국어 숫자·날짜(`ko-KR`), 기간과 기준 시간대를 명시한다. 일별 방문자 합과 기간 순방문자를 혼동하지 않는다.

참고: [ztd-charts 지침](https://github.com/NachunBae2/ztd-charts/blob/main/llms.txt), [차트 선택 기준](https://github.com/NachunBae2/ztd-charts/blob/main/skills/ztd-charts/SKILL.md).
