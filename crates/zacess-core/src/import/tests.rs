//! End-to-end import tests against the fixtures. The OCR tests run only where Tesseract and
//! pdftoppm are installed. They say so when they are skipped.

use super::ocr::Tesseract;
use super::render::PdfRasteriser;
use super::*;
use crate::confidence::{flags_for, uncertain_runs};
use crate::model::{BlockKind, SourceFormat, Unit};
use std::path::PathBuf;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures")
        .join(name)
}

fn tesseract() -> Option<Tesseract> {
    let found = Tesseract::detect();
    if found.is_none() {
        crate::test_tools::missing("tesseract", "tesseract is not installed");
    }
    found
}

fn headings(doc: &Document) -> Vec<String> {
    doc.blocks
        .iter()
        .filter_map(|b| match &b.kind {
            BlockKind::Heading { .. } => Some(b.text()),
            _ => None,
        })
        .collect()
}

#[test]
fn unknown_formats_and_missing_engines_are_clear_errors() {
    let err = import_file_with(Path::new("notes.xyz"), &Tools::default()).unwrap_err();
    assert!(
        matches!(err, ImportError::Unsupported(ref e) if e == "xyz"),
        "{err}"
    );
    let err = import_file_with(&fixture("handout-scan.png"), &Tools::default()).unwrap_err();
    assert!(matches!(err, ImportError::NoOcrEngine), "{err}");
    assert!(matches!(
        import_file_with(Path::new("README"), &Tools::default()).unwrap_err(),
        ImportError::Unsupported(_)
    ));
}

#[test]
fn a_scanned_handout_image_is_read_with_its_structure() {
    let Some(engine) = tesseract() else { return };
    let imported = image::import_image(&fixture("handout-scan.png"), &engine).unwrap();
    let doc = &imported.document;
    assert_eq!(imported.pages_recognised, [1]);
    assert!(imported.pages_needing_ocr.is_empty());
    assert_eq!(doc.pages[0].unit, Unit::Px);
    assert_eq!(doc.source.format, SourceFormat::Image);

    let found = headings(doc);
    assert_eq!(
        found.first().map(String::as_str),
        Some("Laboratory safety handout"),
        "{found:?}"
    );
    assert!(found.iter().any(|h| h == "Before you start"), "{found:?}");
    let list = doc.blocks.iter().find_map(|b| match &b.kind {
        BlockKind::List { items, .. } => Some(items.len()),
        _ => None,
    });
    assert_eq!(list, Some(3));
    assert!(doc.plain_text().contains("Press the red isolation button"));

    // every run sits inside the image and carries a measured confidence
    for run in doc.runs() {
        let origin = run.origin.unwrap();
        assert_eq!(origin.page, 1);
        assert!(origin.region.x + origin.region.width <= doc.pages[0].width + 1.0);
        assert!(run.confidence.value() <= 1.0);
    }
}

#[test]
fn numbers_in_a_scan_are_flagged_unless_the_engine_is_sure() {
    let Some(engine) = tesseract() else { return };
    let imported = image::import_image(&fixture("notes-numbers-scan.png"), &engine).unwrap();
    let doc = &imported.document;
    assert_eq!(headings(doc), ["Potential divider notes"]);

    let flagged: Vec<&str> = uncertain_runs(doc).map(|(_, r)| r.text.trim()).collect();
    assert!(flagged.len() >= 5, "{flagged:?}");
    // a numeric run below 95% is flagged even though a word at that confidence would not be
    assert!(
        doc.runs()
            .any(|r| r.text.chars().any(|c| c.is_ascii_digit())
                && (0.80..0.95).contains(&r.confidence.value())),
        "the fixture should hold a number between 80% and 95%"
    );
    for block in &doc.blocks {
        let runs = block.runs();
        for (run, flag) in runs.iter().zip(flags_for(&runs)) {
            let numeric = run.text.chars().any(|c| c.is_ascii_digit());
            if numeric && run.confidence.value() < 0.95 {
                assert!(
                    flag,
                    "{} at {:.0}% should be flagged",
                    run.text,
                    run.confidence.value() * 100.0
                );
            }
            if !numeric && run.confidence.value() >= 0.95 {
                assert!(
                    !flag,
                    "{} at {:.0}% should not be flagged",
                    run.text,
                    run.confidence.value() * 100.0
                );
            }
        }
    }
    // the unit after 4.7 is held to the numeric threshold whatever the engine made of it
    let after_4_7 = doc.blocks.iter().find_map(|b| {
        let runs = b.runs();
        let flags = flags_for(&runs);
        runs.iter()
            .zip(flags)
            .skip_while(|(r, _)| r.text.trim() != "4.7")
            .nth(1)
            .map(|(r, f)| (r.text.clone(), f))
    });
    assert!(matches!(after_4_7, Some((_, true))), "{after_4_7:?}");
}

