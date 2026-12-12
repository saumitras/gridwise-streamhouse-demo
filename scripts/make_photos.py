"""Synthetic demo photos (labelled SYNTHETIC in the corner). For the live demo, photograph a real CCS2 connector or a
stand-in and drop JPG/PNG files into assets/photos/; they appear in the dashboard's sample list.

  ccs2_connector_burnt.png     CCS2 connector face, DC+ pin discoloured and plastic melted around it (CHK-01 should fail)
  ccs2_connector_clean.png     the same connector, healthy (CHK-01 should pass)
  error_screen_NMB-HSR-0610.png  display of a charger that lost its backend link, showing insulation fault codes
"""
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = Path(__file__).resolve().parents[1] / "assets" / "photos"
OUT.mkdir(parents=True, exist_ok=True)


def font(size, mono=False):
    for name in (["/System/Library/Fonts/Menlo.ttc", "/System/Library/Fonts/Monaco.ttf"] if mono else
                 ["/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/SFNS.ttf"]):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def label(img):
    d = ImageDraw.Draw(img)
    d.rectangle([12, img.height - 40, 250, img.height - 12], fill=(0, 0, 0))
    d.text((22, img.height - 36), "SYNTHETIC DEMO IMAGE", font=font(18), fill=(255, 220, 0))


def pin(d, cx, cy, r, metal=(196, 160, 92)):
    d.ellipse([cx - r - 6, cy - r - 6, cx + r + 6, cy + r + 6], fill=(18, 18, 20))  # socket hole
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=metal, outline=(110, 85, 40), width=3)
    d.ellipse([cx - r * 0.35, cy - r * 0.35, cx + r * 0.35, cy + r * 0.35], fill=(120, 95, 50))


def connector(burnt: bool, seed=5):
    r = random.Random(seed)
    W, H = 1200, 900
    img = Image.new("RGB", (W, H), (70, 74, 70))
    d = ImageDraw.Draw(img)
    for y in range(H):  # concrete-ish background
        g = int(78 + 18 * math.sin(y / 90) + r.uniform(-6, 6))
        d.line([(0, y), (W, y)], fill=(g, g + 2, g - 2))
    for _ in range(3000):
        x, y = r.randrange(W), r.randrange(H)
        c = r.randrange(50, 120)
        d.point((x, y), fill=(c, c, c))
    img = img.filter(ImageFilter.GaussianBlur(1.0))
    d = ImageDraw.Draw(img)
    cx = 600
    # handle body (dark plastic) with CCS2 outline: round AC part on top, DC part below
    d.rounded_rectangle([330, 110, 870, 820], radius=120, fill=(34, 36, 40), outline=(20, 20, 22), width=8)
    d.ellipse([400, 150, 800, 520], fill=(48, 50, 55), outline=(24, 24, 26), width=6)      # Type 2 face
    d.rounded_rectangle([400, 560, 800, 780], radius=90, fill=(48, 50, 55), outline=(24, 24, 26), width=6)  # DC face
    for (px, py, rr) in [(520, 240, 22), (680, 240, 22), (460, 330, 22), (600, 330, 26), (740, 330, 22), (540, 430, 16), (660, 430, 16)]:
        pin(d, px, py, rr)
    pin(d, 500, 670, 46)   # DC+
    pin(d, 700, 670, 46)   # DC-
    d.text((470, 740), "DC+", font=font(24), fill=(150, 150, 150))
    d.text((672, 740), "DC-", font=font(24), fill=(150, 150, 150))
    d.text((cx - 40, 120), "CCS2", font=font(26), fill=(120, 120, 125))
    if burnt:
        ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        o = ImageDraw.Draw(ov)
        o.ellipse([430, 600, 570, 740], fill=(20, 12, 6, 210))           # scorched ring around DC+
        o.ellipse([455, 625, 545, 715], fill=(70, 40, 18, 230))          # discoloured, oxidised pin
        o.ellipse([480, 650, 520, 690], fill=(35, 22, 12, 255))
        for _ in range(9):                                                # soot streaks outward
            a = r.uniform(-2.6, -0.4)
            L = r.uniform(60, 130)
            o.line([(500, 670), (500 + L * math.cos(a), 670 + L * math.sin(a))], fill=(15, 10, 6, 170), width=r.randint(3, 8))
        o.polygon([(425, 640), (440, 610), (470, 600), (450, 650)], fill=(88, 70, 52, 220))  # melted, bulged plastic lip
        o.ellipse([560, 610, 600, 640], fill=(25, 15, 8, 150))
        img = Image.alpha_composite(img.convert("RGBA"), ov.filter(ImageFilter.GaussianBlur(2.2))).convert("RGB")
    vig = Image.new("L", (W, H), 0)
    ImageDraw.Draw(vig).ellipse([-200, -150, W + 200, H + 150], fill=255)
    img = Image.composite(img, Image.new("RGB", (W, H), (15, 15, 16)), vig.filter(ImageFilter.GaussianBlur(120)))
    label(img)
    return img


