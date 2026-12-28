"""Generate 5 realistic PDF comparison test suites with ground_truth.json."""

from __future__ import annotations

import io
import json
import math
import random
from pathlib import Path

import fitz  # PyMuPDF
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT_DIR = Path(__file__).resolve().parent.parent / "test-data"
FONT_REG = r"C:\Windows\Fonts\msjh.ttc"
FONT_BOLD = r"C:\Windows\Fonts\msjhbd.ttc"

A4_W, A4_H = 595.0, 842.0


def norm_box(x0: float, y0: float, x1: float, y1: float, w: float = A4_W, h: float = A4_H) -> dict:
    return {
        "x": round(max(0.0, x0 / w), 4),
        "y": round(max(0.0, y0 / h), 4),
        "w": round(min(1.0, (x1 - x0) / w), 4),
        "h": round(min(1.0, (y1 - y0) / h), 4),
    }


_FONT_CACHE: dict[str, fitz.Font] = {}


def make_font(name: str, path: str) -> fitz.Font:
    f = _FONT_CACHE.get(name)
    if f is None:
        f = fitz.Font(fontname=name, fontfile=path)
        _FONT_CACHE[name] = f
    return f


def draw_text(
    page: fitz.Page,
    x: float,
    y: float,
    text: str,
    size: float = 11,
    color=(0.1, 0.1, 0.12),
    bold: bool = False,
) -> fitz.Rect:
    fontname = "msjhbd" if bold else "msjh"
    fontfile = FONT_BOLD if bold else FONT_REG
    page.insert_font(fontname=fontname, fontfile=fontfile)
    rc = page.insert_text(fitz.Point(x, y), text, fontsize=size, fontname=fontname, color=color)
    _ = rc
    # Approximate bounding box for ground-truth tracking
    f = make_font(fontname, fontfile)
    tw = f.text_length(text, fontsize=size)
    return fitz.Rect(x, y - size * 0.92, x + tw, y + size * 0.25)


def draw_header_footer(page: fitz.Page, doc_id: str, page_num: int, total_pages: int, footer_note: str = "機密文件 — 僅供內部審閱"):
    # Solid dark navy banner header (tests illumination normalization dark-banner guard)
    page.draw_rect(fitz.Rect(0, 0, A4_W, 56), color=None, fill=(0.10, 0.18, 0.32))
    draw_text(page, 40, 35, "宏遠科技股份有限公司  採購合約書", size=16, color=(1, 1, 1), bold=True)
    draw_text(page, A4_W - 180, 35, f"文件編號：{doc_id}", size=10, color=(0.88, 0.92, 0.98))
    page.draw_line(fitz.Point(40, A4_H - 46), fitz.Point(A4_W - 40, A4_H - 46), color=(0.7, 0.74, 0.78), width=0.8)
    draw_text(page, 40, A4_H - 28, footer_note, size=9, color=(0.38, 0.42, 0.48))
    draw_text(page, A4_W - 115, A4_H - 28, f"第 {page_num} / {total_pages} 頁", size=9, color=(0.38, 0.42, 0.48))


def draw_table(page: fitz.Page, top: float, rows: list[list[str]], col_widths: list[float], text_color=(0.1, 0.1, 0.12)):
    x0 = 40.0
    row_h = 28.0
    total_w = sum(col_widths)
    rects = []
    for r_idx, row in enumerate(rows):
        y0 = top + r_idx * row_h
        fill = (0.91, 0.94, 0.97) if r_idx == 0 else ((0.98, 0.985, 0.99) if r_idx % 2 == 0 else (1, 1, 1))
        page.draw_rect(fitz.Rect(x0, y0, x0 + total_w, y0 + row_h), color=(0.55, 0.6, 0.68), fill=fill, width=0.7)
        cx = x0
        row_rects = []
        for c_idx, cell in enumerate(row):
            cw = col_widths[c_idx]
            page.draw_line(fitz.Point(cx, y0), fitz.Point(cx, y0 + row_h), color=(0.55, 0.6, 0.68), width=0.7)
            draw_text(page, cx + 8, y0 + 18, cell, size=10, color=text_color, bold=(r_idx == 0))
            row_rects.append(fitz.Rect(cx, y0, cx + cw, y0 + row_h))
            cx += cw
        rects.append(row_rects)
    return rects


