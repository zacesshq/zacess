use super::*;
use serde_json::Value;

const TABLE_PAGE: &str = include_str!("../../../tests/fixtures/clip/table-list.html");

fn standard() -> String {
    default_profile()
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).expect("valid JSON")
}

#[test]
fn every_preset_is_listed_with_a_valid_profile() {
    let list = json(&presets());
    let list = list.as_array().expect("an array");
    assert_eq!(list.len(), Preset::ALL.len());
    assert_eq!(list[0]["id"], "low_vision");
    assert_eq!(list[0]["name"], "Low Vision");
    for entry in list {
        let profile = entry["profile"].to_string();
        check_profile(&profile).expect("every preset passes the core's checks");
    }
}

#[test]
fn impossible_profile_settings_are_refused_with_a_reason() {
    let mut profile = json(&standard());
    profile["font_size_pt"] = 400.into();
    let err = check_profile(&profile.to_string()).unwrap_err();
    assert!(err.contains("size"), "{err}");
    assert!(check_profile("not json").is_err());
}

#[test]
fn reading_css_is_scoped_to_the_view() {
    let css = reading_css(&standard(), ".zc-view").unwrap();
    for line in css.lines().filter(|l| l.contains(" {")) {
        assert!(line.starts_with(".zc-view"), "unscoped rule: {line}");
    }
    assert!(css.contains(".zc-view { margin: 0; background: #ffffff; color: #111111; }"));
    assert!(css.contains(".zc-view .zc-uncertain"));
    // reduced motion reaches the view and everything inside it, nothing else
    assert!(css.contains(".zc-view, .zc-view * { animation: none"));
}

#[test]
fn scoping_rewrites_every_selector_in_a_list() {
    let css = scope_css(".a p, .a ul { margin: 0; }\n", "#v");
    assert_eq!(css, "#v .a p, #v .a ul { margin: 0; }\n");
}

#[test]
fn text_and_markdown_become_structured_documents() {
    let out = document_from_text(
        "# Signals\n\nA first paragraph.\n\n- one\n- two\n",
        "notes.md",
    )
    .unwrap();
    let doc = Document::from_json(&out).unwrap();
    assert_eq!(doc.source.file_name, "notes.md");
    assert!(matches!(
        doc.blocks[0].kind,
        BlockKind::Heading { level: 1, .. }
    ));
    assert!(
        doc.blocks
            .iter()
            .any(|b| matches!(b.kind, BlockKind::List { ordered: false, .. }))
    );
    assert!(document_from_text("   \n", "empty.txt").is_err());
}

#[test]
fn a_web_page_keeps_its_table_and_list_and_drops_the_menu() {
    let out = document_from_html(TABLE_PAGE, "results.html", "html", false).unwrap();
    let doc = Document::from_json(&out).unwrap();
    assert_eq!(doc.title, "Lab 4 results");
    assert_eq!(doc.source.format, SourceFormat::Html);
    assert!(
        doc.blocks
            .iter()
            .any(|b| matches!(b.kind, BlockKind::Table { .. }))
    );
    assert!(!doc.plain_text().contains("Home"), "the menu was kept");
}

#[test]
fn a_word_file_fragment_is_kept_whole_and_marked_as_docx() {
    let html = "<h1>Week 3</h1><p>Read <strong>chapter 2</strong>.</p>\
                <p><img src=\"data:image/png;base64,AA\" alt=\"A sine wave\"></p>";
    let out = document_from_html(html, "week3.docx", "docx", true).unwrap();
    let doc = Document::from_json(&out).unwrap();
    assert_eq!(doc.source.format, SourceFormat::Docx);
    assert_eq!(doc.source.file_name, "week3.docx");
    assert_eq!(doc.title, "Week 3");
    assert!(doc.blocks.iter().any(|b| matches!(
        &b.kind,
        BlockKind::Image { alt_text: Some(alt), .. } if alt == "A sine wave"
    )));
    let slides = document_from_html(html, "x.pptx", "pptx", true).unwrap();
    assert_eq!(
        Document::from_json(&slides).unwrap().source.format,
        SourceFormat::Pptx
    );
    assert!(document_from_html(html, "x.pdf", "pdf", true).is_err());
}

fn item(x: f32, baseline: f32, size: f32, bold: bool, text: &str) -> Value {
    serde_json::json!({
        "x": x, "baseline": baseline, "width": text.len() as f32 * size * 0.5,
        "size": size, "bold": bold, "text": text
    })
}

