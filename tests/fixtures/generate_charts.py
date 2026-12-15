"""Rebuild the six chart samples with python-pptx, python-docx and openpyxl."""

import json
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from docx import Document
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches

root = Path(__file__).parent
rows = [("Category", "Visits"), ("North", 24), ("South", 37)]
title = "Weekly visits"


def unpack(document):
    stream = BytesIO()
    document.save(stream)
    with ZipFile(stream) as z:
        return {path: z.read(path) for path in z.namelist()}


def save(ext, files):
    with ZipFile(root / f"visits.{ext}", "w") as z:
        for name, content in files.items():
            entry = ZipInfo(name)
            if name != "mimetype":
                entry.compress_type = ZIP_DEFLATED
            if name == "docProps/core.xml":
                import re

                content = re.sub(
                    rb"(<dcterms:(?:created|modified)[^>]*>).*?(</dcterms:(?:created|modified)>)",
                    rb"\g<1>2026-12-15T00:00:00Z\2",
                    content,
                )
            z.writestr(entry, content)


author = "Isaac Adjei"
deck = Presentation()
deck.core_properties.author = author
deck.core_properties.last_modified_by = author
slide = deck.slides.add_slide(deck.slide_layouts[6])
series = CategoryChartData()
series.categories = ["North", "South"]
series.add_series("Visits", (24, 37))
chart = slide.shapes.add_chart(
    XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1), Inches(6), Inches(4), series
).chart
chart.has_title = True
chart.chart_title.text_frame.text = title
ppt = unpack(deck)
save("pptx", ppt)
word = Document()
word.core_properties.author = author
word.core_properties.last_modified_by = author
doc = unpack(word)
base = "http://schemas.openxmlformats.org/"
drawing = base + "drawingml/2006/chart"
doc["word/document.xml"] = doc["word/document.xml"].replace(
    b"<w:body>",
    f'''<w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="5000000" cy="3500000"/><wp:docPr id="1" name="Visits"/><a:graphic xmlns:a="{base}drawingml/2006/main"><a:graphicData uri="{drawing}"><c:chart xmlns:c="{drawing}" r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'''.encode(),
)
doc["word/_rels/document.xml.rels"] = doc["word/_rels/document.xml.rels"].replace(
    b"</Relationships>",
    f'<Relationship Id="rIdChart" Type="{base}officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/></Relationships>'.encode(),
)
doc["word/charts/chart1.xml"] = ppt["ppt/charts/chart1.xml"]
for name, content in ppt.items():
    if name.startswith(("ppt/charts/_rels/", "ppt/embeddings/")):
        doc["word/" + name[4:]] = content
doc["[Content_Types].xml"] = doc["[Content_Types].xml"].replace(
    b"</Types>",
    b'<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/><Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>',
)
save("docx", doc)

book = Workbook()
book.properties.creator = author
book.properties.lastModifiedBy = author
ws = book.active
ws.title = "Data"
for row in rows:
    ws.append(row)
chart = BarChart()
chart.title = title
chart.add_data(Reference(ws, min_col=2, min_row=1, max_row=3), titles_from_data=True)
chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=3))
ws.add_chart(chart, "D2")
save("xlsx", unpack(book))

ns = " ".join(
    f'xmlns:{key}="urn:oasis:names:tc:opendocument:xmlns:{key}:1.0"'
    for key in ["office", "table", "text", "chart", "draw", "manifest"]
)
ns += ' xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"'


def content(tag, body):
    return f'<office:document-content {ns} office:version="1.3"><office:body><office:{tag}>{body}</office:{tag}></office:body></office:document-content>'


def table(label):
    parts = [
        f'<table:table table:name="{label}"><table:table-column table:number-columns-repeated="2"/>'
    ]
    for row in rows:
        parts.append("<table:table-row>")
        for val in row:
            attrs = (
                f'office:value-type="float" office:value="{val}"'
                if isinstance(val, int)
                else 'office:value-type="string"'
            )
            parts.append(
                f"<table:table-cell {attrs}><text:p>{val}</text:p></table:table-cell>"
            )
        parts.append("</table:table-row>")
    return "".join(parts) + "</table:table>"


frame = '<draw:frame svg:width="10cm" svg:height="6cm"><draw:object xlink:href="./Object%201" xlink:type="simple"/></draw:frame>'
for ext, kind, body in [
    ("odt", "text", "<text:p>" + frame + "</text:p>"),
    ("odp", "presentation", '<draw:page draw:name="Page">' + frame + "</draw:page>"),
    (
        "ods",
        "spreadsheet",
        table("Data").replace(
            "<table:table-column ",
            f"<table:shapes>{frame}</table:shapes><table:table-column ",
        ),
    ),
]:
    mime = "application/vnd.oasis.opendocument." + kind
    local = ext != "ods"
    label = "local-table" if local else "Data"
    element = f'<chart:chart chart:class="chart:bar"><chart:title><text:p>{title}</text:p></chart:title><chart:plot-area><chart:axis chart:dimension="x"><chart:categories table:cell-range-address="{label}.A2:.A3"/></chart:axis><chart:series chart:values-cell-range-address="{label}.B2:.B3" chart:label-cell-address="{label}.B1"/></chart:plot-area>'
    element += (table(label) if local else "") + "</chart:chart>"
    manifest = f'<manifest:manifest {ns} manifest:version="1.3">'
    for path, typ in [
        ("/", mime),
        ("content.xml", "text/xml"),
        ("meta.xml", "text/xml"),
        ("Object 1/", "application/vnd.oasis.opendocument.chart"),
        ("Object 1/content.xml", "text/xml"),
    ]:
        manifest += f'<manifest:file-entry manifest:full-path="{path}" manifest:media-type="{typ}"/>'
    save(
        ext,
        {
            "mimetype": mime,
            "meta.xml": f'<office:document-meta {ns} xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><meta:initial-creator>{author}</meta:initial-creator><dc:creator>{author}</dc:creator></office:meta></office:document-meta>',
            "content.xml": content(kind, body),
            "Object 1/content.xml": content("chart", element),
            "META-INF/manifest.xml": manifest + "</manifest:manifest>",
        },
    )

path = root / "manifest.json"
manifest = json.loads(path.read_text())
for ext in ("pptx", "docx", "xlsx", "odt", "odp", "ods"):
    name = "visits-" + ext
    entry = {"name": name, "category": "charts", "file": "visits." + ext}
    data = "Category\tVisits\nNorth\t24\nSouth\t37"
    blocks = ["Data\n" + data] if ext in ("xlsx", "ods") else []
    blocks.append(title + "\n" + data)
    expected = {
        **entry,
        "has_text_layer": True,
        "pages": 1,
        "blocks": [{"page": 1, "type": "paragraph", "text": text} for text in blocks],
    }
    (root / (name + ".expected.json")).write_text(json.dumps(expected, indent=2) + "\n")
    if entry not in manifest:
        manifest.append(entry)
path.write_text(json.dumps(manifest, indent=2) + "\n")
