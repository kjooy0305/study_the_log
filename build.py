#!/usr/bin/env python3
"""Claude Code 대화 기록(~/.claude/projects/*/*.jsonl)에서
'내가 말한 것'과 'Claude 가 답한 글'만 뽑아 개인정보를 가린 뒤 docs/data 에 쓴다.

    python3 build.py            # docs/data 다시 만들기
    python3 build.py --check    # 만든 뒤 docs/data 에 개인정보 패턴이 남았는지 검사 (남으면 종료코드 1)
    python3 build.py --raw DIR  # 가리지 않은 추출본을 DIR 에 쓴다 (검수용 — 저장소에 넣지 말 것)

표준 라이브러리만 쓴다. 원본 jsonl 은 읽기만 한다.
"""
import glob
import json
import os
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.expanduser("~/.claude/projects")
OUT = os.path.join(HERE, "docs", "data")
OWNER = "262ac26016025"          # 사이트 최상위 묶음 이름 (본인 서버 아이디)
MASK = "@@@"

sys.path.insert(0, HERE)
try:
    from masklist import NAMES, EXTRA_LITERALS, EXTRA_REGEX, KEEP_NUMBERS  # noqa: E402
except ImportError:
    sys.exit("masklist.py 가 없습니다. 이름을 가리지 못한 채 만들지 않도록 멈춥니다. "
             "masklist.example.py 를 masklist.py 로 복사해 채운 뒤 다시 실행하세요.")

# ───────────────────────── 추출 ─────────────────────────

CHANNEL_RE = re.compile(r"<channel\b[^>]*>\n?(.*?)\n?</channel>", re.S)
SYSTEM_BLOCK_RE = re.compile(
    r"<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|"
    r"command-name|command-message|command-args|command-contents|bash-input|bash-stdout|bash-stderr|"
    r"task-notification|user-prompt-submit-hook|ide_opened_file|ide_selection|"
    r"cross-session-message|agent-message)\b[^>]*>.*?</\1>", re.S)
IMAGE_NOTE_RE = re.compile(r"\[Image[^\]]*\]")


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content
                         if isinstance(b, dict) and b.get("type") == "text")
    return ""


