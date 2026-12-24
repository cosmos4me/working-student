# working-student

가스·전기 공시자료 작성과 EVS·BEMS 파일 정리.

[웹사이트 열기](https://working-student.vercel.app/)

| 작업 | 입력 | 출력 |
| --- | --- | --- |
| 공시자료 | 최신 통합시트 + 가스 1개 / 전기 2개 | 통합시트, 전력사용량정리, 검토 목록 |
| EVS | 원본 1개 | 장비별·지역별 CSV ZIP |
| BEMS | 동별 원본 2개 또는 ZIP 1개 | 건물별·항목별 CSV ZIP |

## 웹 배포

Vercel에서 **Other**, 빌드 명령 `npm run build`로 배포합니다. 별도 계산 서버·환경 변수는 필요 없습니다. [배포 설정](deployment/README.md)

계산은 브라우저에서 실행합니다. 완료까지 탭을 열어두고 결과를 내려받습니다. 양식과 완료 기록은 현재 브라우저에 저장됩니다.

## PC 실행

기존 작업 PC: [웹 실행.cmd](공시자료%20웹/웹%20실행.cmd)

새 환경: Node.js 24, Python 3.12 설치 후 실행합니다.

```powershell
python -m pip install -r requirements.txt
$env:ENERGY_PYTHON = (Get-Command python).Source
$env:ENERGY_SPREADSHEET_ENGINE = 'portable'
npm start
```

주소: http://127.0.0.1:8765

- [공시자료 사용법](공시자료%20웹/README.md)
- [EVS·BEMS 입력 규칙](공시자료%20웹/EBVS_BEMS.md)
- [온라인 배포](deployment/README.md)
- [테스트](공시자료%20웹/TESTING.md)

원본 자료·업로드·결과·비밀값은 Git에 포함하지 않습니다.
