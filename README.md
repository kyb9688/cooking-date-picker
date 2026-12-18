# 🍳 요리 모임 날짜 맞추기 (2026.12 ~ 2027.01)

친구들과 카카오톡 단톡방에 공유해 **요리 모임 날짜를 맞추는** 모바일 웹앱입니다.

- 로그인 없이 **이름만 입력**하고 바로 참여
- 상단 고정 모드 바: **🟢 확실히 가능 / 🔴 확실히 불가 / 👀 명단 보기**
- 날짜를 톡톡 눌러 **복수 선택**, 같은 날짜에 가능·불가는 자동 상호 배타
- **실시간 자동 집계**(5초 폴링) + 서버 DB 저장
- **최적 날짜 TOP 3** 자동 계산 (① 불가 적은 순 → ② 가능 많은 순 → ③ 빠른 날짜 순)
- 2026년 12월 / 2027년 1월 연속 달력 (요일·공휴일: 12/25 성탄절, 1/1 신정)
- 날짜 히트맵 + 가능/불가 인원 수 + 내 선택 O/X 배지·테두리
- 날짜별 **가능/불가/미선택 명단** 바텀시트
- 참가자별 **희망 메뉴·메모** 및 전체 메모 목록
- **카톡방용 현황 요약 복사**(카카오 인앱 브라우저용 직접 복사 폴백 포함)

## 배포 구성

- 정적 페이지: `index.html` (외부 라이브러리 없음)
- API: `api/data.js` — Vercel Serverless Function (Node, 의존성 0개)
  - 저장소는 환경변수에 따라 자동 선택
    - Upstash Redis REST: `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (또는 `KV_REST_API_URL` / `KV_REST_API_TOKEN`)
    - Neon Postgres HTTP SQL: `DATABASE_URL` (또는 `POSTGRES_URL`)
  - `GET /api/data` → 전체 참여자 목록
  - `POST /api/data` `{ action: "save", participant: { name, ok: [...], no: [...], memo } }`
  - `POST /api/data` `{ action: "delete", name }`
- 공개 URL: https://cooking-date-picker.vercel.app