#[test]
fn pdf_text_items_go_through_the_core_layout() {
    let input = serde_json::json!({
        "file_name": "slides.pdf",
        "format": "pdf",
        "pages": [{
            "number": 1, "width": 612.0, "height": 792.0,
            "items": [
                item(72.0, 100.0, 24.0, true, "Fourier series"),
                item(72.0, 160.0, 12.0, false, "Any periodic signal can be written as a sum."),
                item(72.0, 175.0, 12.0, false, "Each term is a sine or a cosine."),
            ]
        }, {
            "number": 2, "width": 612.0, "height": 792.0, "items": []
        }]
    });
    let out = json(&document_from_pages(&input.to_string()).unwrap());
    let doc = Document::from_json(&out["document"].to_string()).unwrap();
    assert_eq!(doc.title, "slides");
    assert_eq!(doc.pages.len(), 2);
    assert!(matches!(doc.blocks[0].kind, BlockKind::Heading { .. }));
    assert_eq!(out["pages_needing_ocr"], serde_json::json!([2]));
    assert_eq!(out["pages_recognised"], serde_json::json!([]));
}

fn word(text: &str, left: f32, confidence: f32) -> Value {
    serde_json::json!({
        "text": text, "left": left, "top": 100.0, "width": 60.0, "height": 30.0,
        "confidence": confidence
    })
}

#[test]
fn ocr_words_keep_their_confidence_and_doubtful_ones_are_flagged() {
    let input = serde_json::json!({
        "file_name": "board.png",
        "format": "image",
        "pages": [{
            "number": 1, "width": 1200.0, "height": 800.0,
            "ocr": {
                "width": 1200.0, "height": 800.0,
                "paragraphs": [{ "lines": [{
                    "left": 100.0, "top": 100.0, "width": 400.0, "height": 30.0,
                    "words": [word("Resistance", 100.0, 96.0), word("4.7", 180.0, 62.0), word("kQ", 260.0, 70.0)]
                }]}]
            }
        }]
    });
    let out = json(&document_from_pages(&input.to_string()).unwrap());
    let document = out["document"].to_string();
    let doc = Document::from_json(&document).unwrap();
    assert_eq!(doc.source.format, SourceFormat::Image);
    assert_eq!(out["pages_recognised"], serde_json::json!([1]));
    assert_eq!(out["pages_needing_ocr"], serde_json::json!([]));
    let counts = json(&summary(&document).unwrap());
    assert_eq!(
        counts["uncertain"], 2,
        "the number and its unit are both doubtful"
    );
    let html = reading_html(&document, &standard()).unwrap();
    assert!(html.contains("<span class=\"zc-sr\">unclear: </span>4.7"));
}

#[test]
fn pages_without_a_size_or_an_unknown_format_are_refused() {
    let bad = serde_json::json!({
        "file_name": "a.pdf", "format": "pdf",
        "pages": [{ "number": 1, "width": 0.0, "height": 792.0 }]
    });
    assert!(document_from_pages(&bad.to_string()).is_err());
    let unknown = serde_json::json!({ "file_name": "a.x", "format": "x", "pages": [] });
    assert!(document_from_pages(&unknown.to_string()).is_err());
    let empty = serde_json::json!({ "file_name": "a.pdf", "format": "pdf", "pages": [] });
    assert!(document_from_pages(&empty.to_string()).is_err());
}

#[test]
fn the_reading_view_leaves_the_only_h1_to_the_app() {
    let out = document_from_html(TABLE_PAGE, "results.html", "html", false).unwrap();
    let html = reading_html(&out, &standard()).unwrap();
    assert!(html.starts_with("<article class=\"zc-doc\">"));
    assert!(html.trim_end().ends_with("</article>"));
    assert!(!html.contains("<h1") && !html.contains("<main"));
    assert!(html.contains("<h2") && html.contains("<h3"));
    assert!(html.contains("<caption>"));
}

#[test]
fn heading_demotion_stops_at_h6() {
    assert_eq!(
        demote_headings("<h1 id=\"a\">A</h1><h5>E</h5><h6>F</h6>"),
        "<h2 id=\"a\">A</h2><h6>E</h6><h6>F</h6>"
    );
}

#[test]
fn exports_are_whole_files_in_the_profile() {
    let doc = document_from_text("# Notes\n\nSome text.", "notes.txt").unwrap();
    let low_vision = serde_json::to_string(&ReadingProfile::preset(Preset::LowVision)).unwrap();
    let html = export_html(&doc, &low_vision, "en-GB").unwrap();
    assert!(html.starts_with("<!DOCTYPE html>"));
    assert!(html.contains("<html lang=\"en-GB\">"));
    assert!(
        html.contains("#ffeb3b"),
        "the low vision theme styles the export"
    );
    assert!(html.contains("<main class=\"zc-doc\">"));

    let epub = export_epub(&doc, &low_vision, "en-GB", 1_791_883_805).unwrap();
    assert!(epub.starts_with(b"PK"));
    // the mimetype entry comes first and is stored, as EPUB readers require
    assert_eq!(&epub[30..38], b"mimetype");
    assert!(
        epub.windows(b"application/epub+zip".len())
            .any(|w| w == b"application/epub+zip")
    );
    // the container is stored uncompressed, so the time the page supplied is readable as it is
    let modified = b"2026-10-13T09:30:05Z";
    assert!(epub.windows(modified.len()).any(|w| w == modified));
}

