"""가릴 낱말 목록의 틀. 이 파일을 masklist.py 로 복사해 채운다.
masklist.py 에는 가릴 이름·값이 그대로 적히므로 저장소에 올리지 않는다 (.gitignore)."""

# 사람 이름·별명·계정 이름 (대소문자 구분 없이 부분 일치로 가린다)
NAMES = [
    # "홍길동", "gildong",
]

# 그대로 일치하면 가리는 값 (채팅 ID, 암호 문구 등)
EXTRA_LITERALS = [
]

# 추가 정규식 (종류 이름, 정규식)
EXTRA_REGEX = [
    # ("메일 계정 이름", r"myaccount\d*"),
]

# 8자리 숫자지만 가리지 않을 것 (학번이 아닌 것이 확인된 값)
KEEP_NUMBERS = set()
