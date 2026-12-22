//! The parts of the Zacess engine the browser version uses, compiled to WebAssembly.
//!
//! Everything here takes and returns plain strings and bytes, with documents and profiles in
//! their documented JSON forms, so the same functions are tested natively and called from the
//! page through the thin bindings in `bindings.rs`. The browser does the work only a browser can
//! do (pdf.js reads the text layer, tesseract.js recognises images, mammoth turns a Word file into
//! HTML) and hands the result to the core, which builds the document, applies the profile and
//! writes the exports exactly as the native builds do.

#[cfg(all(target_arch = "wasm32", not(feature = "pdf-check")))]
mod bindings;

#[cfg(all(target_arch = "wasm32", feature = "pdf-check"))]
#[wasm_bindgen::prelude::wasm_bindgen(js_name = checkPdf)]
pub fn check_pdf_bytes(bytes: &[u8]) -> std::result::Result<String, wasm_bindgen::JsError> {
    check_pdf(bytes).map_err(|e| wasm_bindgen::JsError::new(&e))
}
pub mod bilingual;
pub mod clip;
pub mod equation;
pub mod lecture;
pub mod links;
pub mod study;

use serde::{Deserialize, Serialize};
use zacess_core::clip::html::{ClipOptions, html_to_document};
use zacess_core::clip::markdown;
use zacess_core::confidence::uncertain_runs;
use zacess_core::export::html::{render_body, stylesheet};
use zacess_core::export::{ExportOptions, to_epub, to_html};
use zacess_core::import::layout::Fragment;
use zacess_core::import::ocr::{self, OcrLine, OcrPage, OcrParagraph, OcrWord};
use zacess_core::import::pdf::PdfText;
use zacess_core::model::{BlockKind, Confidence, Document, Page, SourceFormat, Unit};
use zacess_core::profile::{Preset, ReadingProfile};

/// Every error crosses into the page as a sentence it can show.
pub type Result<T> = std::result::Result<T, String>;

fn text_error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn read_document(json: &str) -> Result<Document> {
    Document::from_json(json).map_err(|e| format!("The document could not be read: {e}"))
}

fn read_profile(json: &str) -> Result<ReadingProfile> {
    let profile = ReadingProfile::from_json(json).map_err(text_error)?;
    profile.validate().map_err(text_error)?;
    Ok(profile)
}

fn write_document(document: &Document) -> Result<String> {
    document.to_json().map_err(text_error)
}

/// The file name without its extension, for a title when the content gives none.
fn stem(file_name: &str) -> &str {
    match file_name.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem,
        _ => file_name,
    }
}

// --- reading profiles --------------------------------------------------------------------------

#[derive(Serialize)]
struct PresetEntry {
    id: Preset,
    name: &'static str,
    profile: ReadingProfile,
}

/// The standard profile in its JSON form.
pub fn default_profile() -> String {
    serde_json::to_string(&ReadingProfile::default()).expect("a profile always serialises")
}

/// Every preset as `{ id, name, profile }`, in the order the core lists them.
pub fn presets() -> String {
    let entries: Vec<PresetEntry> = Preset::ALL
        .iter()
        .map(|&p| PresetEntry {
            id: p,
            name: p.name(),
            profile: ReadingProfile::preset(p),
        })
        .collect();
    serde_json::to_string(&entries).expect("presets always serialise")
}

/// A profile read and checked by the core, written back in its current form. A profile saved by
/// an older build is upgraded and one with impossible settings is refused with the reasons.
pub fn check_profile(json: &str) -> Result<String> {
    let profile = read_profile(json)?;
    profile.to_json().map_err(text_error)
}

/// The profile's style sheet for the reading view, with every rule kept inside `scope` so it
/// styles the document and never the rest of the app.
pub fn reading_css(profile_json: &str, scope: &str) -> Result<String> {
    let profile = read_profile(profile_json)?;
    Ok(scope_css(&stylesheet(&profile), scope))
}

