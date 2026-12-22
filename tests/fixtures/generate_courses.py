"""Rebuild the two course export samples: a Moodle backup and an IMS Common Cartridge.

Both follow the layout their platforms write. The backup is `moodle_backup.xml` with its sections,
activities, `inforef.xml` and `files.xml` packed as a gzipped tar. The cartridge is an
`imsmanifest.xml` whose organisation points at resources in a zip. The course is made up for this
repository. The answers are written from the same outline, so they cannot drift from the files.
"""

import gzip
import hashlib
import io
import json
import tarfile
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).parent
DATE = (2026, 12, 15, 0, 0, 0)
MTIME = 1797292800

MOODLE_TITLE = "Signals and Systems"
SLIDES = b"%PDF-1.4\n% sample slides, never read\n"
# sections in course order: id, number, own name, summary, activities as (module id, kind, name, body)
SECTIONS = [
    (1, 0, "$@NULL@$", "", [(10, "label", "Welcome", "<p>Welcome to the module.</p>")]),
    (
        2,
        1,
        "Week 1: Sampling",
        "<p>Sampling and aliasing.</p>",
        [
            (12, "resource", "Lecture slides", ""),
            (11, "page", "Sampling notes", "<p>Sample at twice the highest frequency.</p>"),
        ],
    ),
    (
        3,
        2,
        "$@NULL@$",
        "",
        [
            (13, "page", "Filters", "<p>A low pass filter removes high frequencies.</p>"),
            (14, "url", "Further reading", "https://www.example.org/sampling"),
        ],
    ),
]


def xml(text):
    return ('<?xml version="1.0" encoding="UTF-8"?>\n' + text).encode()


def moodle_files():
    files = {}
    activities = []
    sections = []
    # the backup lists activities by module id, while each section keeps the order students see
    for section_id, number, name, summary, items in SECTIONS:
        sections.append(
            f"<section><sectionid>{section_id}</sectionid><title>{number}</title>"
            f"<directory>sections/section_{section_id}</directory></section>"
        )
        sequence = ",".join(str(item[0]) for item in items)
        files[f"sections/section_{section_id}/section.xml"] = xml(
            f'<section id="{section_id}"><number>{number}</number><name>{escape(name)}</name>'
            f"<summary>{escape(summary)}</summary><sequence>{sequence}</sequence></section>"
        )
        for module, kind, title, body in items:
            activities.append((module, section_id, kind, title))
            directory = f"activities/{kind}_{module}"
            fields = f"<name>{escape(title)}</name>"
            if kind == "label":
                fields += f"<intro>{escape(body)}</intro>"
            elif kind == "page":
                fields += f"<intro></intro><content>{escape(body)}</content>"
            elif kind == "url":
                fields += f"<intro></intro><externalurl>{escape(body)}</externalurl>"
            else:
                fields += "<intro></intro>"
            files[f"{directory}/{kind}.xml"] = xml(
                f'<activity id="{module}" moduleid="{module}" modulename="{kind}">'
                f'<{kind} id="{module}">{fields}</{kind}></activity>'
            )
            reference = "<file><id>7</id></file>" if kind == "resource" else ""
            files[f"{directory}/inforef.xml"] = xml(f"<inforef><fileref>{reference}</fileref></inforef>")
    activities.sort()
    listed = "".join(
        f"<activity><moduleid>{m}</moduleid><sectionid>{s}</sectionid><modulename>{k}</modulename>"
        f"<title>{escape(t)}</title><directory>activities/{k}_{m}</directory></activity>"
        for m, s, k, t in activities
    )
    files["moodle_backup.xml"] = xml(
        "<moodle_backup><information><name>backup.mbz</name>"
        f"<original_course_fullname>{MOODLE_TITLE}</original_course_fullname>"
        f"<contents><activities>{listed}</activities><sections>{''.join(sections)}</sections>"
        "<course><courseid>2</courseid><directory>course</directory></course></contents>"
        "</information></moodle_backup>"
    )
    files["course/course.xml"] = xml(
        f'<course id="2"><fullname>{MOODLE_TITLE}</fullname><summary></summary></course>'
    )
    digest = hashlib.sha1(SLIDES).hexdigest()
    files["files.xml"] = xml(
        f'<files><file id="7"><contenthash>{digest}</contenthash><component>mod_resource</component>'
        "<filearea>content</filearea><filepath>/</filepath><filename>week1-slides.pdf</filename>"
        '<mimetype>application/pdf</mimetype></file><file id="8"><filearea>content</filearea>'
        "<filename>.</filename></file></files>"
    )
    files[f"files/{digest[:2]}/{digest}"] = SLIDES
    return files


def write_moodle():
    packed = io.BytesIO()
    with tarfile.open(fileobj=packed, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for name, content in moodle_files().items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.mtime = MTIME
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(content))
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0) as z:
        z.write(packed.getvalue())
    (root / "moodle.mbz").write_bytes(out.getvalue())


