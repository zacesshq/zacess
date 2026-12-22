"""Rebuild the SmartArt samples: a PowerPoint deck and a Word file that each hold one diagram.

Pandoc writes the slide and the page, then a two level diagram is added beside the text the way
PowerPoint and Word store one: a data model of points and connections in its own part, reached
through the relationships of the slide or the document, with the layout, style and colour parts it
names. Only the data model holds the text, so only it is filled in. The answers are written from
the same outline, so they cannot drift from the files.
"""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

root = Path(__file__).parent
author = "Isaac Adjei"
# a fixed date keeps the files the same from one run to the next
env = {**os.environ, "SOURCE_DATE_EPOCH": "1797379200"}

TITLE = "Course plan"
BODY = "The year has two terms."
CAPTION = "Course structure"
OUTLINE = [
    ("Term one", ["Circuits", "Signals"]),
    ("Term two", ["Control", "Project"]),
]

DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main"
RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
LAYOUT_ID = "urn:microsoft.com/office/officeart/2005/8/layout/hierarchy2"


def uid(n):
    return "{%08X-0000-4000-8000-000000000000}" % n


def point(n, text, kind=None, link=None):
    attributes = f' type="{kind}"' if kind else ""
    if link is not None:
        attributes += f' cxnId="{uid(link)}"'
    run = f'<a:r><a:rPr lang="en-GB"/><a:t>{text}</a:t></a:r>' if text else '<a:endParaRPr lang="en-GB"/>'
    settings = f'<dgm:prSet loTypeId="{LAYOUT_ID}"/>' if kind == "doc" else "<dgm:prSet/>"
    return (
        f'<dgm:pt modelId="{uid(n)}"{attributes}>{settings}<dgm:spPr/>'
        f"<dgm:t><a:bodyPr/><a:lstStyle/><a:p>{run}</a:p></dgm:t></dgm:pt>"
    )


def data_model():
    points = [point(0, "", "doc")]
    links = []
    counter = iter(range(1, 1000))

    def add(parent, text, order):
        node, link, par, sib = (next(counter) for _ in range(4))
        points.append(point(node, text))
        points.append(point(par, "", "parTrans", link))
        points.append(point(sib, "", "sibTrans", link))
        links.append(
            f'<dgm:cxn modelId="{uid(link)}" srcId="{uid(parent)}" destId="{uid(node)}" '
            f'srcOrd="{order}" destOrd="0" parTransId="{uid(par)}" sibTransId="{uid(sib)}"/>'
        )
        return node

    for i, (term, modules) in enumerate(OUTLINE):
        node = add(0, term, i)
        for j, module in enumerate(modules):
            add(node, module, j)
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        f'<dgm:dataModel xmlns:dgm="{DGM}" xmlns:a="{DRAWING}"><dgm:ptLst>{"".join(points)}</dgm:ptLst>'
        f'<dgm:cxnLst>{"".join(links)}</dgm:cxnLst><dgm:bg/><dgm:whole/></dgm:dataModel>'
    )


def definition(tag, unique, category, priority):
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        f'<dgm:{tag} xmlns:dgm="{DGM}" xmlns:a="{DRAWING}" uniqueId="{unique}"><dgm:title val=""/>'
        f'<dgm:desc val=""/><dgm:catLst><dgm:cat type="{category}" pri="{priority}"/></dgm:catLst></dgm:{tag}>'
    )


PARTS = {
    "data1.xml": ("diagramData", "diagramData", data_model),
    "layout1.xml": ("diagramLayout", "diagramLayout", lambda: definition("layoutDef", LAYOUT_ID, "hierarchy", 2000)),
    "quickStyle1.xml": (
        "diagramQuickStyle",
        "diagramStyle",
        lambda: definition("styleDef", "urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1", "simple", 10100),
    ),
    "colors1.xml": (
        "diagramColors",
        "diagramColors",
        lambda: definition("colorsDef", "urn:microsoft.com/office/officeart/2005/8/colors/accent1_2", "accent1", 11200),
    ),
}
IDS = {"data1.xml": "rIdD1", "layout1.xml": "rIdD2", "quickStyle1.xml": "rIdD3", "colors1.xml": "rIdD4"}


def relation_ids():
    return (
        f'<dgm:relIds xmlns:dgm="{DGM}" xmlns:r="{RELS}" r:dm="{IDS["data1.xml"]}" '
        f'r:lo="{IDS["layout1.xml"]}" r:qs="{IDS["quickStyle1.xml"]}" r:cs="{IDS["colors1.xml"]}"/>'
    )