def draw_stamp(page: fitz.Page, cx: float, cy: float, text_top: str, text_bot: str, color=(0.78, 0.15, 0.15)):
    r = fitz.Rect(cx - 48, cy - 48, cx + 48, cy + 48)
    page.draw_oval(r, color=color, width=2.4)
    page.draw_oval(fitz.Rect(cx - 41, cy - 41, cx + 41, cy + 41), color=color, width=0.9)
    draw_text(page, cx - 30, cy - 6, text_top, size=12, color=color, bold=True)
    draw_text(page, cx - 26, cy + 16, text_bot, size=11, color=color, bold=True)
    return r


def rasterize_page(doc: fitz.Document, page_index: int, dpi: int = 180) -> Image.Image:
    page = doc[page_index]
    mat = fitz.Matrix(dpi / 72.0, dpi / 72.0)
    pix = page.get_pixmap(matrix=mat, colorspace=fitz.csRGB, alpha=False)
    return Image.frombytes("RGB", [pix.width, pix.height], pix.samples)


def simulate_scan(
    img: Image.Image,
    angle_deg: float = 0.0,
    shift_xy: tuple[float, float] = (0.0, 0.0),
    scale: float = 1.0,
    paper_tint: tuple[int, int, int] = (247, 243, 227),
    noise_std: float = 4.5,
    dust_count: int = 30,
    jpeg_quality: int = 78,
    seed: int = 42,
) -> Image.Image:
    rng = random.Random(seed)
    np_rng = np.random.default_rng(seed)

    # Apply geometric warp around center: rotate + scale + translate
    w, h = img.size
    cx, cy = w / 2.0, h / 2.0
    rad = math.radians(-angle_deg)
    cos_a = math.cos(rad) / scale
    sin_a = math.sin(rad) / scale
    dx, dy = shift_xy
    # PIL affine maps output (x, y) -> input (ax + by + c, dx + ey + f)
    a = cos_a
    b = -sin_a
    c = cx - a * (cx + dx) - b * (cy + dy)
    d = sin_a
    e = cos_a
    f = cy - d * (cx + dx) - e * (cy + dy)

    warped = img.transform(
        (w, h),
        Image.Transform.AFFINE,
        (a, b, c, d, e, f),
        resample=Image.Resampling.BICUBIC,
        fillcolor=(255, 255, 255),
    )

    # Paper tint (multiply white towards warm paper color)
    arr = np.asarray(warped, dtype=np.float32)
    tint = np.array(paper_tint, dtype=np.float32) / 255.0
    arr = arr * tint

    # Subtle illumination gradient across page (top-left brighter, bottom-right slightly darker)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    grad = 1.02 - 0.07 * (0.5 * xx / w + 0.5 * yy / h)
    arr = arr * grad[:, :, None]

    # Sensor noise
    if noise_std > 0:
        arr += np_rng.normal(0.0, noise_std, arr.shape)

    arr = np.clip(arr, 0, 255).astype(np.uint8)
    out = Image.fromarray(arr, mode="RGB")

    # Slight optical blur
    out = out.filter(ImageFilter.GaussianBlur(radius=0.35))

    # Random tiny dust specks (1-2px radius)
    if dust_count > 0:
        draw = ImageDraw.Draw(out)
        for _ in range(dust_count):
            px = rng.randint(20, w - 20)
            py = rng.randint(20, h - 20)
            rad_px = rng.choice([0, 1])
            shade = rng.randint(50, 110)
            draw.ellipse((px - rad_px, py - rad_px, px + rad_px, py + rad_px), fill=(shade, shade, shade))

    # JPEG compression
    buf = io.BytesIO()
    out.save(buf, format="JPEG", quality=jpeg_quality)
    buf.seek(0)
    return Image.open(buf).convert("RGB")


def images_to_pdf(images: list[Image.Image], path: Path) -> None:
    doc = fitz.open()
    for im in images:
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=88)
        page = doc.new_page(width=A4_W, height=A4_H)
        page.insert_image(fitz.Rect(0, 0, A4_W, A4_H), stream=buf.getvalue())
    doc.save(str(path), deflate=True)
    doc.close()


