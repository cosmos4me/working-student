# 온라인 배포

배포 경로는 **브라우저 → Vercel → Node/Python 계산 서버 → 영구 저장 디스크**입니다. Vercel은 웹 주소와 프록시를 제공하고, 계산 서버가 화면·파일 업로드·계산·다운로드를 처리합니다. Vercel Function으로 파일을 전달하지 않습니다. [Vercel 외부 프록시 공식 문서](https://vercel.com/docs/routing/rewrites)

Docker 이미지는 공개 Python 패키지 `formulas`로 SFIMS 수식을 독립 검산하고, 기존 OOXML 보존 코드로 전력사용량정리를 작성합니다. PC 전용 `@oai/artifact-tool`이 필요하지 않습니다. 기존 PC 환경에서는 해당 도구를 계속 사용할 수 있습니다. 온라인 사용자 인터페이스에서는 서버 처리 여부를 정확하게 표시합니다.

## 현재 준비 상태

- Docker 계산 서버, Render Blueprint, Vercel 빌드 설정이 저장소에 있습니다.
- `main` push 시 GitHub Actions가 테스트와 Linux Docker 빌드·기동 검사를 수행합니다.
- 계정 연결·환경 변수 등록·호스팅 요금제 승인 전에는 실제 온라인 서비스가 만들어지지 않습니다.
- `render.yaml`은 **2GB RAM 서버 1개 + 5GB 영구 디스크**를 준비하는 **유료 구성**입니다. 적용 전 Render에 표시되는 요금을 확인해야 합니다. 이 파일을 커밋하거나 push하는 것만으로 Render 요금이 발생하거나 서버가 생성되지는 않습니다.

2026-12-24에 확인한 기본 요금은 서버 월 $25 + 디스크 5GB × $0.25 = **월 $26.25**입니다. 세금·추가 사용량은 별도이며, 실제 생성 화면과 [공식 요금표](https://render.com/pricing)를 우선합니다. 유료 서버 생성은 사용자 비용 확인 후 진행합니다.

## 1. 계산 서버 만들기

[Render Blueprint 배포](https://dashboard.render.com/select-repo?type=blueprint)에서 로그인하고 공개 저장소 `https://github.com/cosmos4me/working-student`를 선택합니다. 저장소 루트의 `render.yaml`을 읽도록 설정합니다.

1. 생성할 서버·영구 디스크와 표시되는 요금을 확인합니다.
2. `ENERGY_ACCESS_PASSWORD`에 16~256자의 접속 비밀번호를 직접 설정합니다. 비밀번호를 GitHub나 채팅에 적지 마세요.
3. 배포 후 계산 서버의 HTTPS 주소와 환경 변수 `ENERGY_ORIGIN_SECRET` 값을 확인합니다. 이 비밀값은 Vercel 환경 변수에도 동일하게 등록합니다. 저장소에는 넣지 않습니다.
4. `/api/health` 응답이 `ready: true`인지 확인합니다. 서버 루트에 직접 접속하면 404가 나오는 것이 정상입니다. 실제 사용은 Vercel을 통해 로그인해야 합니다.

영구 디스크가 없으면 재배포·재시작 때 계산 양식과 작업 결과가 사라집니다. 무료 Render 인스턴스에는 영구 디스크를 붙일 수 없습니다. [Render 영구 디스크 공식 문서](https://render.com/docs/disks)

다른 호스팅을 사용해도 Docker 이미지와 같은 환경 변수·영구 저장 경로를 제공하면 됩니다. 인스턴스는 1개로 운영합니다. 여러 인스턴스 간 공유 저장소·작업 큐는 현재 지원하지 않습니다.

## 2. Vercel 설정

기존 GitHub 연결을 그대로 사용합니다. New Project 화면에서 다음과 같이 지정합니다.

| 항목 | 값 |
| --- | --- |
| Repository | `cosmos4me/working-student` |
| Production Branch | `main` |
| Root Directory | `./` |
| Application Preset | **Other**. Python으로 선택하지 않음 |
| Build Command | `npm run build` (저장소 설정과 동일) |
| Output Directory | 직접 입력/Override하지 않음. Build Output API 사용 |

환경 변수 두 개를 Production과 Preview에 등록합니다.

| 이름 | 값 |
| --- | --- |
| `ENERGY_BACKEND_URL` | 계산 서버의 `https://...` 주소. 경로·인증정보 없이 호스트 주소만 |
| `ENERGY_ORIGIN_SECRET` | 계산 서버에 등록된 값과 동일한 비밀값 |

두 값을 등록한 후 Deploy합니다. 이후 같은 환경에서 `main`을 push하면 연결된 프로젝트가 갱신됩니다. 비밀값을 바꾸면 계산 서버와 Vercel 모두 갱신하고 Vercel도 다시 배포해야 합니다. 빌드 결과는 `.vercel/output` 아래 생성하며 Git에 포함하지 않습니다.

Preview와 Production에 같은 계산 서버 주소를 넣으면 같은 양식·작업 공간을 공유합니다. 시험 환경을 분리하려면 별도 계산 서버와 저장 폴더를 사용하세요.

## 3. 첫 사용

1. Vercel 주소를 열어 접속 비밀번호로 로그인합니다.
2. **공시 계산 양식**에서 SFIMS와 전력사용량정리 기준 양식을 업로드해 저장합니다. PC에 있던 기준 파일이나 과거 작업 기록은 자동으로 서버에 복사되지 않습니다.
3. 최신 통합시트와 당월 자료를 선택해 기존 흐름대로 계산하고 내려받습니다. EVS·BEMS도 같은 사이트에서 별도로 사용합니다.
4. 공시자료의 별도 수령값·기준 연도·전월 검증 규칙과 1월 미지원 제한은 기존과 같습니다.

## 접근·저장 규칙

- 접속 비밀번호를 공유한 사람은 **같은 작업 공간과 작업 기록**을 사용합니다. 사용자별 독립 계정 서비스가 아닙니다.
- 비로그인 상태에서는 업로드·작업 목록·다운로드를 사용할 수 없습니다. 로그인은 HTTPS 전용 쿠키로 유지하며 로그아웃·12시간 경과·서버 재시작 후에는 다시 로그인합니다.
- 계산 서버는 올바른 프록시 비밀 헤더가 있는 요청만 처리하며, Vercel이 그 헤더를 덮어써 전달합니다. 다른 웹사이트의 Origin 요청은 차단합니다. 로그인 실패 횟수도 제한합니다.
- 계산용 업로드는 사용 후 정리하며 작업 사본·결과·현재 양식은 영구 디스크에 남습니다. 완료한 작업의 자동 보관 기간은 설정되어 있지 않으므로 디스크 사용량·백업은 운영자가 관리합니다. 건강 상태 확인 API만 로그인 없이 공개됩니다.
- 배포는 파일을 클라우드로 전송하는 운영 방식입니다. 업무 자료 업로드 가능 여부는 조직의 방침에 맞춰 사용합니다.

## 로컬 검증

```powershell
$env:ENERGY_PYTHON = (Get-Command python).Source
$env:ENERGY_SPREADSHEET_ENGINE = 'portable'
npm ci --ignore-scripts
python -m pip install -r requirements.txt
npm run test:unit
npm run test:deployment
npm run test:series
python -B -m unittest discover -s '공시자료 웹' -p 'test_*.py'
```

기존 PC의 `node_modules`를 사용 중이면 같은 폴더에서 `npm ci`로 대체하지 마세요. 위 명령은 새로 clone한 폴더에서 실행하는 절차입니다. Docker 빌드도 원본·업로드·결과를 포함하지 않으며 `.dockerignore`와 명시적 COPY 경로로 코드를 한정합니다.
