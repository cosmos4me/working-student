# 배포

구성: **Vercel → Docker 계산 서버 → 영구 디스크**.

## 계산 서버

[Render Blueprint](https://dashboard.render.com/select-repo?type=blueprint)에서 `cosmos4me/working-student` 저장소의 `render.yaml`을 선택합니다.

- 구성: 서버 2GB RAM 1개, 영구 디스크 5GB.
- 유료 구성입니다. 기본 월 $26.25(2026-12-24 기준), 세금·추가 사용량 별도. [요금표](https://render.com/pricing)
- `ENERGY_ACCESS_PASSWORD`: 접속 비밀번호 16~256자.
- `ENERGY_ORIGIN_SECRET`: 자동 생성된 값을 Vercel에도 동일하게 등록합니다.
- 생성 후 `https://서버주소/api/health`의 `ready: true`를 확인합니다.

계산 서버 루트의 직접 접속은 404가 정상입니다. 무료 Render 서버에는 영구 디스크를 연결할 수 없습니다.

## Vercel

| 항목 | 값 |
| --- | --- |
| Repository / Branch | `cosmos4me/working-student` / `main` |
| Root Directory | `./` |
| Application Preset | **Other** |
| Build Command | `npm run build` |
| Output Directory | Override하지 않음 |
| `ENERGY_BACKEND_URL` | 계산 서버 HTTPS 주소, 경로 없이 입력 |
| `ENERGY_ORIGIN_SECRET` | 계산 서버와 같은 값 |

환경 변수를 등록한 뒤 Deploy합니다. 값을 바꾸면 다시 배포합니다. Preview와 Production에 같은 서버를 지정하면 같은 데이터를 사용합니다.

## 첫 사용·운영

1. Vercel 주소에서 로그인합니다.
2. 공시 계산 양식에 SFIMS·전력사용량정리 양식을 등록합니다.
3. 최신 통합시트와 당월 원본을 올려 계산합니다.

- 비밀번호 공유자는 같은 작업 공간을 사용합니다.
- 로그아웃·12시간 경과·서버 재시작 후 다시 로그인합니다.
- `ENERGY_APP_DATA=/var/data/working-student`를 영구 디스크에 둡니다. 기록·결과·양식은 보관되며 자동 보관 기간은 없습니다.
- 서버는 1개 인스턴스로 운영합니다.
- 비밀값·원본·결과는 Git에 올리지 않습니다.

[테스트 명령](../공시자료%20웹/TESTING.md). 새 clone 폴더에서 의존성을 설치하세요. 기존 PC의 `node_modules`에 `npm ci`를 실행하면 기존 계산 의존성이 지워집니다.
