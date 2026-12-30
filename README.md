# 자전거문화사회적협동조합 (바이쿱) 홈페이지

바이쿱(자전거문화사회적협동조합)의 홈페이지입니다. GitHub Pages로 서비스됩니다.

- 주소: https://bikecoop2014-del.github.io/
- 구성: `index.html` (Tailwind CSS CDN + Vanilla JS), `images/` (사진·제품·수료증 이미지), `logo.svg` / `logo.png`

## 페이지 구성

| 구역 | 내용 |
|---|---|
| 첫 화면 | 조합 로고, 슬로건 "자전거면 충분하다!!" |
| 메뉴 | 조합소개 · 찾아가는 자전거안전교육 신청 · 어린이교통공원(노원구) 교육 신청 · 자전거국토종주 · 공공기관 우선구매기업 · SNS · 개인·소그룹 강습 안내 · 안전지식 능력고사 · 문의하기 |
| 활동 사진 | 교육·라이딩·토론회 현장 4장 (누르면 블로그 원문) |
| 학교 교육 신청 | 달력에서 날짜를 고르고 신청서 제출 → 구글 시트·캘린더 기록 (아래 참고) |
| 노원구 교육 신청 | 날짜 + 반(오전반/오후 1반/오후 2반) 선택 → 구글 시트·캘린더 기록 |
| 개인·소그룹 강습 안내 | `1:1 개인레슨`(평일·주말 동일 160,000원 · 50분×4회 / 100분×2회 / 200분 원데이) · `소규모 그룹레슨`(2~5인, 1인 120,000원 · 50분×4회 / 100분×2회) 소개만 제공. 온라인 신청 폼 대신 전화 문의·예약(010-4376-5553)으로 안내(폼 JS·Apps Script `개인강습예약` 백엔드는 추후 재활성화용으로 보존). 딥링크 `https://bikecoop.or.kr/#lesson-reservation` |
| 우선구매 | 삼천리자전거 추천 16개 제품 |
| 능력고사 | 안전지식 6문항, 합격 시 수료증 인쇄(PDF 저장) |

## 신청 접수 연결 (Google Apps Script)

신청 폼은 `index.html` 의 상수 하나로 연결됩니다.

```js
const SCRIPT_URL = "여기에_구글_웹앱_URL을_붙여넣으세요";
```

- 비워 두면(플레이스홀더) 폼은 "미리보기"로만 동작하고 전화 문의를 안내합니다.
- Apps Script 웹앱 주소(`https://script.google.com/macros/s/…/exec`)를 넣으면
  접수 내용이 구글 시트 `바이쿱_홈페이지_신청내역` 에 기록되고 기본 캘린더에 종일 일정이 생깁니다.
- 스크립트 본문: `apps-script/Code.gs`, 배포 순서: `apps-script/README.md`

## 수정 방법

`index.html` 을 직접 고쳐 `main` 브랜치에 커밋·푸시하면 1~2분 안에 반영됩니다.

```bash
git clone https://github.com/bikecoop2014-del/bikecoop2014-del.github.io.git
# index.html 수정 후
git commit -am "내용 수정" && git push
```

이미지는 `images/` 폴더에 있습니다. 사진을 바꾸려면 같은 파일명으로 교체하면 됩니다.
(`photo-01~04` 활동 사진, `product-01~16` 추천 제품, `grand-slam-*` 국토종주 안내, `certificate-*` 수료증)

## 남은 작업

- 도메인 연결: `bikecoop.or.kr` 을 연결할 때는 저장소에 `CNAME` 파일(`bikecoop.or.kr`)을 추가하고 도메인 DNS를 설정합니다.
