"""Run npm run package to build, test and assemble a Decky ZIP."""
import json
from pathlib import Path
import zipfile

version = json.loads(Path("package.json").read_text())["version"]
output = Path("release") / f"GitDeck-v{version}.zip"
output.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
    for item in ["main.py", "plugin.json", "package.json", "dist/index.js",
                 "notices/template.txt", "notices/decky-api.txt"]:
        archive.write(item, "GitDeck/" + item)
print(output)
