"""
Trích xuất toàn bộ từ vựng TOEIC từ cả 2 bộ đề:
- ETS 2023: PDF_ETS2023/Test 01..Test 10/Test XX - Part 1..7.pdf (70 file)
- ETS 2024: PDF_ETS2024/Test 01..Test 10/Test XX - Listening (LC) & Reading (RC).pdf (20 file)

Giữ nguyên toàn bộ ID cũ của ETS 2023 (t01-p1-001...) để tương thích 100% với tiến độ SRS đã lưu.
Khôi phục 100% dấu nặng tiếng Việt (\x03 -> \u0323 -> NFC sau khi ghép span), trích xuất toàn bộ ảnh minh họa,
và tính thống kê tần suất xuyên suốt cả ETS 2023 & ETS 2024.
"""
import io
import json
import os
import re
import unicodedata
from collections import Counter, defaultdict

import fitz
from PIL import Image

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDF_2023_ROOT = os.path.join(BASE_DIR, "PDF_ETS2023")
PDF_2024_ROOT = os.path.join(BASE_DIR, "PDF_ETS2024")
APP_DIR = os.path.join(BASE_DIR, "app")
DATA_DIR = os.path.join(APP_DIR, "data")
IMG_DIR = os.path.join(APP_DIR, "assets", "images")

VIET_CHAR_RE = re.compile(
    r"[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ"
    r"ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]"
)

POS_ATOM = r"(?:phrasal\s+v\.?|n\.?\s*phr\.?|v\.?\s*phr\.?|v\.?\s*phrase|n\.?\s*phrase|adj\.?\s*phr\.?|n|v|adj|adv|prep|conj|pron|det|interj|phr|phrase|idiom|a|vp|np)\.?"
POS_TAG_RE = re.compile(
    rf"\(\s*{POS_ATOM}(?:\s*[,/&]\s*{POS_ATOM})*\s*\)",
    re.I,
)


def fix_viet(text: str) -> str:
    text = text.replace("\x03", "\u0323")
    text = text.replace("\u0340", "\u0300").replace("\u0341", "\u0301")
    return unicodedata.normalize("NFC", text)


def clean_join(lines):
    if not lines:
        return ""
    res = lines[0].strip()
    for nxt in lines[1:]:
        nxt = nxt.strip()
        if not nxt:
            continue
        if res.endswith("-") and not res.endswith(" -") and nxt and (nxt[0].islower() or nxt[0] in "ˈˌ"):
            prefix = res.rsplit(" ", 1)[-1][:-1].lower()
            keep_hyphen_prefixes = {
                "high", "low", "well", "self", "non", "pre", "post", "sub", "semi", "multi",
                "full", "part", "long", "short", "two", "three", "four", "one", "up", "off",
                "on", "in", "out", "co", "re", "anti", "mid", "over", "under", "cross", "time",
                "cost", "user", "eco", "family", "pan", "stain", "cutting", "fund", "check",
                "hands", "follow", "step", "run", "built", "ready", "first", "second", "third",
                "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
                "face", "day", "year", "month", "week", "hour", "minute", "e", "x", "t",
            }
            if prefix in keep_hyphen_prefixes:
                res = res + nxt
            else:
                res = res[:-1] + nxt
        else:
            res = res + " " + nxt
    return unicodedata.normalize("NFC", re.sub(r"\s+", " ", res).strip())


def split_ipa_and_meaning(def_text: str):
    s = def_text.strip()
    if not s.startswith("/"):
        return "", s

    pos = 0
    n = len(s)
    last_ipa_end = 0
    while pos < n:
        m_sep = re.match(r"[\s\-=→~,&;]*", s[pos:])
        sep_len = m_sep.end() if m_sep else 0
        next_pos = pos + sep_len
        if next_pos >= n or s[next_pos] != "/":
            break
        close_idx = s.find("/", next_pos + 1)
        if close_idx == -1:
            break
        chunk = s[next_pos + 1 : close_idx]
        if VIET_CHAR_RE.search(chunk) or len(chunk) > 140:
            break
        pos = close_idx + 1
        last_ipa_end = pos

    if last_ipa_end > 0:
        ipa = s[:last_ipa_end].strip()
        meaning = s[last_ipa_end:].strip()
        meaning = re.sub(r"^[/:\-–]+\s*", "", meaning).strip()
        if not meaning:
            return "", s
        return ipa, meaning
    return "", s