def generate_suite_01_digital_contract() -> dict:
    """3-page digital contract with 12 edits of varying sizes (tests global Top 10 ranking)."""
    gt_edits = []

    def build_doc(variant: str) -> fitz.Document:
        doc = fitz.open()
        # --- Page 1 ---
        p1 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(
            p1,
            "HY-2026-0881" if variant == "left" else "HY-2026-0882",  # Edit #12 small (header ID)
            1,
            3,
        )
        draw_text(p1, 40, 96, "一、合約雙方與簽署日期", size=14, bold=True)
        draw_text(p1, 40, 124, "甲方：宏遠科技股份有限公司（統一編號：24581920）", size=11)
        draw_text(p1, 40, 146, "乙方：星辰系統整合有限公司（統一編號：83721945）", size=11)
        date_txt = "簽署日期：2026 年 12 月 01 日" if variant == "left" else "簽署日期：2026 年 12 月 18 日"
        r_date = draw_text(p1, 40, 168, date_txt, size=11)  # small edit

        draw_text(p1, 40, 212, "二、服務範疇與驗收條款", size=14, bold=True)
        if variant == "left":
            para_lines = [
                "1. 乙方應於簽約後三十日內完成雲端文件管理系統之部署、安全性測試",
                "   及基礎教育訓練，並提供繁體中文操作手冊與 API 介接技術規格書。",
                "2. 系統上線後需維持至少 99.5% 之月平均可用率，非計畫性停機時間",
                "   不得超過三小時；如因乙方疏失導致資料遺失，應負完整回復責任。",
                "3. 甲方於收到交付清單後十個工作日內辦理驗收，若有缺失乙方須於",
                "   七個工作日內免費修正並重新提送複驗，逾期將依合約計算違約金。",
            ]
        else:
            # Edit #1: Large multi-line paragraph rewrite!
            para_lines = [
                "1. 乙方應於簽約後四十五日內完成混合雲文件管理平台之全站部署、",
                "   弱點掃描滲透測試與雙語教育訓練，並提交完整資安稽核證明文件。",
                "2. 系統上線後需維持至少 99.95% 之季度平均可用率，單次停機時間",
                "   嚴格不得超過三十分鐘，且必須啟用跨區域異地即時自動備援機制。",
                "3. 甲方於收到全部交付成果後十五個工作日內辦理正式驗收作業，",
                "   若有重大缺失乙方須於三日內完成修補並支付千分之五日懲罰違約金。",
            ]
        for idx, line in enumerate(para_lines):
            draw_text(p1, 40, 240 + idx * 22, line, size=10.5)

        draw_text(p1, 40, 410, "三、專案執行時程摘要", size=14, bold=True)
        schedule_rows = [
            ["階段", "工作項目", "預計完成日", "交付物"],
            ["Phase 1", "需求訪談與架構定案", "2026/12/20", "系統架構書"],
            ["Phase 2", "核心模組開發與整合", "2027/01/25" if variant == "left" else "2027/02/15", "測試環境站台"],
            ["Phase 3", "壓力測試與資安掃描", "2027/02/10", "弱掃報告"],
            ["Phase 4", "正式上線與教育訓練", "2027/02/28", "驗收確認單"],
        ]
        draw_table(p1, 430, schedule_rows, [75, 195, 105, 140])

        draw_text(p1, 40, 620, "備註：本合約條款如有未盡事宜，悉依中華民國相關法令及雙方書面協議辦理。", size=10, color=(0.3, 0.34, 0.4))
        if variant == "right":
            # Add a clear notice box on right (Edit #2: large added block)
            p1.draw_rect(fitz.Rect(40, 660, 555, 735), color=(0.82, 0.18, 0.18), fill=(1.0, 0.96, 0.96), width=1.8)
            draw_text(p1, 56, 688, "【補充條款提示 — 第 1 頁新增】", size=12, color=(0.75, 0.1, 0.1), bold=True)
            draw_text(p1, 56, 714, "本案包含首年 24x7 緊急故障通報支援，回應時間上限為一小時。", size=10.5, color=(0.25, 0.1, 0.1))

        # --- Page 2 ---
        p2 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p2, "HY-2026-0881" if variant == "left" else "HY-2026-0882", 2, 3)
        draw_text(p2, 40, 96, "四、報價明細表（單位：新台幣元，未稅）", size=14, bold=True)
        quote_rows = [
            ["項次", "品項說明", "數量", "單價", "小計"],
            ["1", "企業級核心授權（每年）", "1", "320,000", "320,000"],
            ["2", "雲端儲存空間擴充（10TB）", "2" if variant == "left" else "5", "45,000", "90,000" if variant == "left" else "225,000"],
            ["3", "客製化 ERP 介接開發", "1", "180,000" if variant == "left" else "240,000", "180,000" if variant == "left" else "240,000"],
            ["4", "資安滲透測試服務", "1", "85,000", "85,000"],
            ["5", "教育訓練與技術文件", "3", "18,000", "54,000"],
            ["合計", "專案未稅總價", "", "", "729,000" if variant == "left" else "924,000"],
        ]
        draw_table(p2, 120, quote_rows, [55, 225, 55, 90, 90])

        draw_text(p2, 40, 360, "五、付款方式說明", size=14, bold=True)
        draw_text(p2, 40, 390, "第一期（簽約後）：支付合約總價之 30%。", size=11)
        pay2 = "第二期（初驗後）：支付合約總價之 40%。" if variant == "left" else "第二期（初驗後）：支付合約總價之 35%，尾款延後。"
        draw_text(p2, 40, 416, pay2, size=11)
        draw_text(p2, 40, 442, "第三期（複驗合格）：支付合約總價之 30%。", size=11)

        if variant == "left":
            draw_text(p2, 40, 500, "附註：本報價有效期限為報價單發出日起三十日。", size=10.5)
        else:
            draw_text(p2, 40, 500, "附註：本報價有效期限為報價單發出日起六十日，逾期重新議價。", size=10.5)

        # --- Page 3 ---
        p3 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p3, "HY-2026-0881" if variant == "left" else "HY-2026-0882", 3, 3)
        draw_text(p3, 40, 96, "六、保密義務與智慧財產權", size=14, bold=True)
        draw_text(p3, 40, 126, "雙方因履行本合約所知悉之一切商業、技術及客戶資料均屬機密資訊，", size=10.5)
        draw_text(p3, 40, 148, "未經他方書面同意不得向任何第三人揭露，保密期限自合約終止起五年。", size=10.5)
        draw_text(p3, 40, 170, "乙方依本合約客製開發之程式原始碼與文件著作權歸屬於甲方所有。", size=10.5)

        # Extra small typo change on p3
        draw_text(
            p3,
            40,
            230,
            "聯絡窗口：專案經理 王大明 / 分機 1208" if variant == "left" else "聯絡窗口：專案經理 李志偉 / 分機 1208",
            size=11,
        )

        # Signature section
        draw_text(p3, 40, 340, "七、雙方用印欄", size=14, bold=True)
        p3.draw_rect(fitz.Rect(40, 365, 280, 520), color=(0.5, 0.55, 0.62), width=1.0)
        p3.draw_rect(fitz.Rect(315, 365, 555, 520), color=(0.5, 0.55, 0.62), width=1.0)
        draw_text(p3, 55, 392, "甲方：宏遠科技股份有限公司", size=11, bold=True)
        draw_text(p3, 330, 392, "乙方：星辰系統整合有限公司", size=11, bold=True)
        draw_text(p3, 55, 495, "代表人簽章：", size=10)
        draw_text(p3, 330, 495, "代表人簽章：", size=10)

        if variant == "right":
            draw_stamp(p3, 210, 460, "宏遠科技", "合約專用")

        # Small revision footer edit
        if variant == "left":
            draw_text(p3, 40, 590, "版本：v1.0", size=10)
        else:
            draw_text(p3, 40, 590, "版本：v2.1", size=10)

        return doc

    left_doc = build_doc("left")
    right_doc = build_doc("right")
    left_doc.save(str(OUT_DIR / "01_digital_contract_left.pdf"), deflate=True)
    right_doc.save(str(OUT_DIR / "01_digital_contract_right.pdf"), deflate=True)
    left_doc.close()
    right_doc.close()

    gt_edits = [
        {"name": "p1_header_id", "pageIndex": 0, "box": norm_box(410, 20, 560, 44), "major": False},
        {"name": "p1_sign_date", "pageIndex": 0, "box": norm_box(40, 152, 240, 174), "major": False},
        {"name": "p1_paragraph_rewrite", "pageIndex": 0, "box": norm_box(40, 224, 545, 365), "major": True},
        {"name": "p1_schedule_date", "pageIndex": 0, "box": norm_box(310, 486, 415, 514), "major": False},
        {"name": "p1_added_notice_box", "pageIndex": 0, "box": norm_box(38, 658, 557, 737), "major": True},
        {"name": "p2_quote_row2", "pageIndex": 1, "box": norm_box(320, 176, 555, 204), "major": True},
        {"name": "p2_quote_row3", "pageIndex": 1, "box": norm_box(375, 204, 555, 232), "major": True},
        {"name": "p2_quote_total", "pageIndex": 1, "box": norm_box(465, 288, 555, 316), "major": True},
        {"name": "p2_payment_term2", "pageIndex": 1, "box": norm_box(40, 400, 460, 424), "major": True},
        {"name": "p2_validity_note", "pageIndex": 1, "box": norm_box(40, 484, 470, 508), "major": True},
        {"name": "p3_contact_name", "pageIndex": 2, "box": norm_box(130, 214, 240, 238), "major": False},
        {"name": "p3_company_stamp", "pageIndex": 2, "box": norm_box(158, 408, 262, 512), "major": True},
        {"name": "p3_version_tag", "pageIndex": 2, "box": norm_box(40, 574, 120, 598), "major": False},
    ]

    return {
        "name": "01_digital_contract",
        "left": "01_digital_contract_left.pdf",
        "right": "01_digital_contract_right.pdf",
        "edits": gt_edits,
        "expectMinTop10": 10,
        "expectExactPageCounts": [3, 3],
    }