def classify_user(d):
    """사용자 줄을 ('human'|'event'|None, 본문, 종류) 로 나눈다.
    human = 사람이 직접 쓴 말, event = 답을 다시 일으키는 시스템 사건(턴 안 구분선), None = 버림."""
    msg = d.get("message") or {}
    content = msg.get("content")
    if isinstance(content, list) and any(
            isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
        return None, "", ""
    raw = text_of(content)
    origin = (d.get("origin") or {}).get("kind")
    src = d.get("promptSource")
    if d.get("isCompactSummary") or raw.startswith("This session is being continued"):
        return "event", "", "compact"
    if origin == "channel":
        m = CHANNEL_RE.search(raw)
        body = (m.group(1) if m else "").strip()
        return ("human", body, "telegram") if body else (None, "", "")
    if origin == "task-notification":
        return "event", "", "task"
    if origin == "peer":
        return "event", "", "peer"
    if origin == "auto-continuation":
        return "event", "", "resume"
    if d.get("isMeta"):
        return None, "", ""
    if raw.lstrip().startswith("[Request interrupted"):
        return "event", "", "interrupt"
    if origin == "human" or src in ("typed", "sdk"):
        body = SYSTEM_BLOCK_RE.sub("", raw)
        body = IMAGE_NOTE_RE.sub("", body).strip()
        if not body:
            return None, "", ""
        return "human", body, ("sdk" if src == "sdk" else "typed")
    return None, "", ""


def extract(path):
    """세션 파일 하나 → 턴 목록.
    턴 = {t, kind, q, parts:[{trigger, t, answer, interim:[...] }]}"""
    turns = []
    cur = None      # 현재 턴
    part = None     # 현재 턴 안의 답 묶음

    def new_part(trigger, t):
        nonlocal part
        part = {"trigger": trigger, "t": t, "texts": []}
        cur["parts"].append(part)

    for line in open(path, errors="ignore"):
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get("isSidechain"):
            continue
        typ = d.get("type")
        ts = d.get("timestamp") or ""
        if typ == "user":
            kind, body, sub = classify_user(d)
            if kind == "human":
                cur = {"t": ts, "kind": sub, "q": body, "parts": []}
                turns.append(cur)
                new_part("human", ts)
            elif kind == "event" and cur is not None:
                if sub == "interrupt":
                    cur["interrupted"] = True
                else:
                    new_part(sub, ts)
        elif typ == "assistant" and cur is not None and not d.get("isMeta"):
            msg = d.get("message") or {}
            if msg.get("model") == "<synthetic>":
                continue
            content = msg.get("content")
            if not isinstance(content, list):
                continue
            for b in content:
                if isinstance(b, dict) and b.get("type") == "text":
                    tx = (b.get("text") or "").strip()
                    if tx:
                        part["texts"].append({"t": ts, "x": tx})

    out = []
    for tn in turns:
        parts = []
        for p in tn["parts"]:
            if not p["texts"]:
                continue
            parts.append({
                "trigger": p["trigger"],
                "t": p["texts"][-1]["t"],
                "answer": p["texts"][-1]["x"],
                "interim": [x["x"] for x in p["texts"][:-1]],
            })
        item = {"t": tn["t"], "kind": tn["kind"], "q": tn["q"], "parts": parts}
        if tn.get("interrupted"):
            item["interrupted"] = True
        out.append(item)
    return out


# ───────────────────────── 가리기 ─────────────────────────

def _valid_date8(s):
    y, m, dd = int(s[:4]), int(s[4:6]), int(s[6:])
    return 2015 <= y <= 2035 and 1 <= m <= 12 and 1 <= dd <= 31


def _private_ip(s):
    p = [int(x) for x in s.split(".")]
    if any(x > 255 for x in p):
        return True     # IP 가 아님 (버전 번호 등)
    return (p[0] in (0, 10, 127, 255) or (p[0] == 192 and p[1] == 168)
            or (p[0] == 172 and 16 <= p[1] <= 31) or (p[0] == 169 and p[1] == 254)
            or s in ("8.8.8.8", "1.1.1.1", "8.8.4.4"))


def _mixed(s):
    return (re.search(r"[a-z]", s) and re.search(r"[A-Z]", s) and re.search(r"\d", s))


SECRET_WORDS = (r"password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth[_-]?key|"
                r"private[_-]?key|client[_-]?secret|keystore[_-]?pass(?:word)?|store[_-]?pass(?:word)?|"
                r"key[_-]?pass(?:word)?|비밀번호|비번|암호|패스워드|토큰|인증키|pin|otp")

# (종류, 정규식, 치환 함수 또는 None) — 위에서부터 차례로 적용
RULES = [
    ("개인키블록", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S), None),
    ("이메일", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"),
     lambda m: m.group(0) if m.group(0).lower() in ("git@github.com", "noreply@anthropic.com") else MASK),
    ("텔레그램 봇 토큰", re.compile(r"\b\d{8,10}:[A-Za-z0-9_-]{30,}"), None),
    ("텔레그램 봇 토큰", re.compile(r"(?<![A-Za-z0-9_-])AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])"), None),
    ("깃허브 토큰", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})"), None),
    ("API 키", re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|hf_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,})"), None),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), None),
    ("URL 속 계정", re.compile(r"(?<=://)[^/\s:@]+:[^/\s:@]+(?=@)"), None),
    ("비밀값(이름=값)", re.compile(
        r"(?i)((?:" + SECRET_WORDS + r")[A-Za-z_]*[\"'`]?\s*(?:[:=]|은|는|이|가)\s*[\"'`]?)"
        r"((?=[^\s\"'`]*[0-9])[A-Za-z0-9!@#$%^&*_+\-./]{4,})"),
     lambda m: m.group(1) + MASK),
    ("다른 서버 아이디", re.compile(r"(?<![A-Za-z0-9])2[0-9]{2}[a-z]{2}[0-9]{6,9}(?![A-Za-z0-9])"),
     lambda m: m.group(0) if m.group(0) == OWNER else MASK),
    ("전화번호", re.compile(r"(?<!\d)(?:\+82[- ]?)?0?1[016789][- .]?\d{3,4}[- .]?\d{4}(?!\d)"), None),
    ("전화번호", re.compile(r"(?<!\d)0(?:2|[3-6][1-5])[- )]\d{3,4}-\d{4}(?!\d)"), None),
    ("주민번호", re.compile(r"(?<!\d)\d{6}-[1-4]\d{6}(?!\d)"), None),
    ("계좌·카드 번호", re.compile(r"(?<![\d-])\d{3,6}-\d{2,6}-\d{4,8}(?:-\d{1,4})?(?![\d-])"),
     lambda m: m.group(0) if re.fullmatch(r"(?:19|20)\d{2}-\d{2}-\d{2}", m.group(0)[:10]) else MASK),
    ("긴 16진수 값", re.compile(r"(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])"), None),
    ("긴 무작위 값", re.compile(r"(?<![A-Za-z0-9_\-/.])[A-Za-z0-9_\-]{28,}(?![A-Za-z0-9_\-])"),
     lambda m: MASK if _mixed(m.group(0)) else m.group(0)),
    ("학번·8자리 번호", re.compile(r"(?<![A-Za-z0-9.\-_/])(?:1[5-9]|2[0-6])\d{6}(?![A-Za-z0-9])(?!-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"),  # 세션 ID(UUID) 앞 8자리는 제외
     lambda m: m.group(0) if (_valid_date8(m.group(0)) or m.group(0) in KEEP_NUMBERS) else MASK),
    ("IP 주소", re.compile(r"(?<![\d.vV])\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])"),
     lambda m: m.group(0) if _private_ip(m.group(0)) else MASK),
    ("MAC 주소", re.compile(r"(?<![0-9A-Fa-f:])(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:])"), None),
]
for _label, _rx in EXTRA_REGEX:
    RULES.append((_label, re.compile(_rx), None))

