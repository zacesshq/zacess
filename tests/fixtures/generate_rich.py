"""Rebuild the structured RTF sample with pandoc and LibreOffice.

Pandoc turns the Markdown below into a Word file and LibreOffice saves that as RTF, so the
stylesheet, the heading styles, the list numbering groups and the table are written the way a
word processor writes them and none of it was shaped by our own code. The answer is written
from the same Markdown, so it cannot drift from the file.
"""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).parent
author = "Isaac Adjei"
# a fixed date keeps the files the same from one run to the next
env = {**os.environ, "SOURCE_DATE_EPOCH": "1797379200"}

SOURCE = """# Signals and systems

Week one covers sampling.

## Sampling

Sample at least twice the highest frequency.

- Choose a sample rate
- Filter before sampling
    - Use a low pass filter

1. Record the signal
2. Check for aliasing

| Signal | Rate |
|--------|------|
| Speech | 8 kHz |
| Music | 44.1 kHz |

## Next steps

Read chapter 2 before the lab.
"""


def blocks():
    out = []
    for line in SOURCE.splitlines():
        text = line.strip()
        if not text:
            continue
        if re.fullmatch(r"\|[-|]+\|", text):
            continue
        heading = re.match(r"(#+) (.*)", text)
        item = re.match(r"(?:-|\d+\.) (.*)", text)
        if text.startswith("|"):
            # a table row is read as one line with its cells split by tabs
            cells = [cell.strip() for cell in text.strip("|").split("|")]
            out.append({"page": 1, "type": "paragraph", "text": "\t".join(cells)})
        elif heading:
            out.append({"page": 1, "type": "heading", "level": len(heading[1]), "text": heading[2]})
        elif item:
            out.append({"page": 1, "type": "list_item", "text": item[1]})
        else:
            out.append({"page": 1, "type": "paragraph", "text": text})
    return out


with tempfile.TemporaryDirectory() as work:
    work = Path(work)
    (work / "outline.md").write_text(SOURCE)
    subprocess.run(["pandoc", work / "outline.md", "-o", work / "outline.docx"], check=True, env=env)
    subprocess.run(
        ["soffice", "--headless", "--convert-to", "rtf", "--outdir", work, work / "outline.docx"],
        check=True,
        env=env,
        capture_output=True,
    )
    rtf = (work / "outline.rtf").read_bytes()

# the save time and the program version change on every run, so both are fixed here
rtf = re.sub(rb"\{\\\*\\generator [^}]*\}", b"", rtf)
info = (
    "{\\info{\\author " + author + "}{\\operator " + author + "}"
    "{\\creatim\\yr2026\\mo12\\dy15\\hr0\\min0}{\\revtim\\yr2026\\mo12\\dy15\\hr0\\min0}}"
).encode()
rtf = re.sub(rb"\{\\info(\{[^{}]*\})*\}", lambda _: info, rtf)
(root / "outline.rtf").write_bytes(rtf)
expected = {
    "name": "reader-outline-rtf",
    "category": "documents",
    "file": "outline.rtf",
    "has_text_layer": True,
    "pages": 1,
    "blocks": blocks(),
}
(root / "reader-outline-rtf.expected.json").write_text(json.dumps(expected, indent=2) + "\n")
