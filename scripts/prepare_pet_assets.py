#!/usr/bin/env python3
"""
aboutme-pets 素材预处理
=======================
从 hunmer/aboutme-pets 下载 Claude 动作包的 WebP 精灵图，并裁剪到角色实际
占用的区域（原始每帧 640x360，角色只占中间约 260x285，浪费 60% 画布），
输出紧凑 PNG 到 src/renderer/public/assets/pets/claude/。

产物：
  <id>.png   裁剪后的精灵图（列数不变，帧宽高 = 角色 bbox）
  manifest.json  每个动作的 frameWidth/frameHeight/columns/rows/frameCount/fps/facing

用法：
  python3 scripts/prepare_pet_assets.py            # 处理默认动作列表
  python3 scripts/prepare_pet_assets.py --all      # 处理全部 166 个动作
"""
import argparse
import io
import json
import os
import ssl
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image

# 本机 Python 的证书链缺少 GitHub 的根 CA，用系统钥匙串里的证书
try:
    import subprocess

    _cert = subprocess.run(
        ["security", "find-certificate", "-a", "-p", "/System/Library/Keychains/SystemRootCertificates.keychain"],
        capture_output=True,
        text=True,
    ).stdout
    if _cert:
        ssl.create_default_context(cadata=_cert)
except Exception:
    pass

_SSL_CTX = ssl.create_default_context()
try:
    import subprocess

    _cert = subprocess.run(
        ["security", "find-certificate", "-a", "-p", "/System/Library/Keychains/SystemRootCertificates.keychain"],
        capture_output=True,
        text=True,
    ).stdout
    if _cert:
        _SSL_CTX.load_verify_locations(cadata=_cert)
except Exception:
    pass

BASE = "https://raw.githubusercontent.com/hunmer/aboutme-pets/main/pets/claude"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "src", "renderer", "public", "assets", "pets", "claude")

# 桌宠实际会用到的动作（中文 id -> 输出文件名）
DEFAULT_ACTIONS = {
    "待机呼吸休闲": "idle",
    "螃蟹走路": "walk",
    "被鼠标拖拽悬空反馈": "drag",
    "点击回应-元气挥手": "wave",
    "点击回应-挠痒咯咯笑": "laugh",
    "点击回应-害羞惊讶": "shy",
    "点击回应-傲娇生气": "angry",
    "点击回应-开心跃动": "happy",
    "工作状态-思考冒泡": "think",
    "工作状态-雀跃庆祝": "celebrate",
    "工作状态-垂头叹气冒汗": "concerned",
    "工作状态-忙碌点按": "busy",
    "工作状态-清点归档": "tidy",
    "原地小憩沉眠": "sleep",
    "打瞌睡被惊醒": "wake",
    "哈欠连天": "yawn",
    "原地漂浮踏步": "sit",
    "优雅裙摆舞": "dance",
    "碎碎念-对屏碎碎念": "talk",
    "东张西望": "look",
    "揉眼睛": "rubeyes",
    "淑女屈膝礼": "bow",
    "余额-钱袋满溢": "proud",
    "举手遮阳偷看": "curious",
    "轻快摇摆舞": "sway",
    "原地左转奔跑": "run",
    "被风吹乱发型": "wind",
    "深呼一口长气": "breath",
}


def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "pet-asset-prep"})
    with urllib.request.urlopen(req, timeout=60, context=_SSL_CTX) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "pet-asset-prep"})
    with urllib.request.urlopen(req, timeout=180, context=_SSL_CTX) as r:
        return r.read()


def content_bbox(img: Image.Image):
    """返回 (left, top, right, bottom)，即非透明像素的包围盒"""
    alpha = img.getchannel("A")
    return alpha.getbbox()