/// Prefixes every selector with `scope`. The core writes one rule per line, which is what makes
/// a line-based rewrite safe here; a line with no rule on it is kept as it is.
fn scope_css(css: &str, scope: &str) -> String {
    let mut out = String::with_capacity(css.len() + 256);
    for line in css.lines() {
        let Some((selectors, rest)) = line.split_once(" {") else {
            out.push_str(line);
            out.push('\n');
            continue;
        };
        let scoped: Vec<String> = selectors
            .split(',')
            .map(str::trim)
            .map(|sel| match sel {
                "body" | ":root" | "html" => scope.to_string(),
                "*" => format!("{scope}, {scope} *"),
                other => format!("{scope} {other}"),
            })
            .collect();
        out.push_str(&scoped.join(", "));
        out.push_str(" {");
        out.push_str(rest);
        out.push('\n');
    }
    out
}

// --- building documents ------------------------------------------------------------------------

/// Plain text or Markdown as a document.
pub fn document_from_text(text: &str, file_name: &str) -> Result<String> {
    let mut document = markdown::document(text, file_name).ok_or("The text is empty.")?;
    links::link_bare_addresses(&mut document);
    document.source.file_name = file_name.to_string();
    document.source.format = SourceFormat::Other;
    if document.title.trim().is_empty() {
        document.title = stem(file_name).to_string();
    }
    write_document(&document)
}

/// HTML as a document, read by the same reader universal capture uses. `format` is `html` for a
/// web page or pasted HTML and `docx` for a Word file already turned into HTML. A whole page is
/// searched for its main content; a fragment (pasted HTML or a Word file) is kept whole.
pub fn document_from_html(
    html: &str,
    file_name: &str,
    format: &str,
    fragment: bool,
) -> Result<String> {
    let format = match format {
        "docx" => SourceFormat::Docx,
        "pptx" => SourceFormat::Pptx,
        "other" => SourceFormat::Other,
        "html" => SourceFormat::Html,
        other => return Err(format!("{other} is not a format read as HTML.")),
    };
    let options = ClipOptions {
        url: None,
        title: None,
        selection_only: fragment,
    };
    let mut document = html_to_document(html, &options)
        .map_err(text_error)?
        .ok_or("Nothing readable was found in the file.")?;
    document.source.file_name = file_name.to_string();
    document.source.format = format;
    if document.title.trim().is_empty() {
        document.title = stem(file_name).to_string();
    }
    write_document(&document)
}

/// A piece of positioned text from a PDF text layer, measured from the top-left corner of the
/// page in PDF points.
#[derive(Debug, Deserialize)]
pub struct TextItem {
    pub x: f32,
    pub baseline: f32,
    pub width: f32,
    pub size: f32,
    #[serde(default)]
    pub bold: bool,
    pub text: String,
}

/// One recognised word, in image pixels, with a confidence from 0 to 100 as OCR engines report it.
#[derive(Debug, Deserialize)]
pub struct WordInput {
    pub text: String,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub confidence: f32,
}

#[derive(Debug, Deserialize)]
pub struct LineInput {
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub words: Vec<WordInput>,
}

#[derive(Debug, Deserialize)]
pub struct ParagraphInput {
    pub lines: Vec<LineInput>,
}

/// What OCR found on a page image.
#[derive(Debug, Deserialize)]
pub struct OcrInput {
    /// The size of the image that was recognised, in pixels.
    pub width: f32,
    pub height: f32,
    pub paragraphs: Vec<ParagraphInput>,
}

/// One page as the browser read it: its text layer or what OCR found when it had none.
#[derive(Debug, Deserialize)]
pub struct PageInput {
    pub number: u32,
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub items: Vec<TextItem>,
    #[serde(default)]
    pub codes: Vec<String>,
    #[serde(default)]
    pub ocr: Option<OcrInput>,
    /// Link areas on the page, from its link annotations.
    #[serde(default)]
    pub links: Vec<links::LinkInput>,
}

