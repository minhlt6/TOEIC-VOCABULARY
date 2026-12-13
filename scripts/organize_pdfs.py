"""
Sắp xếp lại toàn bộ file PDF từ vựng TOEIC:
- Bộ ETS 2023: PDF_ETS2023/Test 01..Test 10/Test XX - Part Y.pdf (70 file, sửa tự động file sai Part)
- Bộ ETS 2024: PDF_ETS2024/Test 01..Test 10/Test XX - Listening (LC).pdf & Test XX - Reading (RC).pdf (20 file)
"""
import os
import re
import shutil
import fitz

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ETS2023_ROOT = os.path.join(BASE_DIR, "PDF_ETS2023")
ETS2024_ROOT = os.path.join(BASE_DIR, "PDF_ETS2024")


def inspect_ets2023_header(pdf_path: str):
    doc = fitz.open(pdf_path)
    try:
        p0_lines = [l.strip() for l in doc[0].get_text("text").splitlines() if l.strip()]
        title = p0_lines[0] if p0_lines else ""
        m = re.search(r"TEST\s*(\d+)\s*[-–]\s*PART\s*(\d+)", title, re.I)
        if not m:
            raise ValueError(f"Không tìm thấy mẫu TEST/PART trong {pdf_path}: {title!r}")
        return int(m.group(1)), int(m.group(2)), title
    finally:
        doc.close()


def inspect_ets2024_header(pdf_path: str):
    doc = fitz.open(pdf_path)
    try:
        p0_lines = [l.strip() for l in doc[0].get_text("text").splitlines() if l.strip()]
        title = p0_lines[0] if p0_lines else ""
        m = re.search(r"TEST\s*(\d+)\s*[-–]\s*ETS\s*2024\s*\((LC|RC)\)", title, re.I)
        if not m:
            raise ValueError(f"Không tìm thấy mẫu TEST/ETS 2024 (LC|RC) trong {pdf_path}: {title!r}")
        return int(m.group(1)), m.group(2).upper(), title
    finally:
        doc.close()


def organize_ets2024():
    if not os.path.isdir(ETS2024_ROOT):
        print("Không thấy thư mục PDF_ETS2024, bỏ qua.")
        return

    flat_pdfs = sorted(
        [f for f in os.listdir(ETS2024_ROOT) if f.lower().endswith(".pdf")],
        key=lambda x: [int(s) if s.isdigit() else s.lower() for s in re.split(r"(\d+)", x)],
    )

    if flat_pdfs:
        plan = []
        seen = {}
        for fname in flat_pdfs:
            src = os.path.join(ETS2024_ROOT, fname)
            real_test, real_sec, title = inspect_ets2024_header(src)
            pair = (real_test, real_sec)
            if pair in seen:
                raise RuntimeError(f"Trùng cặp ETS 2024 {pair}: {seen[pair]} và {fname}")
            seen[pair] = fname

            sec_label = "Listening (LC)" if real_sec == "LC" else "Reading (RC)"
            dest_dir = os.path.join(ETS2024_ROOT, f"Test {real_test:02d}")
            dest_name = f"Test {real_test:02d} - {sec_label}.pdf"
            plan.append({
                "src": src,
                "fname": fname,
                "pair": pair,
                "title": title,
                "dest_dir": dest_dir,
                "dest_path": os.path.join(dest_dir, dest_name),
            })

        expected = {(t, s) for t in range(1, 11) for s in ("LC", "RC")}
        missing = expected - set(seen.keys())
        if missing:
            raise RuntimeError(f"Thiếu cặp ETS 2024: {sorted(missing)}")

        for item in plan:
            os.makedirs(item["dest_dir"], exist_ok=True)
            if os.path.exists(item["dest_path"]):
                raise FileExistsError(f"File đích đã tồn tại: {item['dest_path']}")
            shutil.move(item["src"], item["dest_path"])

        print(f"Đã sắp xếp thành công {len(plan)} file PDF ETS 2024 vào {ETS2024_ROOT}\\Test 01..Test 10")
        for it in plan:
            print(f"  {it['fname']:15s} --> Test {it['pair'][0]:02d}/{os.path.basename(it['dest_path'])}")

    verify_ets2024()


def verify_ets2024():
    print("\n=== KIỂM CHỨNG 20 FILE PDF ETS 2024 ===")
    ok = 0
    errors = []
    for t in range(1, 11):
        folder = os.path.join(ETS2024_ROOT, f"Test {t:02d}")
        if not os.path.isdir(folder):
            errors.append(f"Thiếu thư mục {folder}")
            continue
        for sec, label in (("LC", "Listening (LC)"), ("RC", "Reading (RC)")):
            fname = f"Test {t:02d} - {label}.pdf"
            fpath = os.path.join(folder, fname)
            if not os.path.isfile(fpath):
                errors.append(f"Thiếu file {fname}")
                continue
            rt, rs, _ = inspect_ets2024_header(fpath)
            if (rt, rs) != (t, sec):
                errors.append(f"Sai khớp bên trong {fname}: Test {rt} ({rs})")
            else:
                ok += 1
    leftovers = [f for f in os.listdir(ETS2024_ROOT) if f.lower().endswith(".pdf")]
    if leftovers:
        errors.append(f"Còn sót file PDF ngoài thư mục con: {leftovers}")
    print(f"Khớp chính xác 100%: {ok}/20 file PDF ETS 2024")
    if errors:
        for e in errors:
            print("  LỖI:", e)
        raise SystemExit(1)


def verify_ets2023():
    print("\n=== KIỂM CHỨNG 70 FILE PDF ETS 2023 ===")
    ok = 0
    for t in range(1, 11):
        for p in range(1, 8):
            fpath = os.path.join(ETS2023_ROOT, f"Test {t:02d}", f"Test {t:02d} - Part {p}.pdf")
            if not os.path.isfile(fpath):
                raise FileNotFoundError(f"Thiếu {fpath}")
            rt, rp, _ = inspect_ets2023_header(fpath)
            if (rt, rp) != (t, p):
                raise RuntimeError(f"Sai khớp {fpath}")
            ok += 1
    print(f"Khớp chính xác 100%: {ok}/70 file PDF ETS 2023")


def main():
    organize_ets2024()
    verify_ets2023()
    print("\nHOÀN TẤT KIỂM CHỨNG CẢ 90 FILE PDF (70 ETS 2023 + 20 ETS 2024)!")


if __name__ == "__main__":
    main()