def error_screen(unit="NMB-HSR-0610"):
    W, H = 1280, 860
    img = Image.new("RGB", (W, H), (12, 16, 22))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 60], fill=(150, 30, 30))
    d.text((24, 16), f"OUT OF SERVICE      Charger {unit}   Kestrel DC-120   FW 2.7.9", font=font(24), fill=(255, 240, 240))
    d.text((24, 80), "Backend: OFFLINE (no OCPP connection)      Connector 1: Faulted", font=font(20, True), fill=(255, 190, 120))
    rows = [("09:42:18", "E", "IMD_FAULT", "GroundFailure", "Insulation resistance below limit (62 kOhm)"),
            ("09:41:55", "E", "IMD_FAULT", "GroundFailure", "Insulation resistance below limit (75 kOhm)"),
            ("09:38:02", "E", "GROUND_FAULT", "GroundFailure", "Ground fault detected on DC output"),
            ("09:31:40", "E", "IMD_FAULT", "GroundFailure", "Insulation resistance below limit (88 kOhm)"),
            ("09:12:07", "I", "SESSION_END", "NoError", "Session ended")]
    y = 130
    d.text((24, y), "TIME      SEV  CODE           OCPP            MESSAGE", font=font(19, True), fill=(120, 200, 255))
    for t, sev, code, ocpp, msg in rows:
        y += 46
        col = {"E": (255, 95, 85), "W": (255, 200, 80), "I": (170, 180, 190)}[sev]
        d.text((24, y), f"{t}   {sev}   {code:<13}  {ocpp:<14}  {msg}", font=font(19, True), fill=col)
    d.rectangle([24, 520, W - 24, 640], outline=(255, 95, 85), width=3)
    d.text((44, 540), "Charging unavailable: insulation fault. Do not use. Service has been notified.", font=font(21, True), fill=(255, 150, 140))
    d.text((44, 580), "Service menu: hold [i] 5 s      Error log: 4 entries", font=font(19, True), fill=(200, 160, 150))
    for yy in range(0, H, 4):
        d.line([(0, yy), (W, yy)], fill=(0, 0, 0))
    img = img.filter(ImageFilter.GaussianBlur(0.8)).rotate(-3, expand=True, fillcolor=(30, 30, 32))
    glare = Image.new("L", img.size, 0)
    ImageDraw.Draw(glare).ellipse([700, -200, 1500, 400], fill=60)
    img = Image.composite(Image.new("RGB", img.size, (255, 255, 255)), img, glare.filter(ImageFilter.GaussianBlur(90)))
    label(img)
    return img


for old in OUT.glob("*"):
    if old.name.startswith(("hv_connector", "error_screen_CT")):
        old.unlink()
connector(True).save(OUT / "ccs2_connector_burnt.png")
connector(False).save(OUT / "ccs2_connector_clean.png")
error_screen().save(OUT / "error_screen_NMB-HSR-0610.png")
print(sorted(p.name for p in OUT.iterdir()))
