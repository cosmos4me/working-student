# EVS·BEMS 계산

- `time_series_pipeline.py`: EVS·BEMS CSV ZIP 생성.
- `bems_archive.py`: BEMS ZIP 검사·압축 해제.

[웹 사용법과 입력 규칙](../공시자료%20웹/EBVS_BEMS.md)

직접 실행: `python time_series_pipeline.py config.json`

| 설정 | 값 |
| --- | --- |
| `mode` | EVS는 `ebvs`, BEMS는 `bems` |
| `year`, `month` | 기준 연월 |
| `work` | 새 출력 폴더 |
| `inputs` | `{"name":"파일명","path":"파일 경로"}` 목록 |
| EVS `settings` | `nameMap`, `regionMap`, `excludedCodes` |
| BEMS `settings` | `{"buildings":["43","56","75"]}` |

`settings`를 생략하면 기본값을 사용합니다.