#[test]
fn a_damaged_document_is_refused_rather_than_misread() {
    let err = export_html("{\"schema_version\": 99}", &standard(), "en").unwrap_err();
    assert!(err.starts_with("The document could not be read"), "{err}");
}

#[test]
fn a_title_falls_back_to_the_file_name() {
    assert_eq!(stem("notes.final.txt"), "notes.final");
    assert_eq!(stem(".hidden"), ".hidden");
    assert_eq!(stem("plain"), "plain");
}

fn links_in(document: &Document) -> Vec<(String, String)> {
    document
        .blocks
        .iter()
        .flat_map(|b| b.runs())
        .filter_map(|r| r.link.clone().map(|l| (r.text.trim().to_string(), l)))
        .collect()
}

#[test]
fn a_bare_address_with_a_full_stop_links_only_the_address() {
    let out = document_from_text(
        "Notes are at https://example.org/week-3. See (https://en.wikipedia.org/wiki/Fourier_(series)) too.",
        "pasted.txt",
    )
    .unwrap();
    let doc = Document::from_json(&out).unwrap();
    assert_eq!(
        links_in(&doc),
        vec![
            (
                "https://example.org/week-3".to_string(),
                "https://example.org/week-3".to_string()
            ),
            (
                "https://en.wikipedia.org/wiki/Fourier_(series)".to_string(),
                "https://en.wikipedia.org/wiki/Fourier_(series)".to_string()
            ),
        ]
    );
    // the text reads exactly as it was pasted
    assert!(
        doc.plain_text()
            .contains("https://example.org/week-3. See (https://")
    );
    let html = reading_html(&out, &standard()).unwrap();
    assert!(
        html.contains("<a href=\"https://example.org/week-3\">https://example.org/week-3</a>.")
    );
}

#[test]
fn addresses_inside_words_or_without_a_host_are_left_alone() {
    assert!(links::find_addresses("nohttps://example.org").is_empty());
    assert!(links::find_addresses("just https:// and nothing").is_empty());
    assert_eq!(links::find_addresses("<http://a.b>"), vec![(1, 11)]);
}

#[test]
fn only_web_and_mail_addresses_become_links() {
    assert_eq!(
        links::web_link(" https://a.b/c "),
        Some("https://a.b/c".to_string())
    );
    assert_eq!(
        links::web_link("mailto:hello@zacess.com"),
        Some("mailto:hello@zacess.com".to_string())
    );
    assert_eq!(links::web_link("javascript:alert(1)"), None);
    assert_eq!(links::web_link("data:text/html,x"), None);
    assert_eq!(links::web_link("#page2"), None);
    assert_eq!(links::web_link("https://"), None);
}

#[test]
fn a_pdf_link_area_links_the_words_inside_it() {
    let input = serde_json::json!({
        "file_name": "reading.pdf",
        "format": "pdf",
        "pages": [{
            "number": 1, "width": 612.0, "height": 792.0,
            "items": [
                { "x": 72.0, "baseline": 100.0, "width": 240.0, "size": 12.0, "text": "Read the course page before Monday." },
                { "x": 72.0, "baseline": 130.0, "width": 120.0, "size": 12.0, "text": "Unsafe link here" }
            ],
            "links": [
                // "course page" sits over characters 9 to 20 of the first line
                { "url": "https://example.org/course", "x": 135.0, "y": 88.0, "width": 72.0, "height": 15.0 },
                { "url": "javascript:alert(1)", "x": 72.0, "y": 118.0, "width": 120.0, "height": 15.0 }
            ]
        }]
    });
    let out = json(&document_from_pages(&input.to_string()).unwrap());
    let document = out["document"].to_string();
    let doc = Document::from_json(&document).unwrap();
    assert_eq!(
        links_in(&doc),
        vec![(
            "course page".to_string(),
            "https://example.org/course".to_string()
        )]
    );
    assert!(
        doc.plain_text()
            .contains("Read the course page before Monday.")
    );
    let html = export_html(&document, &standard(), "en").unwrap();
    assert!(html.contains("<a href=\"https://example.org/course\">course page</a>"));
    assert!(!html.contains("javascript:"));
}

#[test]
fn links_survive_both_exports() {
    let doc = document_from_text("Slides: https://example.org/slides", "n.txt").unwrap();
    let html = export_html(&doc, &standard(), "en").unwrap();
    assert!(html.contains("<a href=\"https://example.org/slides\">"));
    let epub = export_epub(&doc, &standard(), "en", 0).unwrap();
    let needle = b"<a href=\"https://example.org/slides\">";
    assert!(epub.windows(needle.len()).any(|w| w == needle));
}

