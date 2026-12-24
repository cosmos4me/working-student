# working-student

근로 업무용 웹: 가스·전기 공시자료 작성과 EVS·BEMS 데이터 정리를 각각 실행합니다. PC 실행과 Vercel·Docker 서버 배포를 지원합니다.

| 작업 | 입력 | 출력 |
| --- | --- | --- |
| 공시자료 | 최신 통합시트 + 가스 1개 / 전기 2개 | 당월 반영 통합본, 전력사용량정리, 검토 목록 |
| EVS | 사용량 원본 1개 | 장비별·지역별 시간 사용량 CSV ZIP |
| BEMS | 동별 원본 6개 또는 ZIP 1개 | 건물별·항목별·월별 CSV ZIP |

공시자료와 별도 데이터 정리 작업은 메뉴·입력·기록을 구분합니다. 기본 PC 모드는 `127.0.0.1:8765`에서 실행합니다. 온라인 배포는 [배포 안내](deployment/README.md)를 참고하세요.

## 실행

현재 Windows 작업 PC에서는 [웹 실행.cmd](공시자료%20웹/웹%20실행.cmd)를 실행합니다. 기존 Node·Python 실행 환경과 로컬 계산 의존성을 사용합니다.

새 환경에서는 Node.js, Python, 아래 Python 패키지를 별도로 준비하고 Python 경로를 지정합니다. 현재 검증 환경은 Node.js 24.22.1, pandas 3.0.1, openpyxl 3.1.5입니다.

```powershell
python -m pip install -r requirements.txt
$env:ENERGY_PYTHON = (Get-Command python).Source
npm start
```

공시 계산은 공개 Python 패키지 `formulas`를 사용하는 서버용 엔진으로 실행할 수 있습니다. 기존 PC에 `@oai/artifact-tool`이 있으면 기존 엔진을 기본으로 유지하며, 서버용 엔진을 선택하려면 `ENERGY_SPREADSHEET_ENGINE=portable`로 설정합니다. Docker 이미지는 서버용 엔진을 사용합니다. 공시 작업에는 사용자가 가진 SFIMS·전력사용량정리 양식을 등록해야 합니다. PC 원본 자료나 등록 양식은 클라우드로 자동 전송하지 않습니다.

## 코드 구성

- `공시자료 웹/`: 로컬 서버, 화면, 업로드·기록 관리, 테스트.
- `공시자료 정리 코드/`: 가스 SFIMS 분배 및 전기 계산·검증·당월 반영.
- `데이터 정리 코드/`: EVS·BEMS 계산과 BEMS ZIP 입력 검사.
- `deployment/`, `Dockerfile`, `render.yaml`, `vercel.json`: 서버 실행·Vercel 연결·배포 안내.
- `.github/workflows/ci.yml`: Linux 회귀 테스트와 Docker 빌드·기동 검사.

자세한 절차는 [공시자료 웹 안내](공시자료%20웹/README.md), [공시자료 계산 안내](공시자료%20정리%20코드/README.md), [EVS·BEMS 안내](공시자료%20웹/EBVS_BEMS.md)를 참고하세요.

## 저장소에 포함하지 않는 자료

원본 엑셀·CSV·TSV, 월별 결과, 업로드 파일, `.data` 작업 기록·계산 양식, 백업, `node_modules`, `pydeps`, 원본 Colab 노트북은 Git에서 제외합니다. 로컬 파일은 삭제하지 않습니다.

노트북 대조 테스트용 `공시자료 웹/fixtures/notebook_reference.ipynb`에는 원본 계산 코드만 담았으며 실행 출력과 노트북 메타데이터는 제거했습니다. 실제 사용량 자료는 포함하지 않습니다.

## 검증

```powershell
npm run test:unit
npm run test:series
npm run test:deployment
python -B '공시자료 웹/test_time_series.py'
python -B '공시자료 웹/test_bems_archive.py'
```

`test:series`는 `ENERGY_PYTHON`으로 지정한 Python으로 별도 시험 서버를 실행하고, 시험 자료로 업로드부터 ZIP 다운로드까지 확인합니다. `test:deployment`는 로그인·프록시 보호·로그아웃·재시작 후 다운로드를 확인합니다. 원본 노트북이 로컬에 있으면 그 코드를, 없으면 실행 출력이 없는 대조용 노트북을 사용해 EVS·BEMS 결과를 비교합니다. 실제 공시자료를 사용하는 통합 검증은 `ENERGY_RUN_ACTUAL=1`과 `ENERGY_SPREADSHEET_ENGINE=portable`을 지정해 `공시자료 웹/test_portable_actual.mjs`를 실행하며, 개인 작업 PC의 원본·기준 양식이 필요합니다.
