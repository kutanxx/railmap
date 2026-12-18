# 다른 AI 도구로 작업하기

레일맵은 Claude Code로 만들었지만, 안내서를 어느 AI 코딩 도구든 읽을 수 있게 나눠 두었다. 어떤 도구를 쓰든 규칙은 같다.

## 안내서가 있는 곳

| 파일 | 내용 |
| --- | --- |
| `AGENTS.md` | 공통 안내 (함께 일하는 법, 지킬 약속, 기술, 코딩 규칙). 짧게 둔다 |
| `docs/rules/folders.md` | 폴더 구조, 파일마다 하는 일 |
| `docs/rules/art.md` | 아트 규칙 (색표, 글자, 화면 판 모양) |
| `docs/rules/game.md` | 게임 규칙 |
| `CLAUDE.md`, `GEMINI.md` | 그 도구가 위 파일들을 읽게 이어 주는 짧은 파일. 내용은 적지 않는다 |

규칙을 고칠 때는 `AGENTS.md`나 `docs/rules/`를 고친다. `CLAUDE.md`·`GEMINI.md`에 내용을 적으면 다른 도구는 그 내용을 모른다.

## 도구마다

- **Claude Code**: 하던 대로 쓰면 된다. `CLAUDE.md`가 네 파일을 모두 불러온다.
- **Codex (ChatGPT)**: 프로젝트 폴더에서 `codex`를 실행한다. `AGENTS.md`를 알아서 읽는다.
- **Cursor, GitHub Copilot, opencode 같은 도구**: `AGENTS.md`를 알아서 읽는다.
- **Gemini CLI**: `GEMINI.md`가 `AGENTS.md`를 불러온다.
- **그 밖의 도구 (Aider, 로컬 모델을 쓰는 채팅 등)**: 안내서를 알아서 읽지 않으면 첫 요청에 이렇게 적는다.

```
AGENTS.md를 먼저 읽고, 그 안내대로 일해줘. 필요한 규칙은 docs/rules/에서 찾아 읽어줘.
```

  Aider는 `aider --read AGENTS.md`로 켜면 매번 읽는다.

## 로컬 모델을 쓸 때

- `AGENTS.md`는 짧게 두었다 (약 9KB). 긴 규칙(`docs/rules/`, 다 합치면 약 60KB)은 필요할 때만 읽게 해서, 한 번에 읽을 수 있는 글 양이 작은 모델도 쓸 수 있다.
- 작은 모델은 긴 파일을 고치다 틀리기 쉽다. 요청을 더 작게 나누고(한 번에 파일 하나), 끝나면 게임을 켜서 직접 확인한다.

## 도구를 바꿀 때 알아둘 것

- 예전에 Claude Code가 따로 기억해 둔 약속(한국어로 보고, 확인 목록은 게임 안에서 볼 것만, 주인 저장을 건드리지 않고 시험하기 등)은 `AGENTS.md`의 "작업할 때 지킬 것"에 옮겨 두었다. 새로 생긴 약속도 여기에 적어야 모든 도구가 안다.
- `.claude/launch.json`은 Claude 앱의 미리보기 창만 쓰는 설정이다. 다른 도구에서는 `npm run dev`로 띄우면 된다.
- 만든 순서와 요청 기록은 `PROMPTS.md`에 이어서 적는다.
