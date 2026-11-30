# 상상인그룹 통합앱 네이밍 2차 전사투표

- `index.html` : 투표 페이지 (GitHub Pages)
- `apps-script/Code.gs` : 구글 시트 연동 Apps Script (v2)

## 배포 순서 (반드시 이 순서)
1. 구글 시트 > 확장 프로그램 > Apps Script 에 `apps-script/Code.gs` 전체를 붙여넣기
2. 프로젝트 설정 > **스크립트 속성**에 `ADMIN_TOKEN`(관리자 비밀번호), `PIN_SALT`(임의의 긴 문자열) 추가
3. 시트의 기존 테스트 행 삭제 (헤더는 코드가 자동 생성)
4. 배포 > 배포 관리 > 기존 배포 편집 > **새 버전**으로 배포 (URL 유지, 액세스: 모든 사용자)
5. 이 저장소의 PR을 머지 → 페이지에서 상태가 `투표 오픈 예정`/`투표 진행 중`으로 보이면 정상

서버가 v2가 아니면 페이지는 "투표 시스템 점검 중"으로 표시되고 투표를 막습니다.

## 설정 위치
- 후보 문구·ID: `index.html` 의 `CANDIDATES` (ID는 `Code.gs` 의 `VALID_IDS` 와 동일)
- 오픈/마감: `index.html` 의 `OPEN_AT`/`CLOSE_AT` 와 `Code.gs` 의 `OPEN_AT`/`CLOSE_AT`
- 중복 제안 건수·통합 의미: `CANDIDATES[].proposals`, `merged`