_LIT = sorted(set(EXTRA_LITERALS), key=len, reverse=True)
LIT_RE = re.compile("|".join(re.escape(x) for x in _LIT)) if _LIT else None
_NM = sorted(set(NAMES), key=len, reverse=True)
NAME_RE = re.compile("|".join(re.escape(x) for x in _NM), re.I) if _NM else None

STATS = Counter()


def mask(s):
    if not s:
        return s
    # 정규식 규칙을 먼저 (낱말을 먼저 가리면 토큰 같은 패턴이 깨져 일부가 남는다)
    for label, rx, fn in RULES:
        def rep(m, label=label, fn=fn):
            r = fn(m) if fn else MASK
            if r != m.group(0):
                STATS[label] += 1
            return r
        s = rx.sub(rep, s)
    if LIT_RE:
        s, n = LIT_RE.subn(MASK, s)
        STATS["계정·기기 식별값"] += n
    if NAME_RE:
        s, n = NAME_RE.subn(MASK, s)
        STATS["이름·별명"] += n
    return re.sub(r"@@@(?:[ \t]*@@@)+", MASK, s)


def residual(s):
    """가린 뒤에도 남은 패턴을 찾는다 (--check)."""
    hits = []
    if LIT_RE:
        hits += [("계정·기기 식별값", m.group(0)) for m in LIT_RE.finditer(s)]
    if NAME_RE:
        hits += [("이름·별명", m.group(0)) for m in NAME_RE.finditer(s)]
    for label, rx, fn in RULES:
        for m in rx.finditer(s):
            r = fn(m) if fn else MASK
            if r != m.group(0) and MASK not in m.group(0):
                hits.append((label, m.group(0)))
    return hits


# ───────────────────────── 쓰기 ─────────────────────────

def project_label(folder):
    """-home-jovyan-work-card-engine → card-engine"""
    if folder.startswith("-tmp"):
        return "임시 작업 폴더"
    name = re.sub(r"^-home-jovyan-work-?", "", folder)
    return name or "work"


