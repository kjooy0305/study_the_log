# study_the_log

Claude Code 와 나눈 대화에서 **내가 쓴 말과 Claude 가 쓴 답만** 뽑아 정리한 기록 사이트입니다.

- 사이트: https://kjooy0305.github.io/study_the_log/
- 도구 실행, 파일 내용, 내부 추론은 넣지 않습니다.
- 개인정보로 보이는 부분은 자료를 만들 때 `@@@` 로 바꿉니다. 원본 기록(jsonl)은 이 저장소에 넣지 않습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `build.py` | `~/.claude/projects/*/*.jsonl` 을 읽어 `docs/data/` 를 만든다 (표준 라이브러리만 사용) |
| `masklist.py` | 가릴 이름·값 목록. 새로 가릴 것이 생기면 여기에 추가. 값이 그대로 적혀 있어 저장소에는 올리지 않음 (`masklist.example.py` 가 틀) |
| `docs/` | GitHub Pages 로 열리는 사이트 (`index.html`, `style.css`, `app.js`, `data/`) |

## 다시 만들어 올리기

```bash
cd ~/work/study_the_log
python3 build.py --check      # docs/data 다시 만들고, 가린 뒤에도 남은 패턴이 있는지 검사
git add -A && git commit -m "기록 갱신" && git push
```

`--check` 가 "남은 패턴"을 보고하면 올리지 말고 `masklist.py` 나 `build.py` 의 규칙을 고친 뒤 다시 실행합니다.

## 가리는 것

이메일, 전화번호, 토큰·키·비밀번호 값, 다른 사람의 서버 아이디, 학번으로 보이는 8자리 숫자, 공인 IP,
긴 무작위 값, 그리고 `masklist.py` 에 적은 이름·별명·계정 식별값.
규칙으로 잡히지 않는 문맥상 정보(예: 글 속에 풀어 쓴 사연)는 자동으로 가려지지 않습니다.