def normalize_pos(term_str: str):
    found = POS_TAG_RE.findall(term_str)
    if not found:
        m = re.findall(r"\(([^()]{1,18})\)", term_str)
        candidates = [x.strip().lower().rstrip(".") for x in m]
    else:
        candidates = [x.strip("() ").lower().rstrip(".") for x in found]

    tags = []
    for c in candidates:
        parts = re.split(r"[,/&]+", c)
        for p in parts:
            p = p.strip().rstrip(".")
            if "phrasal" in p:
                tags.append("phrasal v")
            elif p in ("n", "noun"):
                tags.append("n")
            elif p in ("v", "verb"):
                tags.append("v")
            elif p in ("adj", "a", "adjective"):
                tags.append("adj")
            elif p in ("adv", "adverb"):
                tags.append("adv")
            elif "phr" in p or "phrase" in p:
                tags.append("phrase")
            elif p in ("prep", "preposition"):
                tags.append("prep")
            elif p in ("conj", "conjunction"):
                tags.append("conj")
            elif p in ("idiom",):
                tags.append("idiom")
    uniq = []
    for t in tags:
        if t not in uniq:
            uniq.append(t)
    if not uniq:
        return "phrase" if len(term_str.split()) >= 3 else "other"
    return "/".join(uniq[:2])


def build_headword_and_speak(term_str: str):
    clean = POS_TAG_RE.sub("", term_str)
    clean = re.sub(r"\s+", " ", clean).strip(" .;")
    headword = clean

    speak = clean
    speak = speak.replace("=>", ". ").replace("->", ". ")
    speak = speak.replace("=", ", ")
    speak = re.sub(r"\bsb\b", "somebody", speak, flags=re.I)
    speak = re.sub(r"\bsth\b", "something", speak, flags=re.I)
    speak = re.sub(r"\s+", " ", speak).strip()
    return headword, speak


def norm_freq_key(headword: str) -> str:
    primary = re.split(r"=>|->|=", headword)[0]
    primary = re.sub(r"\([^)]*\)", "", primary)
    primary = re.sub(r"[^\w\s'-]", " ", primary).lower()
    primary = re.sub(r"\s+", " ", primary).strip()
    return primary


def save_optimized_image(doc, xref: int, dest_path: str) -> bool:
    img_dict = doc.extract_image(xref)
    if not img_dict or not img_dict.get("image"):
        return False
    im = Image.open(io.BytesIO(img_dict["image"]))
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        bg = Image.new("RGB", im.size, (255, 255, 255))
        im_rgba = im.convert("RGBA")
        bg.paste(im_rgba, mask=im_rgba.split()[-1])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    max_w = 420
    if im.width > max_w:
        new_h = max(1, int(im.height * (max_w / im.width)))
        im = im.resize((max_w, new_h), Image.Resampling.LANCZOS)
    im.save(dest_path, format="JPEG", quality=82, optimize=True)
    return True