#[test]
fn a_scanned_pdf_is_recognised_when_the_tools_are_installed() {
    let Some(engine) = tesseract() else { return };
    let Some(rasteriser) = PdfRasteriser::detect() else {
        crate::test_tools::missing("pdftoppm", "pdftoppm is not installed");
        return;
    };
    let tools = Tools {
        ocr: Some(&engine),
        rasteriser: Some(&rasteriser),
    };
    let imported = import_file_with(&fixture("handout-scan.pdf"), &tools).unwrap();
    let doc = &imported.document;
    assert_eq!(imported.pages_recognised, [1]);
    assert!(imported.pages_needing_ocr.is_empty());
    assert_eq!(doc.pages[0].unit, Unit::Pt);
    assert_eq!(
        headings(doc).first().map(String::as_str),
        Some("Laboratory safety handout")
    );
    // pixels were scaled back to points, so every region fits the page
    for run in doc.runs() {
        let region = run.origin.unwrap().region;
        assert!(
            region.x + region.width <= doc.pages[0].width + 1.0,
            "{region:?}"
        );
        assert!(
            region.y + region.height <= doc.pages[0].height + 1.0,
            "{region:?}"
        );
    }
    // a page with a text layer is never sent through OCR
    let text_pdf = import_file_with(&fixture("slides-signals.pdf"), &tools).unwrap();
    assert!(text_pdf.pages_recognised.is_empty());
}

#[test]
fn the_qr_pattern_is_not_read_as_words_but_the_caption_survives() {
    struct Reader;
    impl ocr::OcrEngine for Reader {
        fn name(&self) -> String {
            "test".into()
        }
        fn recognise(&self, _: &Path) -> Result<ocr::OcrPage, ImportError> {
            Ok(ocr::OcrPage {
                width: 1000.0,
                height: 1000.0,
                paragraphs: vec![ocr::OcrParagraph {
                    lines: [("Caption", 0.0), ("Noise", 500.0)]
                        .into_iter()
                        .map(|(text, top)| ocr::OcrLine {
                            left: 450.0,
                            top,
                            width: 100.0,
                            height: 16.0,
                            words: vec![ocr::OcrWord::tesseract(
                                text.into(),
                                99.0,
                                [450.0, top, 100.0, 16.0],
                            )],
                        })
                        .collect(),
                }],
            })
        }
    }
    let tools = Tools {
        ocr: Some(&Reader),
        ..Default::default()
    };
    let text = import_file_with(&fixture("lesson.png"), &tools)
        .unwrap()
        .document
        .plain_text();
    assert!(
        text.contains("Caption") && text.contains("https://example.org/lesson"),
        "{text}"
    );
    assert!(!text.contains("Noise"), "{text}");
}

#[test]
fn codes_can_be_read_without_an_ocr_engine() {
    for (file, expected) in [
        ("lesson.png", "https://example.org/lesson"),
        ("room.png", "ROOM42"),
    ] {
        let result = import_file_with(&fixture(file), &Tools::default()).unwrap();
        assert_eq!(result.document.plain_text().trim(), expected);
        let mut result = result;
        result.pages_needing_ocr = vec![1, 2];
        add_codes(&mut result, 1, vec![]);
        assert_eq!(result.pages_needing_ocr, [1, 2]);
        add_codes(&mut result, 1, vec!["Reading".into()]);
        assert_eq!(result.pages_needing_ocr, [2]);
    }
}

#[test]
fn spreadsheet_headers_survive_import() {
    for ext in ["csv", "tsv", "xls", "xlsx", "ods"] {
        let result =
            import_file_with(&fixture(&format!("modules.{ext}")), &Tools::default()).unwrap();
        let crate::model::BlockKind::Table { rows, caption } = &result.document.blocks[0].kind
        else {
            panic!("missing table")
        };
        assert!(!caption.is_empty());
        assert_eq!(rows.len(), 3);
        assert!(rows[0].cells.iter().all(|cell| cell.header));
        assert!(rows[1].cells.iter().all(|cell| !cell.header));
    }
}

#[test]
fn untitled_documents_get_a_navigation_title() {
    for file in [
        "course.rtf",
        "signal.odp",
        "modules.csv",
        "modules.tsv",
        "modules.xls",
        "modules.xlsx",
        "modules.ods",
    ] {
        let imported = import_file_with(&fixture(file), &Tools::default()).unwrap();
        assert_eq!(imported.document.title, file.split('.').next().unwrap());
    }
}

#[test]
fn chart_data_is_a_captioned_table_in_reading_order() {
    for ext in ["pptx", "docx", "xlsx", "odt", "odp", "ods"] {
        let doc = import_file_with(&fixture(&format!("visits.{ext}")), &Tools::default())
            .unwrap()
            .document;
        assert_eq!(
            doc.blocks.len(),
            if matches!(ext, "ods" | "xlsx") { 2 } else { 1 },
            "{ext}"
        );
        let b = doc.blocks.last().expect("chart");
        let BlockKind::Table { rows, caption } = &b.kind else {
            panic!("missing chart {ext}")
        };
        assert!(!caption.is_empty());
        assert_eq!(rows.len(), 3, "{ext}");
        assert!(rows[0].cells.iter().all(|c| c.header));
        assert_eq!(
            b.text(),
            "Weekly visits\nCategory\tVisits\nNorth\t24\nSouth\t37",
            "{ext}"
        );
    }
}