fn pdf_links(items: serde_json::Value, links: serde_json::Value) -> Vec<(String, String)> {
    let input = serde_json::json!({
        "file_name": "links.pdf",
        "format": "pdf",
        "pages": [{ "number": 1, "width": 612.0, "height": 792.0, "items": items, "links": links }]
    });
    let out = json(&document_from_pages(&input.to_string()).unwrap());
    let doc = Document::from_json(&out["document"].to_string()).unwrap();
    links_in(&doc)
}

#[test]
fn a_link_area_touching_a_neighbouring_word_leaves_that_word_out() {
    // "Zacess repository" is the linked text. The box also grazes
    // the end of "the" and the start of "for"
    let found = pdf_links(
        serde_json::json!([
            { "x": 72.0, "baseline": 100.0, "width": 250.0, "size": 12.0, "text": "See the Zacess repository for more" }
        ]),
        serde_json::json!([
            { "url": "https://example.org/repo", "x": 72.0 + 6.0 * 7.0 + 5.0, "y": 88.0, "width": 17.0 * 7.14 + 4.0, "height": 15.0 }
        ]),
    );
    assert_eq!(
        found,
        vec![(
            "Zacess repository".to_string(),
            "https://example.org/repo".to_string()
        )]
    );
}

#[test]
fn bare_addresses_in_pdf_text_link_like_pasted_text() {
    let found = pdf_links(
        serde_json::json!([
            { "x": 72.0, "baseline": 100.0, "width": 400.0, "size": 12.0, "text": "Write via https://zacess.com/contact/ or contact@zacess.com." },
            { "x": 72.0, "baseline": 130.0, "width": 200.0, "size": 12.0, "text": "Not a link: javascript:alert(1)" }
        ]),
        serde_json::json!([]),
    );
    assert_eq!(
        found,
        vec![
            (
                "https://zacess.com/contact/".to_string(),
                "https://zacess.com/contact/".to_string()
            ),
            (
                "contact@zacess.com".to_string(),
                "mailto:contact@zacess.com".to_string()
            ),
        ]
    );
}

#[test]
fn email_and_mailto_addresses_are_found_without_trailing_punctuation() {
    let text = "Mail a@b.org then mailto:c@d.io. Not x@y or @z.com or a@b.c1.";
    let spans: Vec<&str> = links::find_addresses(text)
        .into_iter()
        .map(|(s, e)| &text[s..e])
        .collect();
    assert_eq!(spans, ["a@b.org", "mailto:c@d.io"]);
    assert_eq!(links::address_link("a@b.org"), "mailto:a@b.org");
    assert_eq!(links::address_link("mailto:c@d.io"), "mailto:c@d.io");
}

#[test]
fn rtl_layout_keeps_the_source_positions_of_scans_and_pdf_links() {
    let input = serde_json::json!({
        "file_name": "book.pdf", "format": "pdf", "rtl": true,
        "pages": [{
            "number": 1, "width": 600.0, "height": 400.0,
            "ocr": {
                "width": 1200.0, "height": 800.0,
                "paragraphs": [{ "lines": [{
                    "left": 100.0, "top": 100.0, "width": 220.0, "height": 30.0,
                    "words": [word("کتاب", 100.0, 99.0), word("ایک", 180.0, 96.0), word("یہ", 260.0, 99.0)]
                }]}]
            }
        }, {
            "number": 2, "width": 600.0, "height": 400.0,
            "items": [
                { "x": 72.0, "baseline": 100.0, "width": 40.0, "size": 12.0, "text": "كتاب" },
                { "x": 120.0, "baseline": 100.0, "width": 40.0, "size": 12.0, "text": "هذا" }
            ],
            "links": [{ "url": "https://example.org/book", "x": 72.0, "y": 88.0, "width": 40.0, "height": 15.0 }]
        }]
    });
    let out = json(&document_from_pages(&input.to_string()).unwrap());
    let doc = Document::from_json(&out["document"].to_string()).unwrap();
    assert!(
        doc.plain_text().contains("یہ ایک کتاب"),
        "{}",
        doc.plain_text()
    );
    assert!(doc.plain_text().contains("هذا كتاب"));
    let block = &doc.blocks[0];
    assert_eq!(block.origin.region.x, 50.0);
    assert_eq!(block.runs()[0].origin.unwrap().region.x, 130.0);
    assert_eq!(
        links_in(&doc),
        vec![("كتاب".to_string(), "https://example.org/book".to_string())]
    );
}

