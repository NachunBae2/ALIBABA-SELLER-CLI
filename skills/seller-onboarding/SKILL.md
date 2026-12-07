---
name: "seller-onboarding"
description: "Inspect Alibaba.com seller certification and permit registration status and guide an operator through document registration."
---

# 셀러 인증·인허가 서류 온보딩

## 등록 상태 조회

1. 대상 셀러 계정 키를 확인하고 `seller_onboarding_status`에 `account`를 전달한다.
2. `state=running`이면 같은 `job_id`로 `seller_central_result`를 호출한다.
3. 성공하면 `data.certifications_list`에서 서류명, 유형, `certStatus`, `certExistStatus`, 날짜, 연결 상품 수를 확인한다. 코드 의미가 확인되지 않으면 반환값 그대로 적는다. 빈 목록, 누락 필드, 조회 실패는 각각 표시한다.

## 운영자 등록 절차

1. 운영자가 My Alibaba 메뉴에서 Compliance Management를 연다. 판매 대상 국가와 상품 카테고리를 선택하고 필수 서류와 권장 서류를 확인한다.
2. 해당 인증·인허가 항목의 업로드 화면에서 문서 유형과 적용 범위를 확인한다. 준비한 원본의 명의, 유효 기간, 대상 상품이 신청 내용과 일치하는지 검토한다.
3. 운영자가 문서를 업로드한다. 화면에서 연결 카테고리나 상품을 요구하면 적용 범위에 맞게 선택한다. 운영자가 제출 내용을 검토한 뒤 제출 여부를 결정한다.
4. 심사 상태와 상품 연결 상태를 다시 확인한다. 화면의 반려 사유가 있으면 운영자에게 전달한다. 계정별 메뉴와 요구 서류는 화면에 표시된 항목을 따른다.

MCP는 상태 조회와 절차 안내를 제공한다. 서류 원본이나 인증정보를 입력으로 받지 않는다. 상품별 서류 분류와 화면 설명은 [Alibaba.com 상품 가이드](https://seller.alibaba.com/kr/usage-guidelines/product-understanding-guide)를 참고한다.
