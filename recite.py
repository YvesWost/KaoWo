"""背题模式数据层：进度、标记、题目指纹与 AI 解析缓存。

背题数据全部落在 data/recite/ 下，和考试会话 data/sessions/ 完全隔离；
原题库 banks/*.json 始终只读，不生成 session 快照。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RECITE_DIR = ROOT / "data" / "recite"
EXPLAIN_DIR = RECITE_DIR / "explanations"

OPTION_TYPES = {"single", "multiple", "judge"}
DOUBT_MAX = 2000
TYPE_LABEL = {
    "single": "单选题",
    "multiple": "多选题",
    "judge": "判断题",
    "fill": "填空题",
    "short": "简答题",
}

_LOCK = threading.RLock()

for _d in (RECITE_DIR, EXPLAIN_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def _now() -> float:
    return time.time()


def _slug(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|]+', "_", str(name or "")).strip()
    return name or "bank"


def progress_path(bank_id: str) -> Path:
    return RECITE_DIR / f"{_slug(bank_id)}.json"


def explanations_path(bank_id: str) -> Path:
    return EXPLAIN_DIR / f"{_slug(bank_id)}.json"


def has_progress(bank_id: str) -> bool:
    """是否已在题库总览启动过该题库的背题（存在进度 json）。"""
    return progress_path(bank_id).is_file()


def start_progress(bank: dict) -> dict:
    """在题库总览点「启动背题」时创建进度 json；已存在则沿用原进度不重置。"""
    bank_id = str(bank.get("id") or "")
    with _LOCK:
        created = not has_progress(bank_id)
        if created:
            payload = {
                "version": 2,
                "bank_id": bank_id,
                "bank_title": str(bank.get("title") or bank_id),
                "updated_at": _now(),
                "current": "",
                "items": {},
            }
            _write_json(progress_path(bank_id), payload)
        result = build_bank_payload(bank)
        result["created"] = created
        return result


def _read_json(path: Path, default: dict) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else default
    except (OSError, ValueError):
        return default


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass


def _answer_list(q: dict) -> list[str]:
    ans = q.get("answer")
    if isinstance(ans, list):
        return [str(x) for x in ans]
    if ans is None:
        return []
    return [str(ans)]


def _options(q: dict) -> list[dict]:
    out = []
    for o in q.get("options") or []:
        if isinstance(o, dict):
            out.append({"key": str(o.get("key", "")), "text": str(o.get("text", ""))})
    return out


def question_fp(q: dict) -> str:
    """题目内容指纹：题型 + 题干 + 选项 + 标准答案。"""
    payload = {
        "type": str(q.get("type") or ""),
        "stem": str(q.get("stem") or "").strip(),
        "options": _options(q),
        "answer": _answer_list(q),
    }
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def make_marks_sig(unknown: bool, marks: list[str]) -> str:
    payload = {"unknown": bool(unknown), "marks": sorted(set(str(m) for m in marks))}
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]


def clean_doubt(raw) -> str:
    if not isinstance(raw, str):
        return ""
    text = raw.replace("\r\n", "\n").replace("\r", "\n").strip()
    return text[:DOUBT_MAX]


def _valid_keys(q: dict) -> set[str]:
    return {o["key"] for o in _options(q)}


def _default_progress(q: dict) -> dict:
    fp = question_fp(q)
    return {
        "fp": fp,
        "seen": 0,
        "last_seen_at": 0.0,
        "unknown": False,
        "favorite": False,
        "doubt": "",
        "marks": [],
        "marks_sig": make_marks_sig(False, []),
        "updated_at": 0.0,
    }


def load_progress(bank_id: str) -> dict:
    data = _read_json(progress_path(bank_id), {})
    items = data.get("items")
    if not isinstance(items, dict):
        items = {}
    return {
        "version": 2,
        "bank_id": data.get("bank_id") or bank_id,
        "bank_title": data.get("bank_title") or "",
        "updated_at": data.get("updated_at") or 0.0,
        "current": str(data.get("current") or ""),
        "items": items,
    }


def load_explanations(bank_id: str) -> dict:
    data = _read_json(explanations_path(bank_id), {})
    items = data.get("items")
    if not isinstance(items, dict):
        items = {}
    return {
        "version": 1,
        "bank_id": data.get("bank_id") or bank_id,
        "updated_at": data.get("updated_at") or 0.0,
        "items": items,
    }


def _stored_progress(progress: dict, q: dict) -> dict:
    qid = str(q.get("id") or "")
    fp = question_fp(q)
    it = (progress.get("items") or {}).get(qid)
    if not isinstance(it, dict) or it.get("fp") != fp:
        return _default_progress(q)
    keys = _valid_keys(q)
    marks = sorted({str(m) for m in (it.get("marks") or []) if str(m) in keys})
    unknown = bool(it.get("unknown"))
    favorite = bool(it.get("favorite"))
    doubt = clean_doubt(it.get("doubt"))
    seen = int(it.get("seen") or 0)
    return {
        "fp": fp,
        "seen": max(0, seen),
        "last_seen_at": float(it.get("last_seen_at") or 0.0),
        "unknown": unknown,
        "favorite": favorite,
        "doubt": doubt,
        "marks": marks,
        "marks_sig": make_marks_sig(unknown, marks),
        "updated_at": float(it.get("updated_at") or 0.0),
    }


def _answer_text(q: dict) -> str:
    ans = _answer_list(q)
    if q.get("type") in OPTION_TYPES:
        return "、".join(ans)
    return " / ".join(ans)


def _build_item(q: dict, no: int, prog: dict, exp_record) -> dict:
    fp = prog["fp"]
    msig = prog["marks_sig"]
    exp = None
    doubt = prog.get("doubt") or ""
    if isinstance(exp_record, dict) and str(exp_record.get("text") or "").strip():
        same = (exp_record.get("fp") == fp
                and exp_record.get("marks_sig") == msig
                and str(exp_record.get("doubt") or "") == doubt)
        exp = {
            "text": str(exp_record.get("text") or "").strip(),
            "state": "fresh" if same else "stale",
            "generated_at": exp_record.get("generated_at") or 0.0,
        }
    return {
        "id": str(q.get("id") or f"q{no}"),
        "no": no,
        "type": str(q.get("type") or ""),
        "type_label": TYPE_LABEL.get(q.get("type"), q.get("type") or ""),
        "score": q.get("score", 0),
        "stem": str(q.get("stem") or ""),
        "options": _options(q),
        "answer": _answer_list(q),
        "answer_text": _answer_text(q),
        "bank_explanation": str(q.get("explanation") or "").strip(),
        "progress": {
            "seen": prog["seen"],
            "unknown": prog["unknown"],
            "favorite": prog["favorite"],
            "doubt": doubt,
            "marks": list(prog["marks"]),
            "last_seen_at": prog["last_seen_at"],
            "updated_at": prog["updated_at"],
        },
        "explanation": exp,
        "fp": fp,
        "marks_sig": msig,
    }


def _needs_explain(p: dict) -> bool:
    return bool(p.get("unknown") or p.get("marks") or str(p.get("doubt") or "").strip())


def _stats(items: list[dict]) -> dict:
    viewed = unknown = marked_q = marked_opt = pending = explained = doubts = 0
    for it in items:
        p = it["progress"]
        marks = p.get("marks") or []
        has_doubt = bool(str(p.get("doubt") or "").strip())
        if p.get("seen", 0) > 0:
            viewed += 1
        if p.get("unknown"):
            unknown += 1
        if has_doubt:
            doubts += 1
        marked_opt += len(marks)
        marked = bool(p.get("unknown")) or bool(marks)
        if marked:
            marked_q += 1
        if not _needs_explain(p):
            continue
        exp = it.get("explanation")
        if exp and exp.get("state") == "fresh":
            explained += 1
        else:
            pending += 1
    return {
        "total": len(items),
        "viewed": viewed,
        "unknown": unknown,
        "marked_question": marked_q,
        "marked_option": marked_opt,
        "doubt": doubts,
        "pending_explain": pending,
        "explained": explained,
    }


def _build_payload(bank: dict, progress: dict, explanations: dict) -> dict:
    items = []
    for i, q in enumerate(bank.get("questions") or []):
        if not isinstance(q, dict):
            continue
        prog = _stored_progress(progress, q)
        qid = str(q.get("id") or f"q{i + 1}")
        exp_record = (explanations.get("items") or {}).get(qid)
        items.append(_build_item(q, i + 1, prog, exp_record))
    return {
        "bank": {
            "id": str(bank.get("id") or ""),
            "title": str(bank.get("title") or bank.get("id") or ""),
        },
        "stats": _stats(items),
        "current": str(progress.get("current") or ""),
        "items": items,
    }


def build_bank_payload(bank: dict) -> dict:
    bank_id = str(bank.get("id") or "")
    with _LOCK:
        progress = load_progress(bank_id)
        explanations = load_explanations(bank_id)
        return _build_payload(bank, progress, explanations)


def update_progress(bank: dict, body: dict) -> dict:
    """更新单题标记/已看/疑问，或批量保存疑问；返回更新后的题目与全库统计。

    批量疑问请求形如 {"doubts": {qid: text}, "doubts_touched": [qid...]}：
    只改 touched 里的题，空字符串表示删除该题疑问，与存疑/不会做互不覆盖。
    """
    if not isinstance(body, dict):
        raise ValueError("请求体必须是 JSON 对象")
    qid = str(body.get("qid") or "").strip()
    raw_doubts = body.get("doubts")
    batch_mode = isinstance(raw_doubts, dict) and not qid
    has_current = "current" in body
    current_qid = str(body.get("current") or "").strip() if has_current else ""
    if not qid and not batch_mode and not has_current:
        raise ValueError("缺少 qid")

    questions = bank.get("questions") or []
    q_map: dict[str, tuple[int, dict]] = {}
    for i, qq in enumerate(questions):
        if isinstance(qq, dict):
            q_map[str(qq.get("id") or f"q{i + 1}")] = (i, qq)
    if qid and qid not in q_map:
        raise ValueError(f"题目不存在：{qid}")
    if has_current and current_qid and current_qid not in q_map:
        raise ValueError(f"题目不存在：{current_qid}")

    bank_id = str(bank.get("id") or "")
    now = _now()
    touched_ids: list[str] = []
    any_change = False
    with _LOCK:
        progress = load_progress(bank_id)

        if batch_mode:
            touched_raw = body.get("doubts_touched")
            target_ids = ([str(x) for x in touched_raw] if isinstance(touched_raw, list)
                          else [str(k) for k in raw_doubts.keys()])
            seen_ids = set()
            for dqid in target_ids:
                if dqid in seen_ids or dqid not in q_map:
                    continue
                seen_ids.add(dqid)
                _, dq = q_map[dqid]
                cur = _stored_progress(progress, dq)
                new_text = clean_doubt(raw_doubts.get(dqid, cur["doubt"]))
                if new_text != cur["doubt"]:
                    cur["doubt"] = new_text
                    cur["updated_at"] = now
                    progress["items"][dqid] = cur
                    any_change = True
                touched_ids.append(dqid)
        elif qid:
            idx, q = q_map[qid]
            cur = _stored_progress(progress, q)
            keys = _valid_keys(q)
            if "marks" in body:
                raw_marks = body.get("marks")
                if not isinstance(raw_marks, list):
                    raise ValueError("marks 必须是选项 key 数组")
                marks = []
                for m in raw_marks:
                    key = str(m)
                    if key not in keys:
                        raise ValueError(f"选项不存在：{m}")
                    if key not in marks:
                        marks.append(key)
                cur["marks"] = sorted(marks)
            if "unknown" in body:
                cur["unknown"] = bool(body.get("unknown"))
            if "favorite" in body:
                cur["favorite"] = bool(body.get("favorite"))
            if "doubt" in body:
                cur["doubt"] = clean_doubt(body.get("doubt"))
            if "seen" in body:
                raw_seen = body.get("seen")
                if isinstance(raw_seen, bool):
                    viewed = raw_seen
                else:
                    try:
                        viewed = int(raw_seen) > 0
                    except (TypeError, ValueError):
                        raise ValueError("seen 必须是 0 或 1")
                cur["seen"] = 1 if viewed else 0
                if viewed:
                    cur["last_seen_at"] = now

            changed = ("marks" in body or "unknown" in body or "favorite" in body
                       or "doubt" in body or "seen" in body)
            if body.get("action") == "view":
                cur["seen"] = int(cur.get("seen") or 0) + 1
                cur["last_seen_at"] = now
                changed = True
            if changed:
                cur["updated_at"] = now
                cur["marks_sig"] = make_marks_sig(cur["unknown"], cur["marks"])
                progress["items"][qid] = cur
                any_change = True
            touched_ids.append(qid)

        if has_current and current_qid != str(progress.get("current") or ""):
            progress["current"] = current_qid
            any_change = True

        if any_change:
            progress["version"] = 2
            progress["bank_id"] = bank_id
            progress["bank_title"] = str(bank.get("title") or bank_id)
            progress["updated_at"] = now
            _write_json(progress_path(bank_id), progress)

        if not qid and not batch_mode:
            return {"ok": True, "current": str(progress.get("current") or "")}

        explanations = load_explanations(bank_id)
        exp_items = explanations.get("items") or {}
        # 统计全库，保证顶部进度和筛选计数同步
        all_items = []
        item_map = {}
        for i, qq in enumerate(questions):
            if not isinstance(qq, dict):
                continue
            qid2 = str(qq.get("id") or f"q{i + 1}")
            p2 = _stored_progress(progress, qq)
            it = _build_item(qq, i + 1, p2, exp_items.get(qid2))
            all_items.append(it)
            item_map[qid2] = it
        result = {
            "ok": True,
            "stats": _stats(all_items),
            "updated": {tid: item_map[tid] for tid in touched_ids if tid in item_map},
        }
        if qid and qid in item_map:
            result["item"] = item_map[qid]
        return result


def reset_progress(bank: dict) -> dict:
    bank_id = str(bank.get("id") or "")
    with _LOCK:
        payload = {
            "version": 2,
            "bank_id": bank_id,
            "bank_title": str(bank.get("title") or bank_id),
            "updated_at": _now(),
            "current": "",
            "items": {},
        }
        _write_json(progress_path(bank_id), payload)
        return build_bank_payload(bank)


def _current_item_map(bank: dict) -> dict:
    progress = load_progress(str(bank.get("id") or ""))
    out = {}
    for i, q in enumerate(bank.get("questions") or []):
        if not isinstance(q, dict):
            continue
        qid = str(q.get("id") or f"q{i + 1}")
        prog = _stored_progress(progress, q)
        out[qid] = (i + 1, q, prog)
    return out


def get_marked(bank: dict, include_done: bool = False, limit: int = 0) -> dict:
    bank_id = str(bank.get("id") or "")
    payload = build_bank_payload(bank)
    counts = {
        "marked": payload["stats"]["marked_question"],
        "doubts": payload["stats"].get("doubt", 0),
        "pending": payload["stats"]["pending_explain"],
        "done": payload["stats"]["explained"],
    }
    out_items = []
    for it in payload["items"]:
        p = it["progress"]
        marks = p.get("marks") or []
        doubt = str(p.get("doubt") or "").strip()
        marked = bool(p.get("unknown")) or bool(marks) or bool(doubt)
        if not marked:
            continue
        exp = it.get("explanation")
        fresh = bool(exp and exp.get("state") == "fresh")
        if not include_done and fresh:
            continue
        out_items.append({
            "qid": it["id"],
            "no": it["no"],
            "type": it["type"],
            "type_label": it["type_label"],
            "stem": it["stem"],
            "options": it["options"],
            "answer": it["answer"],
            "answer_text": it["answer_text"],
            "marks": list(marks),
            "unknown": bool(p.get("unknown")),
            "doubt": doubt,
            "bank_explanation": it["bank_explanation"],
            "existing_explanation": exp["text"] if exp else "",
            "fp": it["fp"],
            "marks_sig": it["marks_sig"],
        })
    total = len(out_items)
    limit = max(0, int(limit or 0))
    if limit:
        out_items = out_items[:limit]
    return {
        "bank": {
            "id": bank_id,
            "title": str(bank.get("title") or bank_id),
            "total": payload["stats"]["total"],
        },
        "counts": counts,
        "returned": len(out_items),
        "remaining": max(0, total - len(out_items)),
        "items": out_items,
    }


def save_explanations(bank: dict, raw_items) -> dict:
    if isinstance(raw_items, str):
        try:
            raw_items = json.loads(raw_items)
        except ValueError as exc:
            raise ValueError(f"items 不是合法 JSON：{exc}") from None
    if isinstance(raw_items, dict):
        raw_items = [raw_items]
    if not isinstance(raw_items, list):
        raise ValueError("items 必须是数组")
    bank_id = str(bank.get("id") or "")
    now = _now()
    with _LOCK:
        current = _current_item_map(bank)
        explanations = load_explanations(bank_id)
        items = explanations["items"]
        saved = 0
        skipped = []
        for raw in raw_items:
            if not isinstance(raw, dict):
                skipped.append({"qid": "", "reason": "条目不是对象"})
                continue
            qid = str(raw.get("qid") or "").strip()
            text = str(raw.get("explanation") if raw.get("explanation") is not None else raw.get("text") or "").strip()
            if not qid or qid not in current:
                skipped.append({"qid": qid, "reason": "题目不存在"})
                continue
            if not text:
                skipped.append({"qid": qid, "reason": "解析为空"})
                continue
            if len(text) > 6000:
                text = text[:6000]
            _, _, prog = current[qid]
            fp = prog["fp"]
            msig = prog["marks_sig"]
            if raw.get("fp") and str(raw.get("fp")) != fp:
                skipped.append({"qid": qid, "reason": "题目内容已变化"})
                continue
            if raw.get("marks_sig") and str(raw.get("marks_sig")) != msig:
                skipped.append({"qid": qid, "reason": "标记已变化，需要重新生成"})
                continue
            doubt = prog.get("doubt") or ""
            if "doubt" in raw and clean_doubt(raw.get("doubt")) != doubt:
                skipped.append({"qid": qid, "reason": "疑问已变化，需要重新生成"})
                continue
            items[qid] = {
                "fp": fp,
                "marks_sig": msig,
                "doubt": doubt,
                "text": text,
                "generated_at": now,
            }
            saved += 1
        if saved:
            explanations["version"] = 1
            explanations["bank_id"] = bank_id
            explanations["updated_at"] = now
            _write_json(explanations_path(bank_id), explanations)
        payload = _build_payload(bank, load_progress(bank_id), explanations)
        return {
            "ok": True,
            "saved": saved,
            "skipped": skipped,
            "pending": payload["stats"]["pending_explain"],
        }


def overview(bank_rows: list[dict]) -> dict:
    banks = []
    for row in bank_rows or []:
        bank_id = str(row.get("id") or "")
        if not has_progress(bank_id):
            continue
        progress = load_progress(bank_id)
        explanations = load_explanations(bank_id)
        exp_items = explanations.get("items") or {}
        viewed = unknown = marked_q = marked_opt = pending = explained = doubts = 0
        for qid, it in (progress.get("items") or {}).items():
            if not isinstance(it, dict):
                continue
            seen = int(it.get("seen") or 0)
            if seen > 0:
                viewed += 1
            marks = [str(m) for m in (it.get("marks") or [])]
            unk = bool(it.get("unknown"))
            doubt = clean_doubt(it.get("doubt"))
            if unk:
                unknown += 1
            if doubt:
                doubts += 1
            marked_opt += len(marks)
            if unk or marks:
                marked_q += 1
            if not unk and not marks and not doubt:
                continue
            exp = exp_items.get(qid)
            fp = it.get("fp")
            msig = it.get("marks_sig") or make_marks_sig(unk, marks)
            fresh = (isinstance(exp, dict) and exp.get("fp") == fp and exp.get("marks_sig") == msig
                     and str(exp.get("doubt") or "") == doubt and bool(str(exp.get("text") or "").strip()))
            if fresh:
                explained += 1
            else:
                pending += 1
        count = int(row.get("count") or 0)
        banks.append({
            "id": bank_id,
            "title": str(row.get("title") or bank_id),
            "count": count,
            "stats": {
                "total": count,
                "viewed": viewed,
                "unknown": unknown,
                "marked_question": marked_q,
                "marked_option": marked_opt,
                "doubt": doubts,
                "pending_explain": pending,
                "explained": explained,
            },
        })
    return {"banks": banks}