#[test]
fn overlapping_urdu_word_boxes_do_not_split_a_line() {
    // the recogniser can return a box spanning the two words before it as well
    let words = [
        ("یہ", 1333, 69),
        ("ایک", 1199, 106),
        ("کتاب", 1017, 383),
        ("ہے", 924, 73),
    ]
    .map(|(text, left, width)| {
        serde_json::json!({
            "text": text, "left": left, "width": width, "top": 89, "height": 154, "confidence": 95
        })
    });
    let input = serde_json::json!({
        "file_name": "book.png", "format": "image", "rtl": true,
        "pages": [{
            "number": 1, "width": 1600, "height": 320,
            "ocr": { "width": 1600, "height": 320,
                "paragraphs": [{ "lines": [{
                    "left": 924, "top": 135, "width": 476, "height": 82, "words": words
                }]}]
            }
        }]
    });
    let out = json(&document_from_pages(&input.to_string()).unwrap());
    let doc = Document::from_json(&out["document"].to_string()).unwrap();
    assert_eq!(doc.plain_text().trim(), "یہ ایک کتاب ہے");
}

#[test]
fn page_and_selection_keep_their_source() {
    for selection in [false, true] {
        let request = serde_json::json!({"version":1,"via":"extension","captured_at":7,
        "content":{"kind":"web_clip","url":"https://example.org/","title":"Guide","selection_only":selection,
        "html":"<article><h1>Guide</h1><p>Chapter one</p><script>secret()</script></article>"}});
        let result = clip::capture(&request.to_string(), "", false).unwrap();
        assert!(result.contains("Chapter one") && !result.contains("secret"));
        let doc = read_document(&result).unwrap();
        let source = doc.clip.unwrap();
        assert_eq!(source.url.as_deref(), Some("https://example.org/"));
        assert_eq!(source.selection_only, selection);
    }
}

#[test]
fn paste_keeps_text_and_formatted_fragments() {
    let plain = clip::capture(r#"{"version":1,"via":"clipboard","captured_at":9,"content":{"kind":"text","text":"Study notes"}}"#,"",false).unwrap();
    for result in [plain, clip::fragment("<h2>Study notes</h2>", 9).unwrap()] {
        assert!(result.contains("Study notes"));
        assert_eq!(read_document(&result).unwrap().clip.unwrap().captured_at, 9);
    }
}

#[test]
fn captured_image_uses_the_browser_reading() {
    let request = r#"{"version":1,"via":"clipboard","captured_at":7,"content":{"kind":"image","data_base64":"iVBORw0KGgo=","name":"Notes.png"}}"#;
    let page = r#"{"number":1,"width":200,"height":80,"codes":["Room 42"]}"#;
    let result = clip::capture(request, page, false).unwrap();
    assert!(result.contains("Room 42"));
    assert_eq!(
        read_document(&result)
            .unwrap()
            .clip
            .unwrap()
            .file_name
            .as_deref(),
        Some("Notes.png")
    );
    assert!(clip::capture(&request.replace("iVBORw0KGgo=", "YWJj"), page, false).is_err());
}

#[test]
fn refuse_unknown_versions_and_local_paths() {
    for input in [
        r#"{"version":2}"#,
        r#"{"version":1,"via":"clipboard","captured_at":1,"content":{"kind":"file","path":"x.pdf"}}"#,
    ] {
        assert!(clip::capture(input, "", false).is_err());
    }
}

#[test]
fn pdf_reports_are_the_command_line_report_plus_codes() {
    use zacess_core::import::pdf::check::{FINDINGS, FIXES, finding_text};
    for bytes in [
        &include_bytes!("../../../tests/fixtures/slides-signals.pdf")[..],
        &include_bytes!("../../../tests/fixtures/handout-scan.pdf")[..],
        &include_bytes!("../../../tests/fixtures/textbook-two-column.pdf")[..],
    ] {
        let report = zacess_core::import::pdf::check::check_pdf(bytes).unwrap();
        let cli = serde_json::to_value(&report).unwrap();
        let mut browser = json(&check_pdf(bytes).unwrap());
        for row in browser["checks"].as_array_mut().unwrap() {
            let row = row.as_object_mut().unwrap();
            let code = row.remove("code").unwrap();
            let params = row.remove("params").unwrap();
            let fix_code = row.remove("fix_code").unwrap();
            let code = code.as_str().unwrap();
            assert!(FINDINGS.iter().any(|(c, _)| *c == code), "{code}");
            // the sentence can be rebuilt from the code and its numbers alone
            let numbers = params
                .as_object()
                .unwrap()
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_u64().unwrap() as u32));
            assert_eq!(row["message"], finding_text(code, numbers));
            match fix_code.as_str() {
                Some(fix) => {
                    assert_eq!(row["fix"], FIXES.iter().find(|(c, _)| *c == fix).unwrap().1)
                }
                None => assert!(row["fix"].is_null()),
            }
        }
        assert_eq!(browser, cli);
    }
    assert!(check_pdf(b"not a PDF").is_err());
}