def process(action: dict, out_name: str, manifest: dict):
    meta = action["spritesheet"]
    fw, fh = meta["frameWidth"], meta["frameHeight"]
    cols, rows = meta["columns"], meta["rows"]
    count = meta["frameCount"]
    webp_rel = action["sources"]["webp"]
    url = f"{BASE}/{urllib.parse.quote(webp_rel)}"

    raw = fetch_bytes(url)
    sheet = Image.open(io.BytesIO(raw)).convert("RGBA")
    if sheet.size != (cols * fw, rows * fh):
        print(f"  ! 尺寸不符 {sheet.size} != {(cols * fw, rows * fh)}", file=sys.stderr)
        return False

    # 逐帧求 bbox，取所有帧的并集（保证动画中角色位置不跳动）
    union = None
    for i in range(count):
        c, r = i % cols, i // cols
        if r >= rows:
            break
        frame = sheet.crop((c * fw, r * fh, (c + 1) * fw, (r + 1) * fh))
        box = content_bbox(frame)
        if not box:
            continue
        l, t, rr, b = box
        union = (l, t, rr, b) if union is None else (
            min(union[0], l), min(union[1], t), max(union[2], rr), max(union[3], b)
        )

    if union is None:
        print(f"  ! 空动作，跳过 {action['id']}", file=sys.stderr)
        return False

    l, t, rr, b = union
    cw, ch = rr - l, b - t
    # 边距，避免裁掉头发丝/飘动元素
    pad = 4
    l = max(0, l - pad)
    t = max(0, t - pad)
    rr = min(cols * fw, rr + pad)
    b = min(rows * fh, b + pad)
    cw, ch = rr - l, b - t

    # 构造裁剪后的精灵图（分辨率按显示尺寸缩放，避免 15MB 级别的 PNG）
    # 桌宠最大显示 280px，保留原生 320px 高即可（@2x 屏也够清晰）
    target_h = int(os.environ.get("PET_TARGET_H", "320"))
    scale = min(1.0, target_h / ch)
    dw, dh = max(1, round(cw * scale)), max(1, round(ch * scale))

    out = Image.new("RGBA", (cols * dw, rows * dh), (0, 0, 0, 0))
    for i in range(count):
        c, r = i % cols, i // cols
        if r >= rows:
            break
        # 注意：右/下边界是 l+cw / t+ch，不是 (c+1)*fw+l
        frame = sheet.crop((c * fw + l, r * fh + t, c * fw + l + cw, r * fh + t + ch))
        if scale < 1.0:
            frame = frame.resize((dw, dh), Image.LANCZOS)
        out.paste(frame, (c * dw, r * dh))
    cw, ch = dw, dh

    path = os.path.join(OUT_DIR, f"{out_name}.webp")
    quality = int(os.environ.get("PET_QUALITY", "60"))
    out.save(path, format="WEBP", quality=quality, method=6)

    manifest[out_name] = {
        "id": action["id"],
        "name": action.get("name", action["id"]),
        "category": action.get("category", ""),
        "file": f"./assets/pets/claude/{out_name}.webp",
        "frameWidth": cw,
        "frameHeight": ch,
        "columns": cols,
        "rows": rows,
        "frameCount": count,
        "fps": meta.get("fps", 12),
        "facing": action.get("facing", "left"),
        "sourceOffset": {"x": l, "y": t},
    }
    size_kb = os.path.getsize(path) / 1024
    print(f"  ✓ {out_name:10s} {action['id']:16s} frame={cw}x{ch} {size_kb:.0f}KB")
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true", help="处理全部动作")
    ap.add_argument("--out", default=OUT_DIR)
    args = ap.parse_args()

    out_dir = args.out
    os.makedirs(out_dir, exist_ok=True)

    print("拉取 actions.json ...")
    actions = fetch_json(f"{BASE}/actions.json")["animations"]
    by_id = {a["id"]: a for a in actions}

    if args.all:
        # 已有的 28 个动作沿用英文 key，其余用中文 id，避免重复打包
        jobs = [(a, DEFAULT_ACTIONS.get(a["id"], a["id"])) for a in actions]
    else:
        jobs = []
        for zh, name in DEFAULT_ACTIONS.items():
            if zh not in by_id:
                print(f"  ! 找不到动作 {zh}", file=sys.stderr)
                continue
            jobs.append((by_id[zh], name))

    manifest = {}
    manifest_path = os.path.join(out_dir, "manifest.json")
    if os.path.exists(manifest_path):
        try:
            manifest = json.load(open(manifest_path, encoding="utf-8"))
        except Exception:
            manifest = {}

    print(f"处理 {len(jobs)} 个动作 -> {out_dir}")
    ok = 0
    with ThreadPoolExecutor(max_workers=4) as ex:
        futures = [ex.submit(process, a, n, manifest) for a, n in jobs]
        for f in futures:
            try:
                if f.result():
                    ok += 1
            except Exception as e:
                print(f"  ! 失败: {e}", file=sys.stderr)

    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(f"完成 {ok}/{len(jobs)}，manifest: {manifest_path}")

    total = 0
    for f in os.listdir(out_dir):
        total += os.path.getsize(os.path.join(out_dir, f))
    print(f"资源总大小: {total / 1024 / 1024:.1f} MB")


if __name__ == "__main__":
    main()
