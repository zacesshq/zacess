//! Every limit the package and sheet readers keep, tried with hostile files built in memory.

use crate::{read_package, read_sheet, word_maths, xml};
use std::io::{Cursor, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const MIB: usize = 1024 * 1024;

fn zip(parts: &[(&str, &[u8])], method: CompressionMethod) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(method)
        .large_file(true);
    for (name, bytes) in parts {
        writer.start_file(*name, options).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn error<T>(result: Result<T, String>) -> String {
    match result {
        Ok(_) => panic!("a hostile file was read"),
        Err(e) => e,
    }
}

/// Writes a 32 bit field at `offset` after every record with the given signature.
fn patch(bytes: &mut [u8], signature: [u8; 4], offset: usize, value: u32) -> usize {
    let mut found = 0;
    let mut at = 0;
    while at + offset + 4 <= bytes.len() {
        if bytes[at..at + 4] == signature {
            bytes[at + offset..at + offset + 4].copy_from_slice(&value.to_le_bytes());
            found += 1;
        }
        at += 1;
    }
    found
}

const CENTRAL: [u8; 4] = *b"PK\x01\x02";

fn document(body: &str) -> String {
    format!("<w:document xmlns:w='W'><w:body>{body}</w:body></w:document>")
}

#[test]
fn a_part_over_sixteen_mebibytes_is_refused() {
    let fits = document(&"x".repeat(16 * MIB - document("").len()));
    assert_eq!(fits.len(), 16 * MIB);
    let file = zip(
        &[("word/document.xml", fits.as_bytes())],
        CompressionMethod::Stored,
    );
    read_package(&file, "docx").unwrap();
    let over = document(&"x".repeat(16 * MIB + 1 - document("").len()));
    let file = zip(
        &[("word/document.xml", over.as_bytes())],
        CompressionMethod::Stored,
    );
    assert_eq!(error(read_package(&file, "docx")), "part too large");
}

#[test]
fn the_sizes_an_archive_declares_share_one_budget() {
    let mut file = zip(
        &[("word/document.xml", document("").as_bytes())],
        CompressionMethod::Stored,
    );
    // a declared size alone over the whole budget is refused before anything is inflated
    assert_eq!(patch(&mut file, CENTRAL, 24, 129 * MIB as u32), 1);
    assert_eq!(error(read_package(&file, "docx")), "archive too large");
}

#[test]
fn a_part_read_again_and_again_spends_the_same_budget() {
    const CONTAINER: &[u8] = b"<container><rootfile full-path='book.opf'/></container>";
    // eight readings of a chapter 1 KiB under the part limit leave 8 KiB of the 128 MiB budget
    let chapter = vec![b' '; 16 * MIB - 1024];
    let spine = "<itemref idref='c'/>".repeat(8);
    let opf = |spare: usize| {
        let head = format!(
            "<package><manifest><item id='c' href='c.xhtml'/></manifest><spine>{spine}</spine>"
        );
        let tail = "</package>";
        let pad = spare - CONTAINER.len() - head.len() - tail.len();
        format!("{head}{}{tail}", " ".repeat(pad))
    };
    let book = |opf: String| {
        zip(
            &[
                ("META-INF/container.xml", CONTAINER),
                ("book.opf", opf.as_bytes()),
                ("c.xhtml", &chapter),
            ],
            CompressionMethod::Stored,
        )
    };
    // the container and the book list fill those 8 KiB exactly, so one byte more is refused
    read_package(&book(opf(8 * 1024)), "epub").unwrap();
    assert_eq!(
        error(read_package(&book(opf(8 * 1024 + 1)), "epub")),
        "archive too large"
    );
}

#[test]
fn more_than_ten_thousand_parts_are_refused() {
    let names: Vec<String> = (0..10_001).map(|i| format!("p{i}")).collect();
    let mut parts: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
    assert_eq!(
        error(read_package(
            &zip(&parts, CompressionMethod::Stored),
            "docx"
        )),
        "too many parts"
    );
    parts.pop();
    // ten thousand is allowed, so the file fails only because it has no document
    assert_ne!(
        error(read_package(
            &zip(&parts, CompressionMethod::Stored),
            "docx"
        )),
        "too many parts"
    );
}

#[test]
fn a_part_with_more_than_half_a_million_nodes_is_refused() {
    // the document node and the two wrappers count too
    let file = |count| {
        let xml = document(&"<p/>".repeat(count));
        zip(
            &[("word/document.xml", xml.as_bytes())],
            CompressionMethod::Deflated,
        )
    };
    read_package(&file(499_997), "docx").unwrap();
    assert!(error(read_package(&file(499_998), "docx")).contains("nodes limit"));
}

#[test]
fn external_relationships_are_dropped() {
    let rels = "<Relationships>\
        <Relationship Id='a' Target='slides/slide1.xml'/>\
        <Relationship Id='b' Target='slides/slide2.xml' TargetMode='External'/>\
        <Relationship Id='c' Target='https://example.org/slide.xml'/>\
        <Relationship Id='d' Target='../../../outside.xml'/>\
        </Relationships>";
    let found = xml::relations(rels, "ppt/presentation.xml").unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found["a"], "ppt/slides/slide1.xml");
    // a deck whose only slide lives outside the file has no slide to read
    let deck = zip(
        &[
            (
                "ppt/presentation.xml",
                b"<p:presentation xmlns:p='P' xmlns:r='R'><p:sldIdLst><p:sldId r:id='b'/></p:sldIdLst></p:presentation>",
            ),
            ("ppt/_rels/presentation.xml.rels", rels.as_bytes()),
            ("ppt/slides/slide2.xml", b"<p:sld xmlns:p='P'/>"),
        ],
        CompressionMethod::Deflated,
    );
    assert_eq!(error(read_package(&deck, "pptx")), "missing slide");
}

#[test]
fn an_unknown_package_is_refused() {
    let file = zip(&[("a.xml", b"<a/>")], CompressionMethod::Deflated);
    assert_eq!(error(read_package(&file, "doc")), "unknown package");
}

#[test]
fn truncated_and_foreign_files_are_errors_not_panics() {
    let real = include_bytes!("../../../tests/fixtures/visits.docx");
    read_package(real, "docx").unwrap();
    for cut in [0, 4, 22, real.len() / 2, real.len() - 1] {
        error(read_package(&real[..cut], "docx"));
        error(word_maths(&real[..cut]));
    }
    for foreign in [&b"%PDF-1.7 not a package"[..], b"PK", &[0xff; 64]] {
        error(read_package(foreign, "docx"));
        error(word_maths(foreign));
        error(read_sheet(foreign, "xlsx", "S"));
    }
}

#[test]
fn word_maths_marks_each_equation_and_puts_it_back() {
    let plain = include_bytes!("../../../tests/fixtures/visits.docx");
    assert!(word_maths(plain).unwrap().is_none());
    let maths = word_maths(include_bytes!("../../../tests/fixtures/equations.docx"))
        .unwrap()
        .expect("equations");
    // the marked file is still a Word file and holds one mark for each equation
    let marked = read_package(&maths.docx(), "docx").unwrap().html();
    let marks = marked.matches('\u{f8f0}').count();
    assert!(marks >= 10, "{marks}");
    let placed = maths.place(&marked);
    assert!(!placed.contains('\u{f8f0}'));
    // each mark comes back as its own equation, in the order the original file reads them
    let blocks = |html: &str| {
        html.match_indices("<math")
            .map(|(at, _)| {
                let end = html[at..].find("</math>").unwrap() + "</math>".len();
                html[at..at + end].to_owned()
            })
            .collect::<Vec<_>>()
    };
    let original = read_package(
        include_bytes!("../../../tests/fixtures/equations.docx"),
        "docx",
    )
    .unwrap()
    .html();
    let expected = blocks(&original);
    assert_eq!(expected.len(), marks);
    assert!(expected.windows(2).any(|pair| pair[0] != pair[1]));
    assert_eq!(blocks(&placed), expected);
}

#[test]
fn word_maths_keeps_the_archive_limits() {
    let names: Vec<String> = (0..10_001).map(|i| format!("p{i}")).collect();
    let parts: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
    assert_eq!(
        error(word_maths(&zip(&parts, CompressionMethod::Stored))),
        "too many parts"
    );
}

#[test]
fn every_sheet_format_becomes_a_captioned_table() {
    let csv = read_sheet(b"Module,Credits\nComputing,20", "csv", "M").unwrap();
    let tsv = read_sheet(b"Module\tCredits\nComputing\t20", "tsv", "M").unwrap();
    assert_eq!(csv, tsv);
    assert_eq!(
        csv,
        "<table><caption>M</caption><tr><th>Module</th><th>Credits</th></tr>\
         <tr><td>Computing</td><td>20</td></tr></table>"
    );
    // a blank heading is numbered so every column can be named
    assert!(
        read_sheet(b",B\n1,2", "csv", "M")
            .unwrap()
            .contains("<th>1</th><th>B</th>")
    );
    for ext in ["xlsx", "xls", "ods"] {
        let bytes = std::fs::read(format!(
            "{}/../../tests/fixtures/modules.{ext}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let html = read_sheet(&bytes, ext, "M").unwrap();
        assert!(html.contains("<th>Module</th><th>Credits</th>"), "{ext}");
        assert!(html.contains("<td>Computing</td><td>20</td>"), "{ext}");
    }
}

#[test]
fn a_ragged_text_sheet_is_an_error_not_a_shorter_table() {
    // a row with an extra cell would shift every column, so the reading error reaches the caller
    let csv = error(read_sheet(b"A,B\n1,2,3\n4,5", "csv", "M"));
    assert!(csv.contains("3 fields"), "{csv}");
    let tsv = error(read_sheet(b"A\tB\n1\t2\t3\n4\t5", "tsv", "M"));
    assert!(tsv.contains("3 fields"), "{tsv}");
}

#[test]
fn a_sheet_over_a_quarter_of_a_million_cells_is_refused() {
    let row = vec!["a"; 500].join(",");
    let full = vec![row.as_str(); 500].join("\n");
    read_sheet(full.as_bytes(), "csv", "M").unwrap();
    // a ragged row is a reading error of its own, so the extra cells come as a whole row
    let over = format!("{full}\n{row}");
    assert_eq!(
        error(read_sheet(over.as_bytes(), "csv", "M")),
        "too many cells"
    );
    assert_eq!(
        error(read_sheet(over.replace(',', "\t").as_bytes(), "tsv", "M")),
        "too many cells"
    );
}

#[test]
fn a_diagram_keeps_the_part_and_node_limits() {
    let deck = |data: &[u8]| {
        zip(
            &[
                (
                    "ppt/presentation.xml",
                    b"<p:presentation xmlns:p='P' xmlns:r='R'><p:sldIdLst><p:sldId r:id='s'/></p:sldIdLst></p:presentation>",
                ),
                (
                    "ppt/_rels/presentation.xml.rels",
                    b"<Relationships><Relationship Id='s' Target='slides/slide1.xml'/></Relationships>",
                ),
                (
                    "ppt/slides/slide1.xml",
                    b"<p:sld xmlns:p='P' xmlns:r='R' xmlns:dgm='D'><dgm:relIds r:dm='d'/></p:sld>",
                ),
                (
                    "ppt/slides/_rels/slide1.xml.rels",
                    b"<Relationships><Relationship Id='d' Target='../diagrams/data1.xml'/></Relationships>",
                ),
                ("ppt/diagrams/data1.xml", data),
            ],
            CompressionMethod::Stored,
        )
    };
    let small = "<dataModel><ptLst><pt modelId='0' type='doc'/><pt modelId='1'><t><p><t>A</t></p></t></pt></ptLst>\
        <cxnLst><cxn srcId='0' destId='1'/></cxnLst></dataModel>";
    assert!(
        read_package(&deck(small.as_bytes()), "pptx")
            .unwrap()
            .html()
            .contains("<li>A</li>")
    );
    let crowded = format!("<dataModel>{}</dataModel>", "<pt/>".repeat(500_000));
    assert!(error(read_package(&deck(crowded.as_bytes()), "pptx")).contains("nodes limit"));
    let large = format!("<dataModel>{}</dataModel>", " ".repeat(16 * MIB));
    assert_eq!(
        error(read_package(&deck(large.as_bytes()), "pptx")),
        "part too large"
    );
}