/// A document as a restored backup could carry it: an image naming a remote host.
fn with_remote_image() -> String {
    let text = document_from_text("# Notes\n\nSome text.", "notes.txt").unwrap();
    let mut doc = Document::from_json(&text).unwrap();
    doc.push(
        BlockKind::Image {
            alt_text: Some("A chart".into()),
            asset: Some("https://tracker.example/pixel.png".into()),
        },
        zacess_core::model::Origin::new(1, zacess_core::model::Rect::default()),
    );
    doc.push(
        BlockKind::Image {
            alt_text: Some("A local chart".into()),
            asset: Some("images/p1-1.png".into()),
        },
        zacess_core::model::Origin::new(1, zacess_core::model::Rect::default()),
    );
    doc.to_json().unwrap()
}

#[test]
fn no_browser_output_refers_to_any_image_file() {
    let doc = with_remote_image();
    let html = export_html(&doc, &standard(), "en-GB").unwrap();
    assert!(!html.contains("<img"), "{html}");
    assert!(!html.contains("tracker.example") && !html.contains("p1-1.png"));
    assert!(html.contains("<figcaption>A chart</figcaption>"));
    assert!(html.contains("http-equiv=\"Content-Security-Policy\""));
    assert!(html.contains("default-src &#39;none&#39;"));

    let epub = export_epub(&doc, &standard(), "en-GB", 1).unwrap();
    for needle in [&b"tracker.example"[..], b"p1-1.png", b"<img"] {
        assert!(!epub.windows(needle.len()).any(|w| w == needle));
    }

    let view = reading_html(&doc, &standard()).unwrap();
    assert!(!view.contains("<img") && !view.contains("tracker.example"));
}

mod lecture_slides {
    use crate::lecture::{LectureSlides, MAX_FRAME_PIXELS, MAX_FRAME_SIDE};
    use serde_json::Value;
    use std::path::{Path, PathBuf};
    use zacess_core::capture::slides::{SlideConfig, SlideSession};

    fn fixtures() -> Vec<PathBuf> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/slides");
        let sidecar: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("frames.json")).unwrap())
                .unwrap();
        sidecar["frames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| dir.join(f["file"].as_str().unwrap()))
            .collect()
    }

    /// A fixture as a canvas would give it: RGBA bytes, upright.
    fn canvas(path: &Path) -> (u32, u32, Vec<u8>) {
        let (image, _) = zacess_core::capture::frame::Frame::load_turned(path).unwrap();
        let rgba = image.to_rgba8();
        (rgba.width(), rgba.height(), rgba.into_raw())
    }

    #[test]
    fn canvas_frames_give_the_events_the_files_give() {
        let mut lecture = LectureSlides::new("").unwrap();
        let mut native = SlideSession::new();
        let config = SlideConfig::default();
        let mut expected = Vec::new();
        for (i, path) in fixtures().iter().enumerate() {
            let at = 1000 + i as i64;
            let (width, height, rgba) = canvas(path);
            let name = format!("frame-{i}");
            let event: Value = serde_json::from_str(
                &lecture
                    .push_frame(&name, width, height, &rgba, at as f64)
                    .unwrap(),
            )
            .unwrap();
            let native_event = native.push(path, at, &config).unwrap();
            assert_eq!(
                event,
                serde_json::to_value(&native_event).unwrap(),
                "{path:?}"
            );
            expected.push(native_event);
        }
        let last: Value = serde_json::from_str(&lecture.finish().unwrap()).unwrap();
        expected.extend(native.finish());
        assert_eq!(last, serde_json::json!([]));
        let events: Value = serde_json::from_str(&lecture.events().unwrap()).unwrap();
        assert_eq!(events, serde_json::to_value(&expected).unwrap());
        assert_eq!(events[1]["outcome"], "new_slide");

        let state: Value = serde_json::from_str(&lecture.state().unwrap()).unwrap();
        assert_eq!(state["finished"], true);
        let slides = state["session"]["slides"].as_array().unwrap();
        assert_eq!(slides.len(), 3);
        assert_eq!(slides[1]["steps"].as_array().unwrap().len(), 3);
        assert!(
            slides[0]["steps"][0]["file"]
                .as_str()
                .unwrap()
                .starts_with("frame-")
        );
        assert!(lecture.push_frame("late", 1, 1, &[0; 4], 1.0).is_err());
        assert_eq!(lecture.finish().unwrap(), "[]");
    }

    #[test]
    fn malformed_frames_and_settings_are_errors_never_panics() {
        let mut lecture = LectureSlides::new("").unwrap();
        let side = MAX_FRAME_SIDE as u32;
        for (name, width, height, len, at, says) in [
            ("f", 2, 2, 15, 1.0, "RGBA"),
            ("f", 2, 2, 17, 1.0, "RGBA"),
            ("f", 0, 2, 0, 1.0, "a side"),
            ("f", 2, 0, 0, 1.0, "a side"),
            ("f", side + 1, 1, 4 * (MAX_FRAME_SIDE + 1), 1.0, "a side"),
            ("f", side, side, 4, 1.0, "a side"),
            ("f", u32::MAX, u32::MAX, 4, 1.0, "a side"),
            ("f", 4096, 4097, 4, 1.0, "a side"),
            ("", 1, 1, 4, 1.0, "name"),
            ("a\nb", 1, 1, 4, 1.0, "name"),
            (&"x".repeat(257), 1, 1, 4, 1.0, "name"),
            ("f", 1, 1, 4, f64::NAN, "not a time"),
            ("f", 1, 1, 4, f64::INFINITY, "not a time"),
            ("f", 1, 1, 4, 1e300, "not a time"),
        ] {
            let err = lecture
                .push_frame(name, width, height, &vec![0; len], at)
                .unwrap_err();
            assert!(err.contains(says), "{err}");
        }
        const { assert!(4096 * 4096 <= MAX_FRAME_PIXELS) };
        // a blank frame is a real frame with nothing on it
        let blank = vec![200u8; 64 * 48 * 4];
        let event = lecture.push_frame("blank", 64, 48, &blank, 1.0).unwrap();
        assert_eq!(event, "{\"outcome\":\"unusable\"}");
        assert_eq!(lecture.events().unwrap(), "[{\"outcome\":\"unusable\"}]");

        for bad in ["{", "[]", "{\"max_side\":1}", "null"] {
            let err = LectureSlides::new(bad).unwrap_err();
            assert!(!err.is_empty(), "{bad}");
        }
        let mut config = serde_json::to_value(SlideConfig::default()).unwrap();
        config["near_duplicate_below"] = 0.9.into();
        assert!(
            LectureSlides::new(&config.to_string())
                .unwrap_err()
                .contains("near_duplicate_below")
        );
        config["near_duplicate_below"] = 0.01.into();
        assert!(LectureSlides::new(&config.to_string()).is_ok());
    }
}