def generate_suite_02_scanned_skew() -> dict:
    """2-page simulated scan: Right rotated +1.8 deg, shifted, scaled 0.985, tinted, noisy, dusty."""

    def build_doc(variant: str) -> fitz.Document:
        doc = fitz.open()
        # Page 1
        p1 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p1, "SC-2026-019", 1, 2)
        draw_text(p1, 40, 100, "設備驗收檢查表（掃描件測試）", size=15, bold=True)
        draw_text(p1, 40, 132, "專案名稱：自動化倉儲條碼辨識系統升級案", size=11)
        draw_text(p1, 40, 158, "驗收地點：桃園觀音物流中心 B 棟", size=11)

        rows = [
            ["編號", "檢查項目", "規格標準", "實測結果"],
            ["A-01", "掃描槍讀取速度", ">= 200 次/秒", "220 次/秒"],
            ["A-02", "夜間低光源辨識率", ">= 98.0%", "98.6%" if variant == "left" else "93.2%"],
            ["A-03", "輸送帶最大荷重", "50 kg", "55 kg"],
            ["A-04", "緊急停止回應時間", "<= 0.5 秒", "0.32 秒"],
        ]
        draw_table(p1, 190, rows, [65, 195, 130, 125])

        draw_text(p1, 40, 385, "缺失紀錄與說明：", size=12, bold=True)
        if variant == "left":
            draw_text(p1, 40, 415, "無重大缺失，全部測試項目均符合原定技術規範要求。", size=11)
        else:
            # Large edit on page 1
            draw_text(p1, 40, 415, "發現低光源誤判偏高，已要求廠商更換補光燈並於下週複測。", size=11)

        draw_text(p1, 40, 470, "驗收結論：", size=12, bold=True)
        draw_text(p1, 40, 500, "・硬體外觀與線路配置檢查：合格", size=11)
        draw_text(p1, 40, 526, "・軟體介面與報表匯出測試：合格", size=11)
        if variant == "left":
            draw_text(p1, 40, 552, "・連續 24 小時穩定性燒機：合格", size=11)
        else:
            # Deleted bullet (3rd edit)
            pass

        draw_text(p1, 40, 650, "現場監工簽名：陳志明", size=11)
        draw_text(p1, 320, 650, "廠商代表簽名：林建華", size=11)
        if variant == "right":
            # Added stamp on page 1 (4th edit)
            draw_stamp(p1, 480, 690, "複測通知", "品管專用", color=(0.75, 0.14, 0.14))

        # Page 2
        p2 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p2, "SC-2026-019", 2, 2)
        draw_text(p2, 40, 100, "設備保固與維護切結書", size=15, bold=True)
        draw_text(p2, 40, 138, "一、乙方承諾提供自正式驗收合格日起算二十四個月之免費硬體保固。", size=11)
        draw_text(p2, 40, 166, "二、保固期間內如發生非人為故障，乙方應於四小時內到場檢修。", size=11)
        fee = "三、過保後年度維護費用上限為原採購金額之 8%。" if variant == "left" else "三、過保後年度維護費用上限為原採購金額之 15%。"
        draw_text(p2, 40, 194, fee, size=11)
        draw_text(p2, 40, 250, "備品供應清單：", size=12, bold=True)
        p2_rows = [
            ["零件名稱", "型號", "安全庫存"],
            ["光學感測頭", "OPT-920X", "4 組"],
            ["電源供應模組", "PWR-240W", "2 組"],
            ["控制主機板", "MCU-440B", "1 片"],
        ]
        draw_table(p2, 275, p2_rows, [195, 190, 130])

        return doc

    ld = build_doc("left")
    rd = build_doc("right")

    l_imgs = [
        simulate_scan(rasterize_page(ld, i, 180), angle_deg=0.0, shift_xy=(0, 0), scale=1.0, paper_tint=(252, 251, 248), noise_std=2.0, dust_count=10, jpeg_quality=86, seed=100 + i)
        for i in range(len(ld))
    ]
    r_imgs = [
        simulate_scan(rasterize_page(rd, i, 180), angle_deg=1.8, shift_xy=(18, -12), scale=0.985, paper_tint=(247, 243, 227), noise_std=5.0, dust_count=30, jpeg_quality=78, seed=200 + i)
        for i in range(len(rd))
    ]
    ld.close()
    rd.close()

    images_to_pdf(l_imgs, OUT_DIR / "02_scanned_skew_left.pdf")
    images_to_pdf(r_imgs, OUT_DIR / "02_scanned_skew_right.pdf")

    gt_edits = [
        {"name": "p1_table_a02_result", "pageIndex": 0, "box": norm_box(430, 246, 555, 274), "major": True},
        {"name": "p1_defect_note_line", "pageIndex": 0, "box": norm_box(40, 398, 430, 424), "major": True},
        {"name": "p1_deleted_bullet", "pageIndex": 0, "box": norm_box(40, 536, 260, 560), "major": True},
        {"name": "p1_added_stamp", "pageIndex": 0, "box": norm_box(428, 638, 532, 742), "major": True},
        {"name": "p2_maintenance_fee_pct", "pageIndex": 1, "box": norm_box(270, 178, 330, 204), "major": True},
    ]

    return {
        "name": "02_scanned_skew",
        "left": "02_scanned_skew_left.pdf",
        "right": "02_scanned_skew_right.pdf",
        "edits": gt_edits,
        "expectedAngleDeg": 1.8,
        "maxFalsePositives": 2,
        "expectExactPageCounts": [2, 2],
    }