def parse_quizlet_pdf(pdf_path: str, book: str, test_num: int, part_num, section: str, section_label: str):
    doc = fitz.open(pdf_path)
    try:
        p0_lines = [l.strip() for l in doc[0].get_text("text").splitlines() if l.strip()]
        title = fix_viet(p0_lines[0]) if p0_lines else f"ETS {book} - TEST {test_num} - {section_label}"
        url_m = re.search(r"(https://quizlet\.com/\S+)", "\n".join(p0_lines[:3]))
        quizlet_url = url_m.group(1) if url_m else ""

        def_xs = []
        for p in doc:
            for b in p.get_text("dict")["blocks"]:
                if b["type"] != 0:
                    continue
                for line in b["lines"]:
                    if 55.0 <= line["bbox"][1] <= 752.0:
                        for s in line["spans"]:
                            if "ExtraCondensed" in s["font"] and s["bbox"][0] > 140 and s["text"].strip():
                                def_xs.append(round(s["bbox"][0], 1))
        most_common_def_x = Counter(def_xs).most_common(1)[0][0] if def_xs else 240.0
        def_thresh = most_common_def_x - 10.0

        rows = []
        cur = None

        for p in doc:
            anchors = []
            terms = []
            defs = []
            imgs = []

            for b in p.get_text("dict")["blocks"]:
                if b["type"] != 0:
                    continue
                for line in b["lines"]:
                    ly0 = line["bbox"][1]
                    if ly0 < 55.0 or ly0 > 752.0:
                        continue
                    col_spans = {"num": [], "term": [], "def": []}
                    col_x = {}
                    for s in line["spans"]:
                        stxt = fix_viet(s["text"])
                        if not stxt.strip():
                            continue
                        sx0 = s["bbox"][0]
                        font = s["font"]
                        if font == "Helvetica" and stxt.strip() == "\u2019" and sx0 >= def_thresh:
                            stxt = " → "
                        if sx0 < 40.0 and "ExtraCondensed" in font and re.match(r"^\d+\.$", stxt.strip()):
                            col = "num"
                        elif sx0 < def_thresh:
                            col = "term"
                        else:
                            col = "def"
                        col_spans[col].append((sx0, stxt))
                        if col not in col_x:
                            col_x[col] = sx0

                    if col_spans["num"]:
                        num_str = unicodedata.normalize(
                            "NFC", "".join(t for _, t in sorted(col_spans["num"], key=lambda z: z[0]))
                        ).strip()
                        anchors.append((ly0, int(num_str[:-1])))
                    if col_spans["term"]:
                        t_str = unicodedata.normalize(
                            "NFC", "".join(t for _, t in sorted(col_spans["term"], key=lambda z: z[0]))
                        ).strip()
                        if t_str:
                            terms.append((ly0, col_x["term"], t_str))
                    if col_spans["def"]:
                        d_str = unicodedata.normalize(
                            "NFC", "".join(t for _, t in sorted(col_spans["def"], key=lambda z: z[0]))
                        ).strip()
                        if d_str:
                            defs.append((ly0, col_x["def"], d_str))

            for im in p.get_image_info(xrefs=True):
                x0, y0, x1, y1 = im["bbox"]
                if not (x0 < 60 and y0 < 60 and x1 < 70 and y1 < 70):
                    imgs.append((y0, x0, im["xref"]))

            anchors.sort(key=lambda a: a[0])
            terms.sort(key=lambda t: (t[0], t[1]))
            defs.sort(key=lambda d: (d[0], d[1]))
            imgs.sort(key=lambda i: (i[0], i[1]))

            page_rows = [{"num": anum, "anchor_y": ay, "term": [], "def": [], "imgs": []} for ay, anum in anchors]

            def assign_to_row(item_y):
                chosen = None
                for r in page_rows:
                    if item_y >= r["anchor_y"] - 4.5:
                        chosen = r
                    else:
                        break
                return chosen if chosen is not None else cur

            for ty, _, ttxt in terms:
                target = assign_to_row(ty)
                if target is not None:
                    target["term"].append(ttxt)
            for dy, _, dtxt in defs:
                target = assign_to_row(dy)
                if target is not None:
                    target["def"].append(dtxt)
            for iy, _, xref in imgs:
                target = assign_to_row(iy)
                if target is not None:
                    target["imgs"].append(xref)

            rows.extend(page_rows)
            if page_rows:
                cur = page_rows[-1]

        nums = [r["num"] for r in rows]
        if nums != list(range(1, len(rows) + 1)):
            raise RuntimeError(f"Lỗi thứ tự số tại {pdf_path}: {nums[:5]}..{nums[-5:]}")

        parsed_items = []
        img_count = 0
        for r in rows:
            term_full = clean_join(r["term"])
            def_full = clean_join(r["def"])
            if not term_full or not def_full:
                raise RuntimeError(f"Mục rỗng tại {pdf_path} #{r['num']}: term={term_full!r}, def={def_full!r}")

            ipa, meaning = split_ipa_and_meaning(def_full)
            pos = normalize_pos(term_full)
            headword, speak_text = build_headword_and_speak(term_full)
            if "=>" in term_full or "->" in term_full:
                card_type = "paraphrase"
            elif "=" in term_full:
                card_type = "synonym"
            else:
                card_type = "standard"

            if book == "2023":
                word_id = f"t{test_num:02d}-p{part_num}-{r['num']:03d}"
                img_fname = f"t{test_num:02d}_p{part_num}_{r['num']:03d}.jpg"
            else:
                sec_lower = section.lower()
                word_id = f"e24-t{test_num:02d}-{sec_lower}-{r['num']:03d}"
                img_fname = f"e24_t{test_num:02d}_{sec_lower}_{r['num']:03d}.jpg"

            rel_img = None
            if r["imgs"]:
                img_abs = os.path.join(IMG_DIR, img_fname)
                if save_optimized_image(doc, r["imgs"][0], img_abs):
                    rel_img = f"assets/images/{img_fname}"
                    img_count += 1

            parsed_items.append({
                "id": word_id,
                "book": book,
                "test": test_num,
                "part": part_num,
                "section": section,
                "sectionLabel": section_label,
                "num": r["num"],
                "term": term_full,
                "headword": headword,
                "speakText": speak_text,
                "pos": pos,
                "ipa": ipa,
                "meaning": meaning,
                "type": card_type,
                "image": rel_img,
            })

        deck_meta = {
            "key": f"2023-{test_num}-{part_num}" if book == "2023" else f"2024-{test_num}-{section}",
            "book": book,
            "test": test_num,
            "part": part_num,
            "section": section,
            "sectionLabel": section_label,
            "title": title,
            "count": len(parsed_items),
            "images": img_count,
            "quizletUrl": quizlet_url,
        }
        return deck_meta, parsed_items
    finally:
        doc.close()


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(IMG_DIR, exist_ok=True)

    decks = []
    words = []

    # 1. Bộ ETS 2023 (10 Test × 7 Part = 70 file)
    for t in range(1, 11):
        for p in range(1, 8):
            pdf_path = os.path.join(PDF_2023_ROOT, f"Test {t:02d}", f"Test {t:02d} - Part {p}.pdf")
            if not os.path.isfile(pdf_path):
                raise FileNotFoundError(f"Không tìm thấy {pdf_path}")
            sec = "LC" if p <= 4 else "RC"
            dmeta, items = parse_quizlet_pdf(pdf_path, "2023", t, p, sec, f"Part {p}")
            decks.append(dmeta)
            words.extend(items)

    # 2. Bộ ETS 2024 (10 Test × LC/RC = 20 file)
    if os.path.isdir(PDF_2024_ROOT):
        for t in range(1, 11):
            for sec, label in (("LC", "Listening (LC)"), ("RC", "Reading (RC)")):
                pdf_path = os.path.join(PDF_2024_ROOT, f"Test {t:02d}", f"Test {t:02d} - {label}.pdf")
                if not os.path.isfile(pdf_path):
                    raise FileNotFoundError(f"Không tìm thấy {pdf_path}")
                dmeta, items = parse_quizlet_pdf(pdf_path, "2024", t, None, sec, label)
                decks.append(dmeta)
                words.extend(items)

    # Thống kê tần suất xuyên suốt cả ETS 2023 & ETS 2024
    freq_map = defaultdict(list)
    for w in words:
        key = norm_freq_key(w["headword"])
        w["_key"] = key
        if key:
            loc = f"23:T{w['test']}-P{w['part']}" if w["book"] == "2023" else f"24:T{w['test']}-{w['section']}"
            freq_map[key].append((w["book"], f"{w['book']}-T{w['test']}", loc))

    high_freq_keys = set()
    cross_book_keys = set()
    for w in words:
        key = w.pop("_key")
        entries = freq_map.get(key, [])
        uniq_locs = list(dict.fromkeys(e[2] for e in entries))
        uniq_tests = {e[1] for e in entries}
        uniq_books = {e[0] for e in entries}
        w["frequency"] = len(uniq_locs)
        w["testSpread"] = len(uniq_tests)
        w["bookSpread"] = len(uniq_books)
        w["appearsIn"] = uniq_locs
        if len(uniq_locs) >= 2:
            high_freq_keys.add(key)
        if len(uniq_books) >= 2:
            cross_book_keys.add(key)

    words_2023 = sum(1 for w in words if w["book"] == "2023")
    words_2024 = sum(1 for w in words if w["book"] == "2024")
    total_imgs = sum(1 for w in words if w["image"])
    paraphrase_count = sum(1 for w in words if w["type"] == "paraphrase")
    synonym_count = sum(1 for w in words if w["type"] == "synonym")
    ipa_count = sum(1 for w in words if w["ipa"])

    payload = {
        "meta": {
            "source": "ETS 2023 & ETS 2024 TOEIC",
            "books": ["2023", "2024"],
            "ets2023Words": words_2023,
            "ets2024Words": words_2024,
            "totalWords": len(words),
            "uniqueHeadwords": len(freq_map),
            "highFrequencyWords": sum(1 for w in words if w["frequency"] >= 2),
            "highFrequencyUnique": len(high_freq_keys),
            "crossBookUnique": len(cross_book_keys),
            "paraphraseCount": paraphrase_count,
            "synonymCount": synonym_count,
            "ipaCount": ipa_count,
            "totalImages": total_imgs,
            "decks": decks,
        },
        "words": words,
    }

    json_path = os.path.join(DATA_DIR, "vocab.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    js_path = os.path.join(DATA_DIR, "vocab.js")
    with open(js_path, "w", encoding="utf-8") as f:
        f.write("// Auto-generated by scripts/build_vocab_data.py - DO NOT EDIT MANUALLY\n")
        f.write("window.TOEIC_VOCAB_DATA = ")
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    raw_json_str = open(json_path, encoding="utf-8").read()
    ctrl_left = raw_json_str.count("\\u0003") + raw_json_str.count("\x03")
    missing_imgs = [
        w["image"] for w in words if w["image"] and not os.path.isfile(os.path.join(APP_DIR, w["image"]))
    ]
    empty_fields = [w["id"] for w in words if not w["term"].strip() or not w["meaning"].strip()]

    print("=== HOÀN TẤT TRÍCH XUẤT & GỘP ETS 2023 + ETS 2024 ===")
    print(f"ETS 2023 (70 PDF)           : {words_2023} từ")
    print(f"ETS 2024 (20 PDF)           : {words_2024} từ")
    print(f"TỔNG CỘNG (90 PDF)          : {len(words)} mục từ")
    print(f"Từ gốc duy nhất             : {len(freq_map)}")
    print(f"Từ tần suất cao (>=2 lần)   : {len(high_freq_keys)} từ gốc")
    print(f"Từ lặp lại ở CẢ 2023 & 2024 : {len(cross_book_keys)} từ gốc (Cực trọng tâm!)")
    print(f"Có phiên âm IPA             : {ipa_count} ({ipa_count*100/len(words):.1f}%)")
    print(f"Ảnh minh họa tổng cộng      : {total_imgs}")
    print(f"Ký tự lỗi \\x03 còn sót      : {ctrl_left}")
    print(f"Mục rỗng / Ảnh thiếu        : {len(empty_fields)} / {len(missing_imgs)}")
    print(f"Đã ghi: {json_path} ({os.path.getsize(json_path)/1024:.1f} KB)")
    print(f"Đã ghi: {js_path} ({os.path.getsize(js_path)/1024:.1f} KB)")

    if ctrl_left or missing_imgs or empty_fields:
        raise SystemExit(1)

    print("\n--- Mẫu kiểm chứng ETS 2024 ---")
    for wid in ("e24-t01-lc-001", "e24-t01-lc-002", "e24-t02-lc-007", "e24-t01-rc-001", "e24-t09-rc-001", "e24-t10-rc-080"):
        w = next((x for x in words if x["id"] == wid), None)
        if w:
            print(f"  {w['id']} [{w['pos']}|freq={w['frequency']}|books={w['bookSpread']}|img={bool(w['image'])}]: {w['term']} | IPA={w['ipa']} | VI={w['meaning']}")


if __name__ == "__main__":
    main()