/// Runs a binding and says whether it refused the input, failing the test on a panic: a panic
/// in WebAssembly would take the whole page's core down with it.
fn refuses(name: &str, call: impl FnOnce() -> Result<Vec<u8>> + std::panic::UnwindSafe) -> bool {
    match std::panic::catch_unwind(call) {
        Ok(result) => result.is_err_and(|e| !e.is_empty()),
        Err(_) => panic!("{name} panicked"),
    }
}

#[test]
fn malformed_json_is_an_error_never_a_panic() {
    let doc = document_from_text("# Notes\n\nSome text 12 V.", "notes.txt").unwrap();
    let profile = standard();
    let bad_json = [
        "",
        "{",
        "null",
        "[]",
        "42",
        "\"text\"",
        "{\"kind\":\"nope\"}",
    ];
    let text = |r: Result<String>| r.map(String::into_bytes);
    for bad in bad_json {
        assert!(
            refuses("study document", || text(study::study(
                bad,
                "{\"kind\":\"view\"}"
            ))),
            "{bad}"
        );
        assert!(
            refuses("study request", || text(study::study(&doc, bad))),
            "{bad}"
        );
        assert!(
            refuses("bilingual document", || text(bilingual::bilingual(
                bad,
                "fr",
                "{\"kind\":\"pairs\"}"
            ))),
            "{bad}"
        );
        assert!(
            refuses("bilingual action", || text(bilingual::bilingual(
                &doc, "fr", bad
            ))),
            "{bad}"
        );
        assert!(
            refuses("translated document", || translated_download(
                bad,
                &profile,
                "{\"to\":\"fr\",\"beside\":false,\"warning\":\"\",\"locale\":\"en\"}",
                None
            )),
            "{bad}"
        );
        assert!(
            refuses("translated profile", || translated_download(
                &doc,
                bad,
                "{\"to\":\"fr\",\"beside\":false,\"warning\":\"\",\"locale\":\"en\"}",
                None
            )),
            "{bad}"
        );
        assert!(
            refuses("translated edition", || translated_download(
                &doc,
                &profile,
                bad,
                Some(1)
            )),
            "{bad}"
        );
    }
    for (path, to) in [
        ("{", "null"),
        ("[]", "{"),
        ("[-1]", "null"),
        ("[1e99]", "null"),
        ("\"0\"", "null"),
        ("[]", "\"sideways\""),
    ] {
        assert!(
            refuses("equation", || text(equation::equation(
                "\\frac{a}{b}",
                path,
                to
            ))),
            "{path} {to}"
        );
    }
    // a path deeper than the equation and an empty or broken source are answered, not refused
    for (source, path) in [
        ("\\frac{a}{b}", "[9,9,9]"),
        ("", "[]"),
        ("\\frac{", "[0]"),
        ("}}}{{{", "[]"),
    ] {
        let _answer = std::panic::catch_unwind(|| equation::equation(source, path, "\"enter\""))
            .unwrap_or_else(|_| panic!("equation {source} {path} panicked"));
    }
    // a document with no translation in the asked language is refused with a reason
    assert!(refuses("missing translation", || translated_download(
        &doc,
        &profile,
        "{\"to\":\"fr\",\"beside\":true,\"warning\":\"\",\"locale\":\"en\"}",
        None
    )));
    assert!(refuses("empty fragment", || text(clip::fragment("", 1))));
    assert!(refuses("blank fragment", || text(clip::fragment(
        "<p> </p>", 1
    ))));
    let huge = "a".repeat(zacess_core::clip::MAX_HTML_BYTES + 1);
    assert!(refuses("huge fragment", || text(clip::fragment(&huge, 1))));
    for html in ["<<<>>>", "<table><tr><td>", "</p></div>", "<p>\u{0}</p>"] {
        let _document = std::panic::catch_unwind(|| clip::fragment(html, i64::MIN))
            .unwrap_or_else(|_| panic!("fragment {html} panicked"));
    }
}

