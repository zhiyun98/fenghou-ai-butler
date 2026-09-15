"""生成手机端 tabBar 图标（miniapp/images/tab/）。

为什么需要这个脚本：
    小程序原生 tabBar 的图标必须是图片文件，工程里一直没有这套资源，所以底部
    只有文字。图标不能靠手绘保持一致性 —— 三个图标必须等粗、等高、视觉重量
    接近，改一处颜色要改四张图。写成脚本后，形状与配色都由代码定义，重跑一次
    就能整体重生成。

产出（每个图标 4 张，共 12 张）：
    <name>.png          浅色 · 常规
    <name>-on.png       浅色 · 选中
    <name>-dark.png     深色 · 常规
    <name>-dark-on.png  深色 · 选中

设计约定：
    * 先在 4 倍画布上绘制再降采样，靠 LANCZOS 得到平滑边缘（PIL 不做抗锯齿描边）。
    * 每个形状只画一次「蒙版」（白底透明），再由蒙版乘出 N 种颜色 —— 形状与配色
      彻底解耦，加一套主题只是多一行颜色配置。
    * 画完统一裁到实际内容并按固定方框归一化，保证三个图标的视觉大小一致
      （不归一化的话，显示器图会比人像图明显显大）。
    * 选中态一律用「填充」而不是「换个颜色」：底部栏尺寸小，只有实心/线框的差别
      才够醒目，也才能在不依赖颜色的情况下区分当前页（对色觉障碍同样友好）。
"""

from pathlib import Path

from PIL import Image, ImageDraw

# 最终输出边长（px）。48rpx 的显示尺寸在 375pt 屏上约 24px，96 即 4 倍图。
OUT_SIZE = 96
# 绘制画布：4 倍于输出，降采样后得到抗锯齿边缘。
CANVAS = OUT_SIZE * 4
# 归一化方框：图标缩放到这个方形内再居中，四周留出等量留白。
# 0.80 是实机尺寸下的取舍：再大则线框图标贴边显挤，再小则 24px 显示时细节糊掉。
CONTENT_BOX = int(CANVAS * 0.80)
# 线框粗细（画布坐标）。30 / 4 = 7.5px @96，即 24px 显示尺寸下约 1.9px。
STROKE = 30

OUT_DIR = Path(__file__).resolve().parent.parent / "miniapp" / "images" / "tab"

# 与 app.json / app.wxss 里的配色保持一致，避免出现「两种灰」。
COLORS = {
    "": {"normal": "#8a91a3", "on": "#4d5cff"},        # 浅色：常规灰 / 品牌蓝
    "-dark": {"normal": "#9aa2b8", "on": "#7c88ff"},   # 深色：提亮一档，否则发闷
}


def new_mask():
    """新建一张单通道画布：白色是图标本体，黑色是透明的留白。"""
    image = Image.new("L", (CANVAS, CANVAS), 0)
    return image, ImageDraw.Draw(image)


def draw_chat(filled):
    """会话：对话气泡（左下带尾巴）+ 三个点。"""
    image, draw = new_mask()
    bubble = (56, 72, 328, 276)
    tail = [(104, 276), (172, 276), (100, 344)]
    dots = [(132, 174), (192, 174), (252, 174)]
    dot_r = 20

    if filled:
        draw.rounded_rectangle(bubble, radius=64, fill=255)
        draw.polygon(tail, fill=255)
        # 点做成镂空：实心气泡里留三个洞，比再叠一层白点更耐背景色变化。
        for center in dots:
            draw.ellipse(
                (center[0] - dot_r, center[1] - dot_r, center[0] + dot_r, center[1] + dot_r),
                fill=0,
            )
    else:
        draw.rounded_rectangle(bubble, radius=64, outline=255, width=STROKE)
        # 尾巴用两条粗线拼出 V 形，与气泡下边缘相接 —— 比给线框描一个三角形可靠得多。
        draw.line([(112, 272), (102, 342), (170, 272)], fill=255, width=STROKE, joint="curve")
        for center in dots:
            draw.ellipse(
                (center[0] - dot_r, center[1] - dot_r, center[0] + dot_r, center[1] + dot_r),
                fill=255,
            )
    return image


def draw_devices(filled):
    """设备：显示器（屏 + 支架 + 底座）。"""
    image, draw = new_mask()
    screen = (48, 76, 336, 264)
    stand = (192, 264, 192, 312)
    base = (134, 306, 250, 306)

    if filled:
        draw.rounded_rectangle(screen, radius=36, fill=255)
        draw.line(stand, fill=255, width=STROKE)
        draw.line(base, fill=255, width=STROKE)
    else:
        draw.rounded_rectangle(screen, radius=36, outline=255, width=STROKE)
        draw.line(stand, fill=255, width=STROKE)
        draw.line(base, fill=255, width=STROKE)
    return image


def draw_mine(filled):
    """我的：头像（圆）+ 肩部（上半圆拱）。"""
    image, draw = new_mask()
    head = (138, 74, 246, 182)          # 直径 108 的圆
    shoulders = (74, 214, 310, 450)     # 450 会被裁掉，只保留上半拱

    if filled:
        draw.ellipse(head, fill=255)
        # 上半圆：起 180°（九点钟）顺时针到 360°（三点钟），正好是「肩膀」的拱形。
        draw.pieslice(shoulders, start=180, end=360, fill=255)
    else:
        draw.ellipse(head, outline=255, width=STROKE)
        draw.arc(shoulders, start=180, end=360, fill=255, width=STROKE)
    return image


def normalize(mask):
    """裁到实际内容，等比缩放进 CONTENT_BOX，居中放回画布。

    三个图标必须走同一套归一化，否则「显示器」的方形轮廓会显得比「人像」大一圈。
    """
    box = mask.getbbox()
    if box is None:
        raise ValueError("形状为空，检查绘制参数")
    cropped = mask.crop(box)
    scale = CONTENT_BOX / max(cropped.width, cropped.height)
    size = (max(1, round(cropped.width * scale)), max(1, round(cropped.height * scale)))
    scaled = cropped.resize(size, Image.LANCZOS)

    canvas = Image.new("L", (CANVAS, CANVAS), 0)
    canvas.paste(scaled, ((CANVAS - size[0]) // 2, (CANVAS - size[1]) // 2))
    return canvas.resize((OUT_SIZE, OUT_SIZE), Image.LANCZOS)


def tint(mask, color):
    """把单通道蒙版染成指定颜色（保留 alpha）。"""
    hex_color = color.lstrip("#")
    rgb = tuple(int(hex_color[i:i + 2], 16) for i in (0, 2, 4))
    image = Image.new("RGBA", mask.size, rgb + (0,))
    image.putalpha(mask)
    return image


SHAPES = {
    "chat": draw_chat,
    "devices": draw_devices,
    "mine": draw_mine,
}


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    written = []
    for name, shape in SHAPES.items():
        # 每个形状只画两次（线框 / 填充），再染成各主题需要的颜色。
        masks = {"normal": normalize(shape(False)), "on": normalize(shape(True))}
        for suffix, palette in COLORS.items():
            for state, mask in masks.items():
                file_name = f"{name}{suffix}{'-on' if state == 'on' else ''}.png"
                target = OUT_DIR / file_name
                tint(mask, palette[state]).save(target, "PNG", optimize=True)
                written.append(target)

    total = sum(path.stat().st_size for path in written)
    for path in written:
        print(f"  {path.name:<20} {path.stat().st_size:>5} B")
    print(f"共 {len(written)} 个文件，合计 {total} B，输出目录 {OUT_DIR}")


if __name__ == "__main__":
    main()
