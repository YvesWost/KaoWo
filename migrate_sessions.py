"""一次性迁移：把旧版会话文件补齐到当前格式。

做三件事：
1. data/sessions/<sid>.json 补 bank_src / origin / question_count / order 四个字段，
   bank_src 通过快照题目集合反查 banks/ 里的源题库（要求题量相等、题干集合完全一致）。
2. banks/_session_<sid>.json 快照补 src 字段（来源题库 id）。
3. 顺带核对 data/sessions 与 banks/_session_* 一一对应，孤儿快照只报告不删。

幂等：已有字段的会话不会被改动。备份目录 data/backups/<时间戳>/ 保留迁移前的原文件。
"""
from __future__ import annotations

import json
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import server as srv  # noqa: E402

BANKS = srv.BANKS_DIR
SESSIONS = srv.DATA_DIR
STAMP = time.strftime("%Y%m%d-%H%M%S")
BACKUP = ROOT / "data" / "backups" / f"migrate-{STAMP}"


def _stems(questions: list[dict]) -> list[str]:
    return [q.get("stem", "") for q in questions if q.get("stem")]


def _bank_index() -> dict[tuple[int, frozenset], str]:
    idx: dict[tuple[int, frozenset], str] = {}
    for p in sorted(BANKS.glob("*.json")):
        if p.name.startswith("_"):
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        qs = data.get("questions") or []
        stems = _stems(qs)
        if not stems:
            continue
        idx[(len(stems), frozenset(stems))] = data.get("id") or p.stem
    return idx


def _find_bank_src(sub: dict, idx: dict) -> str | None:
    stems = _stems(sub.get("questions") or [])
    if not stems:
        return None
    return idx.get((len(stems), frozenset(stems)))


def _atomic_write(path: Path, obj: dict) -> None:
    tmp = path.with_name(f"{path.name}.migrate.tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def main() -> int:
    BACKUP.mkdir(parents=True, exist_ok=True)
    idx = _bank_index()
    changed_sessions = changed_snaps = 0
    orphans: list[str] = []
    missing_snap: list[str] = []

    for path in sorted(SESSIONS.glob("*.json")):
        try:
            sess = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            print(f"[跳过] {path.name}: 读不出来 ({exc})")
            continue
        if not isinstance(sess, dict) or not sess.get("id"):
            print(f"[跳过] {path.name}: 不是会话文件")
            continue
        sid = sess["id"]
        snap = BANKS / f"{srv._slug(sess.get('bank') or '')}.json"
        if not snap.exists():
            missing_snap.append(sid)
        sub = {}
        if snap.exists():
            try:
                sub = json.loads(snap.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                sub = {}

        before = dict(sess)
        if not sess.get("bank_src"):
            src = sub.get("src") or _find_bank_src(sub, idx)
            if src:
                sess["bank_src"] = src
        sess.setdefault("origin", "mcp")
        if not sess.get("question_count"):
            n = len(sub.get("questions") or [])
            sess["question_count"] = n if n else len((sess.get("result") or {}).get("items") or [])
        sess.setdefault("order", "original")

        if sess != before:
            shutil.copy2(path, BACKUP / path.name)
            _atomic_write(path, sess)
            changed_sessions += 1
            print(f"[会话] {sid}: bank_src={sess.get('bank_src')} 题数={sess['question_count']} "
                  f"origin={sess['origin']} 标题={sess.get('title')}")

        if snap.exists() and isinstance(sub, dict) and not sub.get("src"):
            src = sess.get("bank_src") or _find_bank_src(sub, idx)
            if src:
                shutil.copy2(snap, BACKUP / snap.name)
                sub["src"] = src
                _atomic_write(snap, sub)
                changed_snaps += 1
                print(f"[快照] {snap.name}: src={src}")

    session_ids = {p.stem for p in SESSIONS.glob("*.json")}
    for snap in sorted(BANKS.glob("_session_*.json")):
        if snap.stem[len("_session_"):] not in session_ids:
            orphans.append(snap.name)

    print()
    print(f"迁移完成：会话补字段 {changed_sessions} 个，快照补 src {changed_snaps} 个")
    print(f"备份目录：{BACKUP}")
    if missing_snap:
        print(f"缺快照的会话（打不开试卷，仅结果页可用）：{', '.join(missing_snap)}")
    if orphans:
        print(f"孤儿快照（没有对应会话，可删）：{', '.join(orphans)}")
    if not missing_snap and not orphans:
        print("会话与快照一一对应，没有孤儿。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
