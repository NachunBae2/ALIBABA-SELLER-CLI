# Seller Ops · 판매자 운영 워크스페이스

**결정안:** CLI를 없애지 않고 그 서비스 계층을 판매자별 읽기 API의 기반으로 삼는다. 첫 화면은 Chat이다. 왼쪽 탐색은 아래 표 순서대로 7개 경로만 허용한다. 브라우저 뒤로가기·앞으로가기를 지원하고 미등록 경로는 Chat으로 돌린다. 춘ERP에는 나중에 별도 하위 앱으로 편입하고 조직 로그인과 권한만 공유한다. 판매자 키, 작업 큐, 릴리스는 ERP와 분리한다. 이번 변경은 편입이나 운영 연결을 하지 않는다.

## 이번 프로토타입

브라우저에서 `workspace/index.html`을 연다. 서버와 빌드가 필요 없다. 스튜디오 A와 마켓 B는 합성 판매자다. 채팅은 입력을 주제로만 분류해 정해진 질문과 답변을 보여 준다. 원문은 대화 내역에 넣지 않는다. 메시지는 전체/미답변, 성과는 최근 7일/30일을 전환한다. 미수집은 0건으로 보고하지 않는다.

Settings의 **테스트 값 입력 → 모의 확인**은 Alibaba App Key와 App Secret 두 필드가 정확히 데모 값일 때만 성공한다. 운영 키를 넣지 않는다. 키 필드는 마스킹하고 확인 성공·실패, 판매자·탭 전환, 페이지 이탈 때 비운다. 외부 연결, 폼 전송, 원문 로그, 브라우저 저장소 사용이 없다. 판매자별로 주제 최대 30건·확인 여부만 탭 메모리에 둔다. 새로고침하면 초기화된다. 이 구분은 모의 화면용이며 운영 권한 검사를 대체하지 않는다. Alibaba 확인 후에도 Codex·Claude는 미연결이며 사용할 수 없다.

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

### Chat → Message Node (다음 단계)

배정 팀원이 Chat에서 바이어·대화와 근거를 선택하면 서버가 조직·판매자·대화 권한을 확인한다. 같은 요청 ID는 같은 초안으로 돌려준다. Message Node의 해당 대화에서 원문과 초안을 대조하고 화면에서 직접 편집·저장한다. 저장 때 배정 상태와 초안 버전을 다시 확인해 권한 회수·동시 편집 시 덮어쓰지 않는다. 이 단계는 초안까지만이며 자동 발송하지 않는다. 현재 화면에는 메시지 목록과 전체·미답변 필터만 있다.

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
| 조직 관리자 | 자기 조직의 판매자 배정, Alibaba 자격증명 등록·교체·회수, 감사 기록 | 원문 키 재조회·다른 조직 접근 불가 |
| 배정 팀원 | 배정된 판매자 자료 조회와 대화 초안 편집 | 배정 밖 조회·자격증명 관리·자동 발송 불가 |
| 고객사 | 자기 회사에 공유된 판매자 보고서만 조회 | 내부 대화·초안·다른 고객사·설정 접근 불가 |

### 개인 모델 연결의 검토 경계

Aside와 같은 사용자별 직접 로그인 경험이 목표다. 아래 문서가 이 서비스의 연동 허가를 의미하지 않는다. 공식 지원과 허용 범위를 확인하기 전에는 두 모델 모두 미연결로 둔다. 개인 세션·쿠키·토큰에 접근하거나 이를 재사용·중계하지 않으며 개인 인증정보를 SaaS로 보내지 않는다. 모델 자격증명 입력이나 대체 연결은 두지 않는다.

| 대상 | 공식 자료에서 확인한 범위 | 이 제품에서의 판단 |
| --- | --- | --- |
| Aside | [구독 안내](https://docs.aside.com/help/subscription)의 Settings > Models에서 개인 구독 연결. [AI 도움말](https://docs.aside.com/help/ai)은 ChatGPT 선택 → 별도 로그인 창 → 앱 복귀, 필요 시 기기 코드 사용과 Claude Pro·Max 지원을 안내 | 직접 로그인 경험만 참고. 내부 전달 방식·제휴 관계는 미확인 |
| OpenAI | [Codex App Server](https://developers.openai.com/codex/app-server/)의 `account/login/start`에서 `type=chatgpt` → 외부 브라우저 본인 로그인 → `account/login/completed` | 사용자별 로컬 연동 후보일 뿐 SaaS 구독 중계 근거가 아님 |
| Anthropic | [Claude Code 이용 조건](https://code.claude.com/docs/en/legal-and-compliance)에 따라 Claude.ai 로그인을 제3자 앱에 탑재하거나 구독을 중계하지 않음 | 변경하지 않은 Claude Code 본체에서 최종 사용자가 직접 인증하는 방식만 조건부 검토 |

### 성과 화면

수집 전에는 빈 상태로 둔다. 연결 후에는 기간 추이는 선, 상품 간 비교는 막대, 정확한 값은 접근 가능한 표로 제공한다. 강조 색상은 1개만 쓰고 변화는 수치·한 줄 결론으로도 표시한다. 한국어 숫자·날짜(`ko-KR`), 기간과 기준 시간대를 명시한다. 일별 방문자 합과 기간 순방문자를 혼동하지 않는다.

참고: [ztd-charts 지침](https://github.com/NachunBae2/ztd-charts/blob/main/llms.txt), [차트 선택 기준](https://github.com/NachunBae2/ztd-charts/blob/main/skills/ztd-charts/SKILL.md).
