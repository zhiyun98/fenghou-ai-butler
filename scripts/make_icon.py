# ============================================================
# 生成风候的应用图标（build/icon.ico + icon.png）
#
# 为什么用脚本生成而不是画一张图：
#   1. 可复现 —— 想调整配色或字号，改参数重跑即可，不必找设计稿
#   2. 无外部依赖 —— 只需要 Pillow，不引入设计工具
#   3. 多尺寸一次产出 —— Windows 需要 16~256 共 7 种尺寸，
#      手工导出容易漏，脚本保证齐全
#
# 设计：与界面左上角的品牌方块一致 —— 蓝紫对角渐变圆角方块 + 白色「风」字
# 用法：python scripts/make_icon.py
# ============================================================

from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'build')
os.makedirs(OUT_DIR, exist_ok=True)

S = 1024                      # 超采样画布，最后再缩到目标尺寸，边缘更干净
C1 = (47, 107, 255)           # #2f6bff —— 与 styles.css 的 --accent 一致
C2 = (107, 77, 255)           # #6b4dff
FONT_PATH = 'C:/Windows/Fonts/msyhbd.ttc'   # 微软雅黑粗体
GLYPH = '风'

# ---------- 1) 对角渐变背景 ----------
# 逐像素循环 100 万次太慢，改为先生成一条宽渐变，再按行偏移贴图。
grad = Image.new('RGB', (2 * S - 1, 1))
gpx = grad.load()
for i in range(2 * S - 1):
    t = i / (2 * S - 2)
    gpx[i, 0] = (
        round(C1[0] + (C2[0] - C1[0]) * t),
        round(C1[1] + (C2[1] - C1[1]) * t),
        round(C1[2] + (C2[2] - C1[2]) * t),
    )

base = Image.new('RGB', (S, S))
for y in range(S):
    base.paste(grad.crop((S - 1 - y, 0, 2 * S - 1 - y, 1)), (0, y))

# ---------- 2) 圆角遮罩 ----------
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle(
    [0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255
)

icon = Image.new('RGBA', (S, S), (0, 0, 0, 0))
icon.paste(base, (0, 0), mask)

# ---------- 3) 居中绘制「风」字 ----------
draw = ImageDraw.Draw(icon)
font = ImageFont.truetype(FONT_PATH, size=int(S * 0.60), index=0)

bbox = draw.textbbox((0, 0), GLYPH, font=font)
w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
# 用实际字形包围盒居中，比用字体行高居中更准（汉字上下留白不对称）
draw.text(
    ((S - w) / 2 - bbox[0], (S - h) / 2 - bbox[1]),
    GLYPH,
    font=font,
    fill=(255, 255, 255, 255),
)

# ---------- 4) 输出 ----------
# Windows 图标在不同位置使用不同尺寸，一次全部内嵌，避免被系统强行缩放
SIZES = [16, 24, 32, 48, 64, 128, 256]
ico_path = os.path.join(OUT_DIR, 'icon.ico')
icon.save(ico_path, format='ICO', sizes=[(s, s) for s in SIZES])
print('[icon] 已生成', ico_path, '尺寸:', SIZES)

# Linux / 文档用的 PNG（256 与 512）
png256 = os.path.join(OUT_DIR, 'icon.png')
icon.resize((256, 256), Image.LANCZOS).save(png256)
print('[icon] 已生成', png256)

# 安装程序侧边栏图（NSIS 需要 164x314 的 bmp）
sidebar = Image.new('RGB', (164, 314), (244, 246, 248))
mark = icon.resize((112, 112), Image.LANCZOS)
sidebar.paste(mark, ((164 - 112) // 2, 96), mark)
sb_path = os.path.join(OUT_DIR, 'installerSidebar.bmp')
sidebar.save(sb_path, format='BMP')
print('[icon] 已生成', sb_path)

# 安装程序头部图（NSIS 需要 150x57 的 bmp）
header = Image.new('RGB', (150, 57), (244, 246, 248))
hmark = icon.resize((44, 44), Image.LANCZOS)
header.paste(hmark, (12, 7), hmark)
hd_path = os.path.join(OUT_DIR, 'installerHeader.bmp')
header.save(hd_path, format='BMP')
print('[icon] 已生成', hd_path)