/// One binding called with the input under test, boxed so each can be run in turn.
type Binding<'a> = Box<dyn FnOnce() -> Result<Vec<u8>> + std::panic::UnwindSafe + 'a>;

#[test]
fn every_json_binding_refuses_deep_huge_and_wrong_typed_input() {
    let doc = document_from_text("# Notes\n\nSome text 12 V.", "notes.txt").unwrap();
    let profile = standard();
    let deep_array = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
    let deep_object = format!("{}1{}", "{\"a\":".repeat(5_000), "}".repeat(5_000));
    let huge_string = format!("\"{}\"", "a".repeat(4 << 20));
    let bad_json = [
        "",
        "{",
        "null",
        "[]",
        "42",
        "\"text\"",
        "{\"kind\":\"nope\"}",
        "\u{feff}{}",
        "NaN",
        "1e999",
        "{\"title\":7,\"blocks\":\"none\",\"pages\":{}}",
        "{\"font_size_pt\":\"large\"}",
        &deep_array,
        &deep_object,
        &huge_string,
    ];
    let text = |r: Result<String>| r.map(String::into_bytes);
    for bad in bad_json {
        let short: String = bad.chars().take(24).collect();
        let cases: [(&str, Binding); 18] = [
            ("summary", Box::new(|| text(summary(bad)))),
            (
                "reading_html document",
                Box::new(|| text(reading_html(bad, &profile))),
            ),
            (
                "reading_html profile",
                Box::new(|| text(reading_html(&doc, bad))),
            ),
            (
                "export_html document",
                Box::new(|| text(export_html(bad, &profile, "en"))),
            ),
            (
                "export_html profile",
                Box::new(|| text(export_html(&doc, bad, "en"))),
            ),
            (
                "export_epub document",
                Box::new(|| export_epub(bad, &profile, "en", 0)),
            ),
            (
                "export_epub profile",
                Box::new(|| export_epub(&doc, bad, "en", 0)),
            ),
            (
                "reading_css",
                Box::new(|| text(reading_css(bad, ".zc-view"))),
            ),
            ("check_profile", Box::new(|| text(check_profile(bad)))),
            (
                "document_from_pages",
                Box::new(|| text(document_from_pages(bad))),
            ),
            ("capture", Box::new(|| text(clip::capture(bad, "", false)))),
            (
                "study document",
                Box::new(|| text(study::study(bad, "{\"kind\":\"view\"}"))),
            ),
            ("study request", Box::new(|| text(study::study(&doc, bad)))),
            (
                "bilingual document",
                Box::new(|| text(bilingual::bilingual(bad, "fr", "{\"kind\":\"pairs\"}"))),
            ),
            (
                "bilingual action",
                Box::new(|| text(bilingual::bilingual(&doc, "fr", bad))),
            ),
            (
                "translated edition",
                Box::new(|| translated_download(&doc, &profile, bad, Some(1))),
            ),
            (
                "equation path",
                Box::new(|| text(equation::equation("\\frac{a}{b}", bad, "null"))),
            ),
            (
                "equation move",
                Box::new(|| text(equation::equation("\\frac{a}{b}", "[]", bad))),
            ),
        ];
        // an empty path and a null move are the equation's own valid answers, not malformed input
        let valid = [("equation path", "[]"), ("equation move", "null")];
        for (name, call) in cases {
            if valid.contains(&(name, bad)) {
                let _answer = std::panic::catch_unwind(call)
                    .unwrap_or_else(|_| panic!("{name} panicked on {short}"));
                continue;
            }
            assert!(refuses(name, call), "{name} accepted {short}");
        }
        // an empty string asks for the standard lecture settings, so only other input is refused
        if !bad.is_empty() {
            assert!(
                refuses("lecture settings", || crate::lecture::LectureSlides::new(
                    bad
                )
                .map(|_| Vec::new())),
                "{short}"
            );
        }
    }
}
