use lopdf::{Document, Object, Stream, dictionary};
use serde_json::Value;
use std::{
    path::Path,
    process::{Command, Output},
};

fn check(path: &Path, json: bool) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_zacess"));
    cmd.arg("check").arg(path);
    if json {
        cmd.arg("--json");
    }
    cmd.output().unwrap()
}

fn report(path: &Path, code: i32) -> Value {
    let out = check(path, true);
    assert_eq!(
        out.status.code(),
        Some(code),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

fn fixtures() -> &'static Path {
    Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/fixtures"))
}

#[test]
fn author_gets_a_page_and_a_repair() {
    let out = check(&fixtures().join("handout-scan.pdf"), false);
    let text = String::from_utf8(out.stdout).unwrap();
    for word in [
        "Page 1",
        "Text layer",
        "Word",
        "PowerPoint",
        "LaTeX",
        "OCR",
        "Reading order",
    ] {
        assert!(text.contains(word), "{word} missing from {text}");
    }
    assert_eq!(out.status.code(), Some(1));
    assert!(!text.contains('\x1b'));
}

#[test]
fn score_quality_pdfs() {
    let mut count = 0;
    let mut correct = 0;
    let mut pages = 0;
    let samples: Vec<_> = zacess_quality::load_suite(fixtures())
        .unwrap()
        .into_iter()
        .filter(|e| e.file.ends_with(".pdf"))
        // the QR and barcode handouts keep the placeholder title they were made with
        .map(|e| {
            let title = !matches!(e.file.as_str(), "lesson.pdf" | "room.pdf");
            (e.file, e.has_text_layer, e.pages, title)
        })
        .collect();
    for (file, layer, n, title) in samples {
        let value = report(&fixtures().join(&file), 1);
        let rows = value["checks"].as_array().unwrap();
        assert_eq!(rows.len(), 3 + 3 * n as usize);
        for row in rows {
            let expected = match row["rule"].as_str().unwrap() {
                "title" if title => "pass",
                "text-layer" if layer => "pass",
                "tags" | "title" | "language" | "text-layer" | "headings" => "fail",
                "reading-order" => "review",
                name => panic!("{name}"),
            };
            count += 1;
            if row["status"] == expected {
                correct += 1;
            } else {
                eprintln!("{file}: {row}");
            }
        }
        pages += n;
    }
    println!("{correct}/{count} correct across {pages} pages");
    assert_eq!((correct, count, pages), (69, 69, 13));
}

fn tagged(order: [i64; 2], level: &str) -> tempfile::NamedTempFile {
    let mut doc = Document::with_version("1.7");
    let pages = doc.new_object_id();
    let font =
        doc.add_object(dictionary! {"Type"=>"Font","Subtype"=>"Type1","BaseFont"=>"Helvetica"});
    let text = b"/H1 <</MCID 8>> BDC BT /F1 24 Tf 30 700 Td (Introduction) Tj ET EMC\n/H2 <</MCID 2>> BDC BT /F1 16 Tf 30 580 Td (Overview) Tj ET EMC";
    let content = doc.add_object(Stream::new(dictionary! {}, text.to_vec()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages,
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Resources" => dictionary!{"Font" => dictionary!{"F1" => font}},
        "Contents" => content
    });
    doc.objects.insert(
        pages,
        dictionary! {"Type"=>"Pages","Kids"=>vec![page.into()],"Count"=>1}.into(),
    );
    let root = doc.new_object_id();
    let mut kids = Vec::<Object>::new();
    for (role, id) in ["H1", level].into_iter().zip(order) {
        kids.push(
            doc.add_object(
                dictionary! {"Type"=>"StructElem","S"=>role,"Pg"=>page,"P"=>root,"K"=>id},
            )
            .into(),
        );
    }
    doc.objects.insert(
        root,
        dictionary! {"Type"=>"StructTreeRoot","K"=>kids}.into(),
    );
    let catalog=doc.add_object(dictionary!{"Type"=>"Catalog","Pages"=>pages,"Lang"=>Object::string_literal("en-GB"),"MarkInfo"=>dictionary!{"Marked"=>true},"StructTreeRoot"=>root});
    doc.trailer.set("Root", catalog);
    let info = doc.add_object(dictionary! {"Title"=>Object::string_literal("Course notes")});
    doc.trailer.set("Info", info);
    let file = tempfile::Builder::new().suffix(".pdf").tempfile().unwrap();
    doc.save(file.path()).unwrap();
    file
}

#[test]
fn tag_order_is_independent_of_identifier_and_drawing_order() {
    let good = report(tagged([8, 2], "H2").path(), 0);
    assert!(
        good["checks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["status"] == "pass"),
        "{good}"
    );
    for (order, level, rule, status) in [
        ([2, 8], "H2", "reading-order", "fail"),
        ([8, 2], "H3", "headings", "fail"),
        ([8, 7], "H2", "reading-order", "review"),
    ] {
        let value = report(tagged(order, level).path(), 1);
        assert!(
            value["checks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["rule"] == rule && r["page"] == 1 && r["status"] == status),
            "{value}"
        );
    }
}

#[test]
fn bad_input_is_not_a_document_failure() {
    for file in ["missing.pdf", "visits.docx"] {
        let output = check(&fixtures().join(file), true);
        assert_eq!(output.status.code(), Some(2));
        assert!(serde_json::from_slice::<Value>(&output.stdout).unwrap()["error"].is_string());
    }
}

#[test]
fn xmp_title_is_real_but_a_file_name_is_not() {
    let file = tagged([8, 2], "H2");
    let mut pdf = Document::load(file.path()).unwrap();
    pdf.trailer.remove(b"Info");
    pdf.save(file.path()).unwrap();
    let missing = report(file.path(), 1);
    assert!(
        missing["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["rule"] == "title" && r["status"] == "fail")
    );
    let xmp = pdf.add_object(Stream::new(
        dictionary! {"Type"=>"Metadata","Subtype"=>"XML"},
        br#"<dc:title xmlns:dc="http://purl.org/dc/elements/1.1/"><name>Notes</name></dc:title>"#
            .to_vec(),
    ));
    pdf.catalog_mut().unwrap().set("Metadata", xmp);
    pdf.save(file.path()).unwrap();
    report(file.path(), 0);
}

#[test]
fn untagged_pages_compare_drawing_order_without_claiming_a_screen_reader_pass() {
    let file = tagged([8, 2], "H2");
    let mut pdf = Document::load(file.path()).unwrap();
    pdf.catalog_mut().unwrap().remove(b"StructTreeRoot");
    pdf.save(file.path()).unwrap();
    let value = report(file.path(), 1);
    assert!(value["checks"].as_array().unwrap().iter().any(|r| {
        r["rule"] == "reading-order"
            && r["status"] == "review"
            && r["message"]
                .as_str()
                .unwrap()
                .contains("drawing order matches")
    }));
}

#[test]
fn reference_layout_scores_against_the_hand_checked_blocks() {
    use zacess_quality::{flatten, load_suite, score};
    let mut count = 0;
    for sample in load_suite(fixtures())
        .unwrap()
        .into_iter()
        .filter(|s| s.file.ends_with(".pdf") && s.has_text_layer)
        // a handout's QR code or barcode is found by rendering its page, which this import leaves out
        .filter(|s| !matches!(s.file.as_str(), "lesson.pdf" | "room.pdf"))
    {
        let doc = zacess_core::import::pdf::import_pdf(&fixtures().join(&sample.file))
            .unwrap()
            .document;
        let scores = score(&sample, &flatten(&doc));
        assert_eq!(scores.reading_order, Some(1.0), "{}", sample.file);
        assert_eq!(scores.heading_detection, Some(1.0), "{}", sample.file);
        count += 1;
    }
    assert_eq!(count, 7);
}

#[test]
fn narrow_pipes_keep_labels_and_json_is_independent_of_display() {
    let path = fixtures().join("slides-signals.pdf");
    for no_colour in ["", "1"] {
        let mut command = Command::new(env!("CARGO_BIN_EXE_zacess"));
        command
            .arg("check")
            .arg(&path)
            .env("NO_COLOR", no_colour)
            .env("COLUMNS", "32");
        let output = String::from_utf8(command.output().unwrap().stdout).unwrap();
        assert!(output.contains("Place: Document\nCheck: Tags\nResult: fail"));
        assert!(!output.contains('\x1b'));
        assert!(
            output
                .lines()
                .all(|line| line.chars().count() <= 32 || !line.contains(' '))
        );
        assert_eq!(
            command.arg("--json").output().unwrap().stdout,
            check(&path, true).stdout
        );
    }
}

fn zacess(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_zacess"))
        .args(args)
        .output()
        .unwrap()
}

const USAGE: &str = "Use zacess check file.pdf [--json]";

#[test]
fn help_prints_the_usage_and_succeeds() {
    let out = zacess(&["--help"]);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("{USAGE}\n"));
    assert!(out.stderr.is_empty());
}

#[test]
fn a_wrong_command_or_argument_count_shows_the_usage_with_exit_code_2() {
    let pdf = fixtures().join("slides-signals.pdf");
    let pdf = pdf.to_str().unwrap();
    for args in [
        &[][..],
        &["check"],
        &["check", "--json"],
        &["check", pdf, pdf],
        &["check", pdf, "--json", "--json"],
        &["inspect", pdf],
        &["--help", "check"],
    ] {
        let out = zacess(args);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        let json = args.contains(&"--json");
        if json {
            let value: Value = serde_json::from_slice(&out.stdout).unwrap();
            assert_eq!(value, serde_json::json!({ "error": USAGE }), "{args:?}");
        } else {
            assert!(out.stdout.is_empty(), "{args:?}");
            assert_eq!(
                String::from_utf8_lossy(&out.stderr),
                format!("{USAGE}\n"),
                "{args:?}"
            );
        }
    }
}

#[test]
fn a_file_that_is_not_a_pdf_or_is_missing_is_explained_with_exit_code_2() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes.txt");
    std::fs::write(&notes, "plain text").unwrap();
    let fake = dir.path().join("fake.pdf");
    std::fs::write(&fake, "not really a PDF").unwrap();
    for (path, starts) in [
        (notes, "Choose a PDF file."),
        (dir.path().join("missing.pdf"), "Cannot open this file ("),
        (fake, "Cannot check this PDF ("),
    ] {
        let text = check(&path, false);
        assert_eq!(text.status.code(), Some(2), "{path:?}");
        assert!(text.stdout.is_empty());
        let message = String::from_utf8(text.stderr).unwrap();
        assert!(message.starts_with(starts), "{message}");

        let json = check(&path, true);
        assert_eq!(json.status.code(), Some(2));
        assert!(json.stderr.is_empty());
        let value: Value = serde_json::from_slice(&json.stdout).unwrap();
        let fields = value.as_object().unwrap();
        assert_eq!(fields.len(), 1, "{value}");
        assert!(fields["error"].as_str().unwrap().starts_with(starts));
    }
}
