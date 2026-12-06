# usage: python3 _engine/hookstrip.py <reel_dir> [times...]  -> <reel_dir>/build/hook.png (first seconds, side by side)
import sys, os, subprocess
from PIL import Image, ImageDraw
d = os.path.abspath(sys.argv[1]); bd = os.path.join(d, "build")
ts = [float(x) for x in sys.argv[2:]] or [0.0, 0.3, 0.6, 0.9, 1.2, 1.6, 2.0, 2.6]
eng = os.path.join(os.path.dirname(os.path.abspath(__file__)), "render.js")
files = subprocess.run(["node", eng, os.path.join(bd, "reel.html"), os.path.join(bd, "timeline.json"), os.path.join(bd, "hk"),
                        "--stills", ",".join(f"{t:.2f}" for t in ts)], check=True, capture_output=True, text=True).stdout.split()
W, H = 270, 480
sheet = Image.new("RGB", (len(files) * (W + 8), H + 40), "white"); dr = ImageDraw.Draw(sheet)
for i, (f, t) in enumerate(zip(files, ts)):
    sheet.paste(Image.open(f).resize((W, H)), (i * (W + 8), 40)); dr.text((i * (W + 8) + 8, 8), f"{t:.1f}s", fill="black"); os.remove(f)
sheet.save(os.path.join(bd, "hook.png")); print(os.path.join(bd, "hook.png"))
