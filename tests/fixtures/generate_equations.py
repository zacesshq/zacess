"""Rebuild the equation samples from equations.md with pandoc.

Pandoc writes Office maths, OpenDocument formulas and MathML from one LaTeX source, so every file
holds the same equations and none of them was shaped by our own code.
"""

import os
import re
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

root = Path(__file__).parent
source = root / "equations.md"
author = "Isaac Adjei"
# a fixed date keeps the files the same from one run to the next
env = {**os.environ, "SOURCE_DATE_EPOCH": "1797379200"}

subprocess.run(
    ["pandoc", "-s", "--math-method=mathml", source, "-o", root / "clip/equations.html"],
    check=True,
    env=env,
)
for ext in ("docx", "pptx", "odt", "epub"):
    path = root / f"equations.{ext}"
    subprocess.run(["pandoc", source, "-o", path], check=True, env=env)
    with ZipFile(path) as z:
        parts = [(name, z.read(name)) for name in z.namelist()]
    with ZipFile(path, "w") as z:
        for name, content in parts:
            if name == "docProps/core.xml":
                content = re.sub(rb"<cp:lastModifiedBy>.*?</cp:lastModifiedBy>", b"", content)
                content = content.replace(
                    b"</cp:coreProperties>",
                    f"<cp:lastModifiedBy>{author}</cp:lastModifiedBy></cp:coreProperties>".encode(),
                )
            entry = ZipInfo(name)
            entry.compress_type = ZIP_STORED if name == "mimetype" else ZIP_DEFLATED
            z.writestr(entry, content)
