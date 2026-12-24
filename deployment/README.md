# Vercel 배포

| 항목 | 설정 |
| --- | --- |
| Repository / Branch | `cosmos4me/working-student` / `main` |
| Root Directory | `./` |
| Application Preset | **Other** |
| Build Command | `npm run build` |
| Output Directory | Override 끄기 |
| 환경 변수 | 불필요 |

위 설정으로 **Deploy**합니다. 기존 `ENERGY_DEPLOYMENT_MODE`가 있으면 삭제합니다. 별도 계산 서버는 사용하지 않습니다.

- 계산은 브라우저에서 실행되므로 완료까지 탭을 열어둡니다. 첫 계산에는 실행 환경 다운로드 시간이 필요합니다.
- 업로드한 원본은 서버로 전송하지 않습니다. 계산 양식과 완료한 결과는 현재 브라우저에 저장됩니다.
- 다른 PC·브라우저에서는 양식을 다시 등록합니다. 브라우저 저장 데이터를 지우면 작업 기록도 삭제되므로 결과 파일은 내려받아 보관합니다.
- Vercel Hobby의 [이용 조건과 사용 한도](https://vercel.com/docs/plans/hobby)가 적용됩니다.
