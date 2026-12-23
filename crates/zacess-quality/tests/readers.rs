use std::path::Path;

use zacess_core::{
    export::{ExportOptions, to_html},
    import::import_file,
};

// text scores alone cannot tell whether a reader can navigate a list or table
fn read(file: &str) -> String {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures");
    let suite = zacess_quality::load_suite(&dir).unwrap();
    assert!(suite.iter().any(|case| case.file == file), "{file}");
    let imported = import_file(&dir.join(file)).unwrap();
    to_html(&imported.document, &ExportOptions::default())
}

#[test]
fn rich_text_keeps_the_outline_and_nested_steps() {
    let html = read("outline.rtf");
    assert!(html.contains("Signals and systems</h1>"));
    assert!(html.contains("Sampling</h2>"));
    assert!(html.contains("Filter before sampling\n<ul>"));
    assert!(html.contains("<li>Use a low pass filter</li>"));
    assert!(html.contains("<ol "));
}

#[test]
fn epub_uses_the_spine_instead_of_archive_order() {
    let html = read("chapter.epub");
    let plan = html.find(">Plan</h1>").unwrap();
    let review = html.find(">Review</h1>").unwrap();
    assert!(plan < review);
    assert_eq!(html.matches("</h1>").count(), 2);
}

#[test]
fn spreadsheets_keep_column_headers_and_row_order() {
    for ext in ["csv", "tsv", "xls", "xlsx", "ods"] {
        let html = read(&format!("modules.{ext}"));
        assert!(
            html.contains(r#"<th scope="col">Module</th><th scope="col">Credits</th>"#),
            "{ext}"
        );
        assert!(
            html.contains(
                "<tr><td>Computing</td><td>20</td></tr>\n<tr><td>Physics</td><td>10</td></tr>"
            ),
            "{ext}"
        );
    }
}

#[test]
fn chart_categories_label_the_values_once() {
    for ext in ["docx", "xlsx", "pptx", "odt", "ods", "odp"] {
        let html = read(&format!("visits.{ext}"));
        let caption = "<caption>Weekly visits</caption>";
        assert_eq!(html.matches(caption).count(), 1, "{ext}");
        let chart = html
            .split_once(caption)
            .unwrap()
            .1
            .split_once("</table>")
            .unwrap()
            .0;
        assert!(
            chart.contains(r#"<th scope="col">Category</th><th scope="col">Visits</th>"#),
            "{ext}"
        );
        assert!(
            chart.contains(r#"<th scope="row">North</th><td>24</td>"#),
            "{ext}"
        );
        assert!(
            chart.contains(r#"<th scope="row">South</th><td>37</td>"#),
            "{ext}"
        );
    }
}

#[test]
fn diagram_connections_keep_each_subject_under_its_term() {
    for ext in ["pptx", "docx"] {
        let html = read(&format!("diagram.{ext}"));
        assert_eq!(html.matches("Course structure").count(), 1);
        assert!(html.contains("<li>Term one\n<ul>\n<li>Circuits</li>\n<li>Signals</li>\n</ul>"));
        assert!(html.contains("<li>Term two\n<ul>\n<li>Control</li>\n<li>Project</li>\n</ul>"));
    }
}

#[test]
fn powerpoint_follows_the_slide_list() {
    let html = read("order.pptx");
    assert!(html.find(">Sampling</h1>").unwrap() < html.find(">Signals</h1>").unwrap());
}

#[test]
fn open_document_keeps_subsections_and_slide_titles() {
    let notes = read("outline.odt");
    assert!(notes.contains(">Circuit notes</h1>"));
    assert!(notes.contains(">Practical</h2>"));
    let slides = read("titles.odp");
    assert!(slides.contains(">Signal processing</h1>"));
    assert!(slides.contains(">Week one</p>"));
}

#[test]
fn word_handouts_include_codes_from_pictures() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures");
    for file in ["lesson.docx", "room.docx"] {
        let suite = zacess_quality::load_suite(&dir).unwrap();
        let case = suite.iter().find(|case| case.file == file).unwrap();
        let value = &case.blocks.last().unwrap().text;
        assert_eq!(
            read(file).matches(&format!(">{value}</p>")).count(),
            1,
            "{file}"
        );
    }
}

#[test]
fn printed_equations_export_as_mathml_with_a_spoken_reading() {
    for (file, words) in [
        ("photo/sum.png", "1 plus 2 equals 3"),
        ("photo/line.png", "y equals 2 x plus 1"),
    ] {
        let html = read(file);
        assert!(html.contains("<math "), "{file}");
        assert!(html.contains(&format!("alttext=\"{words}\"")), "{file}");
        assert!(html.contains("<mo>=</mo>"));
    }
}
