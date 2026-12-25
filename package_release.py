"""Run npm run package to build, test and assemble a Decky ZIP."""
import hashlib
import json
from pathlib import Path
import zipfile

version = json.loads(Path("package.json").read_text())["version"]
output = Path("release") / f"GitDeck-v{version}.zip"
output.parent.mkdir(exist_ok=True)
library = Path("node_modules/@decky/api")
if (library / "LICENSE").read_bytes() != Path("notices/decky-api.txt").read_bytes():
    raise ValueError("Review the current Decky API licence before packaging")
with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
    for item in ["main.py", "plugin.json", "package.json", "dist/index.js",
                 "DISCLAIMER.md", "LICENSE", "SECURITY.md", "notices/template.txt", "notices/decky-api.txt",
                 "notices/decky-api/src/index.ts", "notices/decky-api/src/types.ts",
                 "notices/decky-api/src/types.d.ts"]:
        entry = zipfile.ZipInfo("GitDeck/" + item)
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        source = library / item.removeprefix("notices/decky-api/") if item.startswith("notices/decky-api/") else Path(item)
        archive.writestr(entry, source.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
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

    digest = hashlib.sha256(archive.read("GitDeck/DISCLAIMER.md") + b"\0" +
                            archive.read("GitDeck/LICENSE")).hexdigest()
    if digest.encode() not in archive.read("GitDeck/dist/index.js"):
        raise ValueError("Rebuild the panel to match the packaged terms")
