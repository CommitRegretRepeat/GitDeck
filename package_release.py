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
        entry = zipfile.ZipInfo("GitDeck/" + item)
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, Path(item).read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
print(output)

# Validate the exact archive that Decky will consume, including release metadata.
with zipfile.ZipFile(output) as archive:
    if archive.testzip() is not None:
        raise ValueError("ZIP integrity check failed")
    manifest = json.loads(archive.read("GitDeck/plugin.json"))
    package = json.loads(archive.read("GitDeck/package.json"))
    if (manifest["name"] != "GitDeck" or manifest["flags"] != []
            or package["version"] != version or package["type"] != "module"
            or not archive.read("GitDeck/dist/index.js").strip()
            or not archive.read("GitDeck/main.py").strip()):
        raise ValueError("Invalid GitDeck release package")