/// A PDF or an image as pages of positioned text.
#[derive(Debug, Deserialize)]
pub struct PagesInput {
    pub file_name: String,
    #[serde(default)]
    pub title: String,
    /// `pdf` or `image`.
    pub format: String,
    #[serde(default)]
    pub rtl: bool,
    pub pages: Vec<PageInput>,
}

#[derive(Debug, Serialize)]
struct PagesOutput {
    document: Document,
    pages_needing_ocr: Vec<u32>,
    pages_recognised: Vec<u32>,
}

impl OcrInput {
    fn into_page(self) -> OcrPage {
        OcrPage {
            width: self.width,
            height: self.height,
            paragraphs: self
                .paragraphs
                .into_iter()
                .map(|p| OcrParagraph {
                    lines: p.lines.into_iter().map(LineInput::into_line).collect(),
                })
                .collect(),
        }
    }
}

impl LineInput {
    fn into_line(self) -> OcrLine {
        OcrLine {
            left: self.left,
            top: self.top,
            width: self.width,
            height: self.height,
            words: self
                .words
                .into_iter()
                .filter(|w| !w.text.trim().is_empty())
                .map(|w| {
                    OcrWord::tesseract(
                        w.text.trim().to_string(),
                        w.confidence,
                        [w.left, w.top, w.width, w.height],
                    )
                })
                .collect(),
        }
    }
}

fn rtl_scan(scan: &mut OcrPage) {
    for line in scan.paragraphs.iter_mut().flat_map(|p| &mut p.lines) {
        line.left = scan.width - line.left - line.width;
        line.words.sort_by(|a, b| b.left.total_cmp(&a.left));
        let count = line.words.len();
        let mut right = scan.width;
        for (i, word) in line.words.iter_mut().enumerate() {
            // some Urdu boxes extend over preceding words. Clip the overlap so the
            // layout engine does not mistake adjacent words for separate columns
            word.width = word.width.min((right - word.left).max(0.0));
            right = word.left;
            word.left = scan.width - word.left - word.width;
            // the recogniser already identified this boundary even if the boxes touch
            if i + 1 < count {
                word.text.push(' ');
            }
        }
    }
}

/// Builds a document from pages of positioned text through the core's layout analysis, the same
/// path a PDF or a scan takes on the desktop. A page with OCR results is scaled from image pixels
/// to the page's own units, so a scanned page and a text page in one PDF line up.
///
/// Returns `{ document, pages_needing_ocr, pages_recognised }`.
pub fn document_from_pages(json: &str) -> Result<String> {
    let input: PagesInput =
        serde_json::from_str(json).map_err(|e| format!("The pages could not be read: {e}"))?;
    serde_json::to_string(&build_pages(input)?).map_err(text_error)
}