def generate_suite_03_digital_vs_scanned() -> dict:
    """1-page crisp vector Left vs printed+scanned Right (-1.2 deg rotation, warm tint, noise)."""

    def build_doc(variant: str) -> fitz.Document:
        doc = fitz.open()
        p = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p, "DS-2026-042", 1, 1)
        draw_text(p, 40, 100, "出貨通知單（數位檔 vs 掃描件）", size=15, bold=True)
        draw_text(p, 40, 134, "收貨單位：南科半導體設備廠", size=11)
        qty_text = "總箱數：24 箱（含防震木箱 4 件）" if variant == "left" else "總箱數：36 箱（含防震木箱 6 件）"
        draw_text(p, 40, 162, qty_text, size=11)

        rows = [
            ["料號", "品名", "出貨數量", "儲位"],
            ["M-104", "不鏽鋼真空法蘭", "120 pcs", "W1-A04"],
            ["M-208", "精密伺服滑軌", "48 pcs", "W2-C11"],
            ["M-315", "耐高壓氣動閥", "75 pcs", "W1-D02"],
        ]
        draw_table(p, 195, rows, [80, 215, 110, 110])

        draw_text(p, 40, 380, "運輸注意事項：", size=12, bold=True)
        draw_text(p, 40, 408, "1. 嚴禁重壓與倒置，請保持乾燥通風環境。", size=11)
        draw_text(p, 40, 434, "2. 卸貨時請使用堆高機並確認棧板完整。", size=11)

        p.draw_rect(fitz.Rect(40, 520, 555, 680), color=(0.5, 0.55, 0.6), width=1.0)
        draw_text(p, 55, 548, "收貨簽收區", size=12, bold=True)
        if variant == "right":
            # Added signature & date block on Right
            draw_text(p, 70, 610, "簽收人：張家豪（已清點無誤）", size=13, color=(0.1, 0.2, 0.55), bold=True)
            draw_text(p, 70, 642, "簽收日期：2026/12/23 14:35", size=11, color=(0.1, 0.2, 0.55))
            draw_stamp(p, 470, 600, "收貨確認", "20261223", color=(0.78, 0.14, 0.14))

        return doc

    ld = build_doc("left")
    rd = build_doc("right")
    ld.save(str(OUT_DIR / "03_digital_vs_scanned_left.pdf"), deflate=True)

    r_img = simulate_scan(
        rasterize_page(rd, 0, 180),
        angle_deg=-1.2,
        shift_xy=(-14, 10),
        scale=0.99,
        paper_tint=(246, 241, 224),
        noise_std=4.5,
        dust_count=20,
        jpeg_quality=80,
        seed=303,
    )
    images_to_pdf([r_img], OUT_DIR / "03_digital_vs_scanned_right.pdf")
    ld.close()
    rd.close()

    gt_edits = [
        {"name": "p1_total_boxes", "pageIndex": 0, "box": norm_box(40, 146, 300, 170), "major": True},
        {"name": "p1_signature_text", "pageIndex": 0, "box": norm_box(65, 592, 320, 650), "major": True},
        {"name": "p1_received_stamp", "pageIndex": 0, "box": norm_box(418, 548, 522, 652), "major": True},
    ]

    return {
        "name": "03_digital_vs_scanned",
        "left": "03_digital_vs_scanned_left.pdf",
        "right": "03_digital_vs_scanned_right.pdf",
        "edits": gt_edits,
        "expectedAngleDeg": -1.2,
        "maxFalsePositives": 2,
        "expectExactPageCounts": [1, 1],
    }


