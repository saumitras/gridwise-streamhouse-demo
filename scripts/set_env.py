"""Set KEY=VALUE pairs in .env (replace or append), reading JSON from stdin. Prints only the key names."""
import json, sys
from pathlib import Path
p = Path(__file__).resolve().parents[1] / ".env"
new = json.load(sys.stdin)
lines = p.read_text().splitlines() if p.exists() else []
seen = set()
for i, l in enumerate(lines):
    k = l.split("=", 1)[0].strip()
    if k in new:
        lines[i] = f"{k}={new[k]}"; seen.add(k)
lines += [f"{k}={v}" for k, v in new.items() if k not in seen]
p.write_text("\n".join(lines) + "\n"); p.chmod(0o600)
print("set:", ", ".join(new))