fn build_pages(input: PagesInput) -> Result<PagesOutput> {
    let (format, unit) = match input.format.as_str() {
        "pdf" => (SourceFormat::Pdf, Unit::Pt),
        "image" => (SourceFormat::Image, Unit::Px),
        other => return Err(format!("{other} is not a format read as pages.")),
    };
    if input.pages.is_empty() {
        return Err("The file has no pages.".into());
    }
    let usable = |v: f32| v.is_finite() && v > 0.0;
    let mut pages = Vec::with_capacity(input.pages.len());
    let mut fragments: Vec<Fragment> = Vec::new();
    let mut recognised = Vec::new();
    let mut all_links = Vec::new();
    let mut codes = Vec::new();
    for mut page in input.pages {
        codes.push((page.number, page.codes));
        if !usable(page.width) || !usable(page.height) {
            return Err(format!("Page {} has no size.", page.number));
        }
        pages.push(Page {
            number: page.number,
            width: page.width,
            height: page.height,
            unit,
        });
        // the layout engine orders columns and words from the smallest x. For RTL pages
        // measure from the right edge before splitting link areas, leaving text intact
        if input.rtl {
            for item in &mut page.items {
                item.x = page.width - item.x - item.width;
            }
            for link in &mut page.links {
                link.x = page.width - link.x - link.width;
            }
        }
        let page_links: Vec<links::LinkInput> = page
            .links
            .into_iter()
            .filter_map(|l| {
                let usable = [l.x, l.y, l.width, l.height].iter().all(|v| v.is_finite())
                    && l.width > 0.0
                    && l.height > 0.0;
                let url = links::web_link(&l.url).filter(|_| usable)?;
                Some(links::LinkInput { url, ..l })
            })
            .collect();
        let items: Vec<TextItem> = page
            .items
            .into_iter()
            .flat_map(|item| links::split_at_links(item, &page_links))
            .collect();
        all_links.extend(page_links.into_iter().map(|l| (page.number, l)));
        for item in items {
            if item.text.is_empty() || !item.x.is_finite() || !item.baseline.is_finite() {
                continue;
            }
            fragments.push(Fragment {
                page: page.number,
                x: item.x,
                baseline: item.baseline,
                width: if item.width.is_finite() {
                    item.width.max(0.0)
                } else {
                    0.0
                },
                size: if usable(item.size) { item.size } else { 1.0 },
                bold: item.bold,
                text: item.text,
                confidence: Confidence::CERTAIN,
            });
        }
        if let Some(found) = page.ocr {
            let scale = if usable(found.width) {
                page.width / found.width
            } else {
                1.0
            };
            let mut scan = found.into_page();
            if input.rtl {
                rtl_scan(&mut scan);
            }
            fragments.extend(ocr::fragments(&scan, page.number, scale));
            recognised.push(page.number);
        }
    }
    let title = if input.title.trim().is_empty() {
        stem(&input.file_name).to_string()
    } else {
        input.title
    };
    let mut imported = PdfText {
        title,
        file_name: input.file_name,
        pages,
        fragments,
        pages_without_text: Vec::new(),
    }
    .into_imported();
    imported.document.source.format = format;
    links::attach_links(&mut imported.document, &all_links);
    if input.rtl {
        // source regions always refer to the original page, including after a link split
        let widths: std::collections::HashMap<_, _> = imported
            .document
            .pages
            .iter()
            .map(|p| (p.number, p.width))
            .collect();
        let restore = |origin: &mut zacess_core::model::Origin| {
            let region = &mut origin.region;
            region.x = widths[&origin.page] - region.x - region.width;
        };
        for block in &mut imported.document.blocks {
            restore(&mut block.origin);
            for run in block.runs_mut() {
                if let Some(origin) = &mut run.origin {
                    restore(origin);
                }
            }
        }
    }
    for (number, values) in codes {
        zacess_core::import::add_codes(&mut imported, number, values);
    }
    // addresses typed into the text link the same way as pasted text; runs a link area covered keep theirs
    links::link_bare_addresses(&mut imported.document);
    // a page OCR ran on is finished even when it was blank
    imported
        .pages_needing_ocr
        .retain(|p| !recognised.contains(p));
    let output = PagesOutput {
        document: imported.document,
        pages_needing_ocr: imported.pages_needing_ocr,
        pages_recognised: recognised,
    };
    Ok(output)
}

// --- reading and exporting ---------------------------------------------------------------------

/// Counts the reading view shows beside the document.
#[derive(Debug, Serialize)]
struct Summary {
    title: String,
    blocks: usize,
    pages: usize,
    uncertain: usize,
    images_without_alt: usize,
}

/// What the document holds, for the status line: block and page counts, how many pieces of text
/// need checking and how many images still need a description.
pub fn summary(document_json: &str) -> Result<String> {
    let document = read_document(document_json)?;
    let summary = Summary {
        title: document.title.clone(),
        blocks: document
            .blocks
            .iter()
            .filter(|b| !matches!(b.kind, BlockKind::PageBreak))
            .count(),
        pages: document.pages.len(),
        uncertain: uncertain_runs(&document).count(),
        images_without_alt: document
            .blocks
            .iter()
            .filter(|b| matches!(&b.kind, BlockKind::Image { alt_text: None, .. }))
            .count(),
    };
    serde_json::to_string(&summary).map_err(text_error)
}