def generate_suite_04_color_tint() -> dict:
    """1-page test: matched-luminance blue vs charcoal color tint + warm paper cast + 1 real structural edit."""

    def build_doc(variant: str) -> fitz.Document:
        doc = fitz.open()
        p = doc.new_page(width=A4_W, height=A4_H)
        if variant == "right":
            # Subtle warm paper tint background
            p.draw_rect(fitz.Rect(0, 0, A4_W, A4_H), color=None, fill=(0.975, 0.96, 0.91))
        draw_header_footer(p, "CT-2026-007", 1, 1)

        # Matched-luminance color shift: left charcoal (~0.24 lum), right deep blue (~0.24 lum)
        txt_col = (0.24, 0.24, 0.24) if variant == "left" else (0.14, 0.24, 0.46)
        draw_text(p, 40, 108, "色彩無關性結構比對測試文件", size=15, color=txt_col, bold=True)
        draw_text(p, 40, 146, "本頁左側為深灰黑文字，右側刻意改為相近亮度之深藍色與微黃紙張底色。", size=11, color=txt_col)
        draw_text(p, 40, 174, "在灰階結構比對模式下，上述純色彩變化不應觸發大量誤報。", size=11, color=txt_col)

        rows = [
            ["參數名稱", "設定值", "單位"],
            ["取樣頻率", "1200", "Hz"],
            ["濾波截止", "450", "Hz"],
            ["增益倍數", "4.0" if variant == "left" else "9.5", "x"],
        ]
        draw_table(p, 215, rows, [215, 160, 140], text_color=txt_col)

        draw_text(p, 40, 400, "備註：除表格第三列增益倍數外，其餘所有文字與線條結構均完全一致。", size=11, color=txt_col)
        return doc

    ld = build_doc("left")
    rd = build_doc("right")
    ld.save(str(OUT_DIR / "04_color_tint_left.pdf"), deflate=True)
    rd.save(str(OUT_DIR / "04_color_tint_right.pdf"), deflate=True)
    ld.close()
    rd.close()

    gt_edits = [
        {"name": "p1_gain_value", "pageIndex": 0, "box": norm_box(255, 299, 415, 327), "major": True},
    ]

    return {
        "name": "04_color_tint",
        "left": "04_color_tint_left.pdf",
        "right": "04_color_tint_right.pdf",
        "edits": gt_edits,
        "maxTotalDiffs": 2,
        "expectExactPageCounts": [1, 1],
    }