def graphic():
    return f'<a:graphic xmlns:a="{DRAWING}"><a:graphicData uri="{DGM}">{relation_ids()}</a:graphicData></a:graphic>'


def slide_frame():
    return (
        '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Diagram 3" '
        f'descr="{CAPTION}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
        '<p:xfrm><a:off x="914400" y="2743200"/><a:ext cx="7315200" cy="3200400"/></p:xfrm>'
        f"{graphic()}</p:graphicFrame>"
    )


def page_drawing():
    wp = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    return (
        f'<w:p><w:r><w:drawing><wp:inline xmlns:wp="{wp}" distT="0" distB="0" distL="0" distR="0">'
        '<wp:extent cx="5486400" cy="3200400"/>'
        f'<wp:docPr id="100" name="Diagram 1" descr="{CAPTION}"/>{graphic()}</wp:inline></w:drawing></w:r></w:p>'
    )


def relations(xml, folder):
    added = "".join(
        f'<Relationship Id="{IDS[name]}" Type="{RELS}/{kind}" Target="{folder}{name}"/>'
        for name, (kind, _, _) in PARTS.items()
    )
    return xml.replace(b"</Relationships>", added.encode() + b"</Relationships>")


def content_types(xml, folder):
    added = "".join(
        f'<Override PartName="/{folder}{name}" '
        f'ContentType="application/vnd.openxmlformats-officedocument.drawingml.{mime}+xml"/>'
        for name, (_, mime, _) in PARTS.items()
    )
    return xml.replace(b"</Types>", added.encode() + b"</Types>")


def build(ext, part, rels, folder, insert):
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "plan.md"
        source.write_text(f"# {TITLE}\n\n{BODY}\n")
        target = Path(work) / f"plan.{ext}"
        subprocess.run(["pandoc", source, "-o", target], check=True, env=env)
        with ZipFile(target) as z:
            files = {name: z.read(name) for name in z.namelist()}
    files[part] = insert(files[part])
    files[rels] = relations(files[rels], "../diagrams/" if ext == "pptx" else "diagrams/")
    files["[Content_Types].xml"] = content_types(files["[Content_Types].xml"], folder)
    for name, (_, _, make) in PARTS.items():
        files[folder + name] = make().encode()
    core = files["docProps/core.xml"]
    core = re.sub(rb"<cp:lastModifiedBy>.*?</cp:lastModifiedBy>", b"", core)
    core = re.sub(rb"<dc:creator>.*?</dc:creator>", b"", core)
    files["docProps/core.xml"] = core.replace(
        b"</cp:coreProperties>",
        f"<dc:creator>{author}</dc:creator><cp:lastModifiedBy>{author}</cp:lastModifiedBy></cp:coreProperties>".encode(),
    )
    with ZipFile(root / f"diagram.{ext}", "w") as z:
        for name, content in files.items():
            entry = ZipInfo(name, date_time=(2026, 12, 15, 0, 0, 0))
            entry.compress_type = ZIP_STORED if name == "mimetype" else ZIP_DEFLATED
            z.writestr(entry, content)


build(
    "pptx",
    "ppt/slides/slide1.xml",
    "ppt/slides/_rels/slide1.xml.rels",
    "ppt/diagrams/",
    lambda xml: xml.replace(b"</p:spTree>", slide_frame().encode() + b"</p:spTree>"),
)
build(
    "docx",
    "word/document.xml",
    "word/_rels/document.xml.rels",
    "word/diagrams/",
    lambda xml: re.sub(rb"(<w:sectPr)", lambda m: page_drawing().encode() + m[1], xml, count=1),
)

blocks = [
    {"page": 1, "type": "heading", "level": 1, "text": TITLE},
    {"page": 1, "type": "paragraph", "text": BODY},
    {"page": 1, "type": "paragraph", "text": CAPTION},
]
for term, modules in OUTLINE:
    blocks.append({"page": 1, "type": "list_item", "text": term})
    blocks.extend({"page": 1, "type": "list_item", "text": module} for module in modules)
for ext in ("pptx", "docx"):
    expected = {
        "name": f"diagram-{ext}",
        "category": "diagrams",
        "file": f"diagram.{ext}",
        "has_text_layer": True,
        "pages": 1,
        "blocks": blocks,
    }
    (root / f"diagram-{ext}.expected.json").write_text(json.dumps(expected, indent=2) + "\n")