def summarize(q, n=70):
    q = re.sub(r"\s+", " ", q).strip()
    return q if len(q) <= n else q[:n].rstrip() + "…"


def collect_account_ids():
    """기록에 남은 Claude 계정·조직 UUID — 본문에 나오면 가린다."""
    ids = set()
    rx = re.compile(r'"(?:accountUuid|organizationUuid)"\s*:\s*"([0-9a-f-]{20,})"')
    for f in glob.glob(os.path.join(SRC, "*", "*.jsonl")):
        for line in open(f, errors="ignore"):
            if "Uuid" in line:
                ids.update(rx.findall(line))
    return ids


def main():
    global LIT_RE
    raw_dir = None
    if "--raw" in sys.argv:
        raw_dir = sys.argv[sys.argv.index("--raw") + 1]
        os.makedirs(raw_dir, exist_ok=True)
    acc = collect_account_ids()
    lits = sorted(set(EXTRA_LITERALS) | acc, key=len, reverse=True)
    LIT_RE = re.compile("|".join(re.escape(x) for x in lits)) if lits else None

    os.makedirs(OUT, exist_ok=True)
    for old in glob.glob(os.path.join(OUT, "*.json")):
        os.remove(old)

    index = []
    nq = na = ni = 0
    for f in sorted(glob.glob(os.path.join(SRC, "*", "*.jsonl"))):
        folder = os.path.basename(os.path.dirname(f))
        sid = os.path.basename(f)[:-6]
        turns = extract(f)
        if not turns:
            continue
        if raw_dir:
            json.dump(turns, open(os.path.join(raw_dir, sid + ".json"), "w"), ensure_ascii=False, indent=1)
        for tn in turns:
            tn["q"] = mask(tn["q"])
            for p in tn["parts"]:
                p["answer"] = mask(p["answer"])
                p["interim"] = [mask(x) for x in p["interim"]]
                na += 1
                ni += len(p["interim"])
        nq += len(turns)
        times = [tn["t"] for tn in turns if tn["t"]] + [p["t"] for tn in turns for p in tn["parts"] if p["t"]]
        search = "\n".join([tn["q"] for tn in turns] + [p["answer"] for tn in turns for p in tn["parts"]])
        entry = {
            "id": sid,
            "project": project_label(folder),
            "start": min(times) if times else "",
            "end": max(times) if times else "",
            "title": summarize(turns[0]["q"]),
            "questions": len(turns),
            "answers": sum(len(tn["parts"]) for tn in turns),
        }
        index.append(entry)
        json.dump({"id": sid, "project": entry["project"], "turns": turns},
                  open(os.path.join(OUT, sid + ".json"), "w"), ensure_ascii=False, separators=(",", ":"))
        entry["_search"] = search
    index.sort(key=lambda e: e["start"], reverse=True)
    # 검색용 본문은 따로 (첫 화면을 가볍게)
    json.dump({e["id"]: e.pop("_search").lower() for e in index},
              open(os.path.join(OUT, "search.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"owner": OWNER, "sessions": index,
               "totals": {"sessions": len(index), "questions": nq, "answers": na, "interim": ni}},
              open(os.path.join(OUT, "index.json"), "w"), ensure_ascii=False, separators=(",", ":"))

    print(f"세션 {len(index)} · 질문 {nq} · 답 {na} · 중간 발언 {ni}")
    print("가린 건수:", dict(STATS.most_common()))

    if "--check" in sys.argv:
        bad = Counter()
        samples = {}
        for f in glob.glob(os.path.join(OUT, "*.json")):
            for label, val in residual(open(f).read()):
                bad[label] += 1
                samples.setdefault(label, f"{os.path.basename(f)[:8]}: {val[:6]}…")
        if bad:
            print("남은 패턴:", dict(bad), samples)
            sys.exit(1)
        print("검사 통과: docs/data 에 남은 개인정보 패턴 0건")


if __name__ == "__main__":
    main()