def generate_suite_05_page_mismatch() -> dict:
    """2 pages Left vs 3 pages Right: p1 has 1 edit, p2 identical, p3 extra on Right."""

    def build_doc(is_right: bool) -> fitz.Document:
        doc = fitz.open()
        # Page 1
        p1 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p1, "PM-2026-011", 1, 3 if is_right else 2)
        draw_text(p1, 40, 110, "多頁數量不一致測試 — 第 1 頁", size=15, bold=True)
        amt = "核定預算：NT$ 1,200,000" if not is_right else "核定預算：NT$ 1,850,000"
        draw_text(p1, 40, 152, amt, size=12)
        draw_text(p1, 40, 190, "本頁僅核定預算數字不同，用於驗證 1 對 1 頁碼比對邏輯。", size=11)

        # Page 2 (identical except total page number in footer -> keep footer identical so p2 has 0 diffs!)
        p2 = doc.new_page(width=A4_W, height=A4_H)
        draw_header_footer(p2, "PM-2026-011", 2, 2)
        draw_text(p2, 40, 110, "多頁數量不一致測試 — 第 2 頁（完全相同）", size=15, bold=True)
        draw_text(p2, 40, 152, "此頁左右兩側內容完全一致，預期差異數量為 0。", size=11)

        if is_right:
            p3 = doc.new_page(width=A4_W, height=A4_H)
            draw_header_footer(p3, "PM-2026-011", 3, 3)
            draw_text(p3, 40, 110, "附加附錄頁 — 僅右側存在", size=16, bold=True, color=(0.75, 0.15, 0.15))
            draw_text(p3, 40, 152, "此頁應被標記為 extra-right 全頁差異並進入 Top 10。", size=12)

        return doc

    ld = build_doc(False)
    rd = build_doc(True)
    ld.save(str(OUT_DIR / "05_page_mismatch_left.pdf"), deflate=True)
    rd.save(str(OUT_DIR / "05_page_mismatch_right.pdf"), deflate=True)
    ld.close()
    rd.close()

    gt_edits = [
        {"name": "p1_budget_amount", "pageIndex": 0, "box": norm_box(40, 134, 290, 160), "major": True},
        {"name": "p3_extra_right_page", "pageIndex": 2, "box": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}, "kind": "extra-right", "major": True},
    ]

    return {
        "name": "05_page_mismatch",
        "left": "05_page_mismatch_left.pdf",
        "right": "05_page_mismatch_right.pdf",
        "edits": gt_edits,
        "expectZeroDiffPages": [1],
        "expectExactPageCounts": [2, 3],
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    suites = [
        generate_suite_01_digital_contract(),
        generate_suite_02_scanned_skew(),
        generate_suite_03_digital_vs_scanned(),
        generate_suite_04_color_tint(),
        generate_suite_05_page_mismatch(),
    ]
    gt_path = OUT_DIR / "ground_truth.json"
    gt_path.write_text(json.dumps({"suites": suites}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Generated {len(suites)} test PDF suites in {OUT_DIR}")
    for s in suites:
        print(f"  - {s['name']}: {len(s['edits'])} ground-truth edits")


if __name__ == "__main__":
    main()