/// The document as HTML for the reading view inside the app: the export's own markup, in an
/// `<article>` rather than `<main>` (the app has its main landmark already) and with every heading
/// one level lower, so the app's title stays the only `<h1>`.
pub fn reading_html(document_json: &str, profile_json: &str) -> Result<String> {
    let document = read_document(document_json)?;
    let profile = read_profile(profile_json)?;
    let options = ExportOptions {
        profile: Some(&profile),
        self_contained: true,
        ..ExportOptions::default()
    };
    Ok(inside_the_app(
        &render_body(&document, &options, false).body,
    ))
}

fn inside_the_app(body: &str) -> String {
    demote_headings(
        &body
            .replacen("<main class=", "<article class=", 1)
            .replace("</main>", "</article>"),
    )
}

/// Moves every heading down a level, `<h6>` staying `<h6>`. Text is escaped by the renderer, so a
/// `<h` followed by a digit in this string is always markup.
fn demote_headings(html: &str) -> String {
    let mut out = html.to_string();
    for level in (1..=5).rev() {
        out = out
            .replace(&format!("<h{level}"), &format!("<h{}", level + 1))
            .replace(&format!("</h{level}>"), &format!("</h{}>", level + 1));
    }
    out
}

fn export_options<'a>(
    profile: &'a ReadingProfile,
    language: &str,
    modified: Option<u64>,
) -> ExportOptions<'a> {
    ExportOptions {
        profile: Some(profile),
        language: language.to_string(),
        modified,
        // the browser has no asset files. A document restored from a backup may name a
        // remote image, so a download refers to no file and refuses every resource request
        self_contained: true,
        ..ExportOptions::default()
    }
}

/// A standalone accessible HTML page in the profile.
pub fn export_html(document_json: &str, profile_json: &str, language: &str) -> Result<String> {
    let document = read_document(document_json)?;
    let profile = read_profile(profile_json)?;
    Ok(to_html(
        &document,
        &export_options(&profile, language, None),
    ))
}

/// An EPUB 3 book in the profile, as the bytes of the file. `modified` is the time in Unix
/// seconds, which the page supplies because WebAssembly in a browser cannot read the clock.
pub fn export_epub(
    document_json: &str,
    profile_json: &str,
    language: &str,
    modified: u64,
) -> Result<Vec<u8>> {
    let document = read_document(document_json)?;
    let profile = read_profile(profile_json)?;
    to_epub(
        &document,
        &export_options(&profile, language, Some(modified)),
    )
    .map_err(text_error)
}

#[cfg(test)]
mod tests;

pub fn check_pdf(bytes: &[u8]) -> Result<String> {
    let report = zacess_core::import::pdf::check::check_pdf(bytes).map_err(text_error)?;
    // the page shows each finding in the reader's language, so it gets the codes as well
    serde_json::to_string(&report.coded()).map_err(text_error)
}

/// Only a translated download needs this choice. The original export API stays unchanged.
pub fn translated_download(
    json: &str,
    profile: &str,
    edition: &str,
    modified: Option<u64>,
) -> Result<Vec<u8>> {
    let doc = read_document(json)?;
    let profile = read_profile(profile)?;
    let edition: zacess_core::export::Edition =
        serde_json::from_str(edition).map_err(text_error)?;
    let view = doc
        .translations
        .iter()
        .find(|v| v.to == edition.to)
        .ok_or("Missing translation")?;
    let language = if edition.beside { &view.from } else { &view.to };
    let mut options = export_options(&profile, language, modified);
    // a title taken from the opening heading should follow its translated text
    if !edition.beside
        && let Some(first) = doc.blocks.first()
        && first.text() == doc.title
        && let Some(title) = view.blocks.get(&first.id)
    {
        options.title = Some(title.text.clone());
    }
    options.edition = Some(edition);
    if modified.is_some() {
        to_epub(&doc, &options).map_err(text_error)
    } else {
        Ok(to_html(&doc, &options).into_bytes())
    }
}