CARTRIDGE_TITLE = "Control Engineering"


def write_cartridge():
    intro = (
        "<html><head><title>Not the course title</title></head><body>"
        "<p>Control systems hold an output at a set point.</p></body></html>"
    )
    topic = (
        '<topic xmlns="http://www.imsglobal.org/xsd/imsccv1p1/imsdt_v1p1"><title>Stability</title>'
        '<text texttype="text/html">&lt;p&gt;Post one example of an unstable system.&lt;/p&gt;</text></topic>'
    )
    link = (
        '<webLink xmlns="http://www.imsglobal.org/xsd/imsccv1p1/imswl_v1p1"><title>Reference site</title>'
        '<url href="https://www.example.org/control"/></webLink>'
    )
    manifest = f"""<manifest identifier="m1" xmlns="http://www.imsglobal.org/xsd/imsccv1p1/imscp_v1p1"
 xmlns:lomimscc="http://ltsc.ieee.org/xsd/imsccv1p1/LOM/manifest">
<metadata><schema>IMS Common Cartridge</schema><schemaversion>1.1.0</schemaversion>
<lomimscc:lom><lomimscc:general><lomimscc:title><lomimscc:string>{CARTRIDGE_TITLE}</lomimscc:string>
</lomimscc:title></lomimscc:general></lomimscc:lom></metadata>
<organizations><organization identifier="o1" structure="rooted-hierarchy"><item identifier="root">
<item identifier="w1"><title>Week 1</title>
<item identifier="i1" identifierref="r1"><title>Introduction</title></item>
<item identifier="i2" identifierref="r2"><title>Worksheet</title></item></item>
<item identifier="w2"><title>Week 2</title>
<item identifier="i3" identifierref="r3"><title>Discussion: stability</title></item>
<item identifier="i4" identifierref="r4"><title>Reference site</title></item></item>
</item></organization></organizations>
<resources>
<resource identifier="r1" type="webcontent" href="pages/intro.html"><file href="pages/intro.html"/></resource>
<resource identifier="r2" type="webcontent" href="files/worksheet.pdf"><file href="files/worksheet.pdf"/></resource>
<resource identifier="r3" type="imsdt_xmlv1p1"><file href="r3/topic.xml"/></resource>
<resource identifier="r4" type="imswl_xmlv1p1"><file href="r4/link.xml"/></resource>
</resources></manifest>
"""
    files = {
        "imsmanifest.xml": manifest.encode(),
        "pages/intro.html": intro.encode(),
        "files/worksheet.pdf": b"%PDF-1.4\n% sample worksheet, never read\n",
        "r3/topic.xml": xml(topic),
        "r4/link.xml": xml(link),
    }
    with ZipFile(root / "cartridge.imscc", "w") as z:
        for name, content in files.items():
            entry = ZipInfo(name, date_time=DATE)
            entry.compress_type = ZIP_DEFLATED
            z.writestr(entry, content)


def heading(level, text):
    return {"page": 1, "type": "heading", "level": level, "text": text}


def para(text):
    return {"page": 1, "type": "paragraph", "text": text}


def item(text):
    return {"page": 1, "type": "list_item", "text": text}


def answer(name, file, blocks):
    expected = {
        "name": name,
        "category": "courses",
        "file": file,
        "has_text_layer": True,
        "pages": 1,
        "blocks": blocks,
    }
    (root / f"{name}.expected.json").write_text(json.dumps(expected, indent=2) + "\n")


write_moodle()
write_cartridge()
answer(
    "course-mbz",
    "moodle.mbz",
    [
        heading(1, MOODLE_TITLE),
        heading(2, "General"),
        para("Welcome to the module."),
        heading(2, "Week 1: Sampling"),
        para("Sampling and aliasing."),
        heading(3, "Lecture slides"),
        item("week1-slides.pdf (PDF)"),
        heading(3, "Sampling notes"),
        para("Sample at twice the highest frequency."),
        heading(2, "Section 2"),
        heading(3, "Filters"),
        para("A low pass filter removes high frequencies."),
        heading(3, "Further reading"),
        item("https://www.example.org/sampling (link)"),
    ],
)
answer(
    "course-imscc",
    "cartridge.imscc",
    [
        heading(1, CARTRIDGE_TITLE),
        heading(2, "Week 1"),
        heading(3, "Introduction"),
        para("Control systems hold an output at a set point."),
        heading(3, "Worksheet"),
        item("worksheet.pdf (PDF)"),
        heading(2, "Week 2"),
        heading(3, "Discussion: stability"),
        para("Post one example of an unstable system."),
        heading(3, "Reference site"),
        item("https://www.example.org/control (link)"),
    ],
)
