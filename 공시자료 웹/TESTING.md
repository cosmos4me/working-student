# 테스트

무료 웹 배포의 기본 확인:

```powershell
npm run test:browser
npm run build
```

PC 계산 서버의 추가 확인은 필요할 때만 실행합니다. Python 패키지는 루트 `requirements.txt`를 사용합니다.

```powershell
npm run test:unit
npm run test:series
npm run test:deployment
python -B -m unittest discover -s '공시자료 웹' -p 'test_*.py'
python -B '공시자료 정리 코드/test_gas_sfims_pipeline.py'
```

| 범위 | 검사 |
| --- | --- |
| 화면 | 파일 교체·중복 실행·연월 변경·늦은 응답·다운로드 실패 |
| 업로드 | 임시 파일·사용 중 사본·양식 교체 |
| EVS·BEMS | 노트북 대조·ZIP 입력·파일명·연월·합계 |
| 공시 계산 | SFIMS·전기 합계·보고서 수식·다른 월/시트 보존 |
| 배포 | 로그인·프록시·로그아웃·재시작 후 다운로드 |

실제 11월 원본을 가진 PC에서는 다음을 추가 실행합니다.

```powershell
$env:ENERGY_SPREADSHEET_ENGINE = 'portable'
$env:ENERGY_RUN_ACTUAL = '1'
node --test '공시자료 웹/test_portable_actual.mjs'
```

GitHub Actions는 업무 원본 없이 브라우저 파일 처리·다운로드 확인과 정적 빌드만 실행합니다.
