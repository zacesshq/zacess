//! Semantic HTML for a document seen through a reading profile.
//!
//! The same body serves the standalone HTML export and the XHTML content document inside an
//! EPUB, so the markup is always well-formed XML: void elements are self-closed and only the five
//! XML entities are used.

use super::mathml::to_mathml;
use super::{ExportOptions, escape};
use crate::bilingual::{self, BilingualError};
use crate::confidence::flags_for;
use crate::model::{Block, BlockKind, Document, ListItem, Run, TableRow, TextRole};
#[cfg(test)]
use crate::profile::font_family;
use crate::profile::{ReadingProfile, profile_css};
use std::fmt::Write;

/// What a rendered body contains, for building navigation around it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Outline {
    /// Headings in order: level, element id and text.
    pub headings: Vec<(u8, String, String)>,
    /// Page markers in order: page number and element id.
    pub pages: Vec<(u32, String)>,
    pub has_mathml: bool,
    pub has_images: bool,
    pub images_without_alt: usize,
    /// Image assets the body refers to, relative to the document.
    pub assets: Vec<String>,
}

/// A rendered body plus its outline.
#[derive(Debug, Clone, PartialEq)]
pub struct Rendered {
    pub body: String,
    pub outline: Outline,
}

/// The style for a profile plus the rules the export markup needs on top.
pub fn stylesheet(profile: &ReadingProfile) -> String {
    let mut css = profile_css(profile);
    css.push_str(
        ".zc-doc figure { margin: 0 0 1em; }\n\
         .zc-doc figcaption { font-style: italic; }\n\
         .zc-equation { overflow-x: auto; margin: 0 0 1em; }\n\
         .zc-doc math { font-size: 1.1em; font-family: \"STIX Two Math\", \"Cambria Math\", math; letter-spacing: normal; word-spacing: normal; }\n\
         .zc-doc mtd { padding: 0.2em 0.4em; }\n\
         .zc-keep { white-space: nowrap; }\n\
         .zc-wide { display: inline-block; max-width: 100%; overflow-x: auto; overflow-y: hidden; padding: 0.2em 0; vertical-align: middle; }\n\
         .zc-page-break { border: 0; height: 0; margin: 0; padding: 0; }\n\
         .zc-ai { border-left: 3px solid currentColor; padding: 0.25em 0 0.25em 0.75em; margin: 0 0 1em; }\n",
    );
    css
}

// the interactive reader chooses its own layout and must keep both columns aligned
pub(super) fn download_css(profile: &ReadingProfile, options: &ExportOptions<'_>) -> String {
    let mut css = stylesheet(profile);
    if !options
        .edition
        .as_ref()
        .is_some_and(|edition| edition.beside)
    {
        return css;
    }
    // a hidden run measures the same twenty characters as the reader, including the chosen letter spacing
    css.push_str(&format!(".zc-doc.zc-sides {{ max-width: 100%; }}\n\
        .zc-pair {{ display: flex; flex-wrap: wrap; column-gap: 2em; }}\n\
        .zc-pair > div {{ flex: 1 1 0; max-width: min({}ch,100%); overflow-wrap: anywhere; }}\n\
        .zc-pair > div::before {{ content: \"00000000000000000000\"; display: block; height: 0; overflow: hidden; visibility: hidden; white-space: pre; }}\n\
        .zc-pair > div > * {{ contain: inline-size; }}\n", profile.column_width));
    css
}

pub(super) fn reading_direction(tag: &str) -> &'static str {
    match bilingual::direction(tag) {
        bilingual::Direction::Rtl => "rtl",
        bilingual::Direction::Ltr => "ltr",
    }
}

/// A complete standalone HTML document.
pub fn to_html(document: &Document, options: &ExportOptions<'_>) -> String {
    let rendered = render_body(document, options, false);
    let profile = options.profile();
    let title = options
        .title
        .clone()
        .unwrap_or_else(|| document.title.clone());
    // a policy governs only what the parser meets after it, so it sits straight after the charset
    // that must come first and before the style element
    let policy = if options.self_contained {
        format!(
            "<meta http-equiv=\"Content-Security-Policy\" content=\"{}\"/>\n",
            escape(super::CONTENT_POLICY)
        )
    } else {
        String::new()
    };
    // the ruler is a fixed band the style sheet positions; it is decoration, so it is hidden from
    // assistive technology
    let ruler = if profile.reading_ruler.enabled {
        "<div class=\"zc-ruler\" aria-hidden=\"true\"></div>\n"
    } else {
        ""
    };
    format!(
        "<!DOCTYPE html>\n<html lang=\"{lang}\">\n<head>\n<meta charset=\"utf-8\"/>\n{policy}\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"/>\n\
         <title>{title}</title>\n<style>\n{css}</style>\n</head>\n<body dir=\"{dir}\">\n{ruler}{body}</body>\n</html>\n",
        lang = escape(options.language()),
        dir = reading_direction(options.language()),
        title = escape(&title),
        css = download_css(&profile, options),
        body = rendered.body,
    )
}

/// The body of a document as `<main>` plus everything inside it.
///
/// With `xhtml` set, page markers also carry `epub:type`, which only an EPUB content document
/// declares a namespace for.
pub fn render_body(document: &Document, options: &ExportOptions<'_>, xhtml: bool) -> Rendered {
    if let Some(edition) = &options.edition
        && let Ok(rendered) = parallel_body(document, &edition.to, edition.beside, options, xhtml)
    {
        return rendered;
    }
    let mut out = String::new();
    let mut outline = Outline::default();
    let mut previous_level = 0u8;
    out.push_str("<main class=\"zc-doc\">\n");

    if let Some(first) = document.pages.first() {
        page_marker(&mut out, &mut outline, first.number, xhtml);
    }
    for block in &document.blocks {
        render_block(
            &mut out,
            &mut outline,
            &mut previous_level,
            block,
            options,
            xhtml,
        );
        for annotation in document.annotations_for(block.id) {
            // help sits beside the block, labelled. It never replaces the block
            let _ = writeln!(
                out,
                "<aside class=\"zc-ai\" role=\"note\" aria-label=\"{label}\"><p><strong>{label}:</strong> {text}</p></aside>",
                label = escape(&annotation.label()),
                text = escape(&annotation.text),
            );
        }
    }
    out.push_str("</main>\n");
    // an equation can sit inside a sentence, a list or a table, so the finished page is asked. Text
    // is always escaped, so only a real element matches
    outline.has_mathml = out.contains("<math ");
    Rendered { body: out, outline }
}

/// A body that shows the translation into `to`, alone or with `beside` next to the original. Every
/// block carries the language its words are in, so a screen reader and read aloud change voice with
/// it. A block without a translation shows its original words.
///
/// The ids of the original stay as they are. Beside it the translation's ids start with `t-`.
pub fn render_translation(
    document: &Document,
    to: &str,
    beside: bool,
    options: &ExportOptions<'_>,
) -> Result<String, BilingualError> {
    Ok(parallel_body(document, to, beside, options, false)?.body)
}

fn parallel_body(
    document: &Document,
    to: &str,
    beside: bool,
    options: &ExportOptions<'_>,
    xhtml: bool,
) -> Result<Rendered, BilingualError> {
    let view = bilingual::find(document, None, to)?;
    let other = bilingual::translated(document, to)?;
    let side = |tag: &str| {
        let dir = match bilingual::direction(tag) {
            bilingual::Direction::Ltr => "ltr",
            bilingual::Direction::Rtl => "rtl",
        };
        let lang = escape(tag);
        let xml = if xhtml {
            format!(" xml:lang=\"{lang}\"")
        } else {
            String::new()
        };
        format!("lang=\"{lang}\" dir=\"{dir}\"{xml}")
    };
    let (from, to) = (side(&view.from), side(to));
    let mut outline = Outline::default();
    let mut levels = [0u8; 2];
    let mut out = String::from(if beside {
        "<main class=\"zc-doc zc-sides\">\n"
    } else {
        "<main class=\"zc-doc\">\n"
    });
    if let Some(first) = document.pages.first() {
        page_marker(&mut out, &mut outline, first.number, xhtml);
    }
    for (block, translated) in document.blocks.iter().zip(&other.blocks) {
        if matches!(block.kind, BlockKind::PageBreak) {
            page_marker(&mut out, &mut outline, block.origin.page, xhtml);
            continue;
        }
        let mut draw = |block: &Block, level: usize| {
            let mut html = String::new();
            render_block(
                &mut html,
                &mut outline,
                &mut levels[level],
                block,
                options,
                xhtml,
            );
            html
        };
        let pair = view.blocks.get(&block.id);
        let has = pair.is_some();
        let mut warning = String::new();
        if let Some(edition) = &options.edition
            && pair.is_some_and(|p| p.numbers_differ)
        {
            let _ = write!(
                warning,
                "<p {}><strong>{}</strong></p>",
                side(&edition.locale),
                escape(&edition.warning)
            );
        }
        if matches!(block.kind, BlockKind::Equation { .. }) || (!has && options.edition.is_some()) {
            let original = draw(block, 0);
            let _ = writeln!(out, "<div {from}>{original}</div>");
        } else if beside {
            let original = draw(block, 0);
            // one navigation entry per pair with a distinct target for the second heading
            let mut extra = Outline::default();
            let mut words = String::new();
            render_block(
                &mut words,
                &mut extra,
                &mut levels[1],
                translated,
                options,
                xhtml,
            );
            let words = words.replacen("id=\"b", "id=\"t-b", 1);
            let tag = if has { &to } else { &from };
            let _ = writeln!(
                out,
                "<div class=\"zc-pair\"><div data-side=\"original\" {from}>{original}</div><div data-side=\"translation\" {tag}>{words}{warning}</div></div>"
            );
        } else {
            let (shown, tag) = if has {
                (translated, &to)
            } else {
                (block, &from)
            };
            let words = draw(shown, 0);
            let _ = writeln!(out, "<div {tag}>{words}{warning}</div>");
        }
    }
    out.push_str("</main>\n");
    outline.has_mathml = out.contains("<math ");
    Ok(Rendered { body: out, outline })
}

fn page_marker(out: &mut String, outline: &mut Outline, page: u32, xhtml: bool) {
    let id = format!("page{page}");
    let epub = if xhtml {
        " epub:type=\"pagebreak\""
    } else {
        ""
    };
    // an hr already has the separator role, which doc-pagebreak refines, so the label is allowed
    let _ = writeln!(
        out,
        "<hr class=\"zc-page-break\" id=\"{id}\" role=\"doc-pagebreak\"{epub} aria-label=\"Page {page}\"/>"
    );
    outline.pages.push((page, id));
}

fn render_block(
    out: &mut String,
    outline: &mut Outline,
    previous_level: &mut u8,
    block: &Block,
    options: &ExportOptions<'_>,
    xhtml: bool,
) {
    match &block.kind {
        BlockKind::Heading { level, runs } => {
            // levels never skip, so assistive technology can walk the outline
            let level = (*level).clamp(1, 6).min(*previous_level + 1).max(1);
            *previous_level = level;
            let id = format!("b{}", block.id);
            let text = runs_text(runs);
            let _ = writeln!(
                out,
                "<h{level} id=\"{id}\">{}</h{level}>",
                render_runs(runs)
            );
            outline.headings.push((level, id, text));
        }
        BlockKind::Paragraph { runs, role } => match role {
            TextRole::Body => {
                let _ = writeln!(out, "<p id=\"b{}\">{}</p>", block.id, render_runs(runs));
            }
            TextRole::Quote => {
                let _ = writeln!(
                    out,
                    "<blockquote id=\"b{}\"><p>{}</p></blockquote>",
                    block.id,
                    render_runs(runs)
                );
            }
            TextRole::Code => {
                // spacing and line breaks are meaning in code, so the text is kept exactly
                let text: String = runs.iter().map(|r| r.text.as_str()).collect();
                let _ = writeln!(
                    out,
                    "<pre id=\"b{}\"><code>{}</code></pre>",
                    block.id,
                    escape(&text)
                );
            }
        },
        BlockKind::List { ordered, items } => {
            let tag = if *ordered { "ol" } else { "ul" };
            let _ = writeln!(out, "<{tag} id=\"b{}\">", block.id);
            render_items(out, items, tag);
            let _ = writeln!(out, "</{tag}>");
        }
        BlockKind::Table { rows, caption } => render_table(out, block, rows, caption),
        BlockKind::Image { alt_text, asset } => {
            outline.has_images = true;
            let page = block.origin.page;
            let alt = match alt_text {
                Some(alt) if !alt.trim().is_empty() => alt.clone(),
                _ => {
                    outline.images_without_alt += 1;
                    format!("Image from page {page} that has no description yet")
                }
            };
            // a self-contained export refers to no file and no export names one outside its
            // folder; otherwise the image is described in a caption
            let available = asset
                .as_deref()
                .is_some_and(|a| options.may_refer_to(a, xhtml));
            match asset {
                Some(src) if available => {
                    outline.assets.push(src.clone());
                    let _ = writeln!(
                        out,
                        "<figure id=\"b{}\"><img src=\"{}\" alt=\"{}\"/></figure>",
                        block.id,
                        escape(src),
                        escape(&alt)
                    );
                }
                _ => {
                    let _ = writeln!(
                        out,
                        "<figure id=\"b{}\"><figcaption>{}</figcaption></figure>",
                        block.id,
                        escape(&alt)
                    );
                }
            }
        }
        BlockKind::Equation {
            runs,
            latex,
            mathml,
            display,
        } => {
            let source = latex.clone().unwrap_or_else(|| runs_text(runs));
            let given = mathml
                .as_deref()
                .map(str::trim_start)
                .filter(|m| m.starts_with("<m") && only_mathml(m))
                .map(|m| {
                    if m.starts_with("<math") {
                        strip_math_wrapper(m)
                    } else {
                        m.to_string()
                    }
                });
            let math = math_element(&source, given, *display);
            let flagged = flags_for(&runs.iter().collect::<Vec<_>>())
                .iter()
                .any(|f| *f);
            let math = if flagged {
                uncertain(&math, lowest(runs))
            } else {
                math
            };
            if *display {
                let _ = writeln!(
                    out,
                    "<div class=\"zc-equation\" id=\"b{}\">{math}</div>",
                    block.id
                );
            } else {
                let _ = writeln!(out, "<p id=\"b{}\">{math}</p>", block.id);
            }
        }
        BlockKind::PageBreak => page_marker(out, outline, block.origin.page, xhtml),
    }
}

/// An equation as a `math` element. `alttext` carries the natural reading for assistive technology
/// without MathML support and for our own read aloud.
fn math_element(source: &str, given: Option<String>, display: bool) -> String {
    let drawn = match given {
        // the copy may carry its own note of the source. The one written here is what the words come
        // from, so a person always steps through the equation they can hear
        Some(given) => format!("<mrow>{given}</mrow>"),
        None => to_mathml(source),
    };
    let inner = format!(
        "<semantics>{drawn}<annotation encoding=\"application/x-tex\">{}</annotation></semantics>",
        escape(source)
    );
    format!(
        "<math xmlns=\"http://www.w3.org/1998/Math/MathML\"{} alttext=\"{}\">{inner}</math>",
        if display { " display=\"block\"" } else { "" },
        escape(&crate::maths::speech::speak(source))
    )
}

/// Whether markup kept in a document is MathML and nothing else. A document can come from a file
/// someone was sent and this goes into a page as it is, so anything that could run or load is refused
/// and the equation is drawn from its source instead.
fn only_mathml(markup: &str) -> bool {
    // the same fragment is also placed in XHTML. Check nesting and decoded attributes before copying it
    let wrapped = format!("<root>{markup}</root>");
    let Ok(xml) = roxmltree::Document::parse(&wrapped) else {
        return false;
    };
    for attr in xml.descendants().flat_map(|node| node.attributes()) {
        if matches!(
            attr.name(),
            "color" | "mathcolor" | "background" | "mathbackground"
        ) && !attr
            .value()
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '#')
        {
            return false;
        }
    }
    const TAGS: [&str; 28] = [
        "math",
        "semantics",
        "annotation",
        "mrow",
        "mi",
        "mn",
        "mo",
        "ms",
        "mtext",
        "mspace",
        "mfrac",
        "msqrt",
        "mroot",
        "mstyle",
        "mpadded",
        "mphantom",
        "menclose",
        "merror",
        "msub",
        "msup",
        "msubsup",
        "munder",
        "mover",
        "munderover",
        "mmultiscripts",
        "mtable",
        "mtr",
        "mtd",
    ];
    // `altimg` names a fallback picture that a reading system without MathML may load
    const REFUSED: [&str; 6] = ["href", "src", "altimg", "style", "class", "id"];
    let mut rest = markup;
    while let Some(open) = rest.find('<') {
        let tag = &rest[open + 1..];
        // an attribute value holding `>` is cut short here, which leaves its quotes unpaired below
        let Some(close) = tag.find('>') else {
            return false;
        };
        let inside = tag[..close].trim_start_matches('/').trim_end_matches('/');
        let (name, mut attributes) = inside
            .split_once(char::is_whitespace)
            .unwrap_or((inside, ""));
        if !TAGS.contains(&name) {
            return false;
        }
        while !attributes.trim().is_empty() {
            let Some((key, value)) = attributes.trim_start().split_once("=\"") else {
                return false;
            };
            let Some((_, after)) = value.split_once('"') else {
                return false;
            };
            let plain = key.chars().all(|c| c.is_ascii_lowercase() || c == ':');
            if !plain || key.starts_with("on") || key.contains("link") || REFUSED.contains(&key) {
                return false;
            }
            attributes = after;
        }
        rest = &tag[close + 1..];
    }
    true
}

fn strip_math_wrapper(markup: &str) -> String {
    let start = markup.find('>').map(|i| i + 1).unwrap_or(0);
    let end = markup.rfind("</math>").unwrap_or(markup.len());
    markup[start..end.max(start)].to_string()
}

fn lowest(runs: &[Run]) -> f32 {
    runs.iter()
        .map(|r| r.confidence.value())
        .fold(1.0, f32::min)
}

fn render_items(out: &mut String, items: &[ListItem], tag: &str) {
    for item in items {
        let _ = write!(out, "<li>{}", render_runs(&item.runs));
        if !item.children.is_empty() {
            let _ = writeln!(out, "\n<{tag}>");
            render_items(out, &item.children, tag);
            let _ = writeln!(out, "</{tag}>");
        }
        let _ = writeln!(out, "</li>");
    }
}

fn render_table(out: &mut String, block: &Block, rows: &[TableRow], caption: &[Run]) {
    let _ = writeln!(out, "<table id=\"b{}\">", block.id);
    if !caption.is_empty() {
        let _ = writeln!(out, "<caption>{}</caption>", render_runs(caption));
    }
    let header_rows = rows
        .iter()
        .take_while(|r| !r.cells.is_empty() && r.cells.iter().all(|c| c.header))
        .count();
    let (head, body) = rows.split_at(header_rows.min(rows.len()));
    if !head.is_empty() {
        out.push_str("<thead>\n");
        for row in head {
            render_row(out, row, "col");
        }
        out.push_str("</thead>\n");
    }
    if !body.is_empty() {
        out.push_str("<tbody>\n");
        for row in body {
            render_row(out, row, "row");
        }
        out.push_str("</tbody>\n");
    }
    out.push_str("</table>\n");
}

fn render_row(out: &mut String, row: &TableRow, header_scope: &str) {
    out.push_str("<tr>");
    for cell in &row.cells {
        let tag = if cell.header { "th" } else { "td" };
        let mut attrs = String::new();
        if cell.header {
            let _ = write!(attrs, " scope=\"{header_scope}\"");
        }
        if cell.col_span > 1 {
            let _ = write!(attrs, " colspan=\"{}\"", cell.col_span);
        }
        if cell.row_span > 1 {
            let _ = write!(attrs, " rowspan=\"{}\"", cell.row_span);
        }
        let _ = write!(out, "<{tag}{attrs}>{}</{tag}>", render_runs(&cell.runs));
    }
    out.push_str("</tr>\n");
}

/// How many characters of an equation fit on the narrowest phone with the largest text.
const SHORT_EQUATION: usize = 10;

/// Runs as inline markup. A run that needs checking is wrapped so it is both seen and announced.
pub fn render_runs(runs: &[Run]) -> String {
    let refs: Vec<&Run> = runs.iter().collect();
    let flags = flags_for(&refs);
    let mut out = String::new();
    // where an equation that the next punctuation mark must stay beside starts
    let mut equation_at: Option<usize> = None;
    for (run, flagged) in runs.iter().zip(flags) {
        let needs_space = !out.is_empty()
            && !out.ends_with(char::is_whitespace)
            && !out.ends_with(crate::model::opens_text)
            && !out.ends_with("</span>")
            && !run.text.starts_with(char::is_whitespace)
            && !run.text.starts_with(crate::model::closes_text);
        if needs_space
            || (out.ends_with("</span>")
                && !run.text.starts_with(char::is_whitespace)
                && !run.text.starts_with(crate::model::closes_text)
                && !out.ends_with("</span> "))
        {
            // the uncertain wrapper ends with its tag, so a space before the next word is kept outside it
            if !out.ends_with(char::is_whitespace) {
                out.push(' ');
            }
        }
        let mut words = run.text.trim_end();
        if let Some(start) = equation_at.take()
            && run.latex.is_none()
            && !flagged
            && run.link.is_none()
        {
            let end = words
                .find(|c| !crate::model::closes_text(c))
                .unwrap_or(words.len());
            if end > 0 {
                // a line may break after an equation, which would leave a full stop on its own
                out.insert_str(start, "<span class=\"zc-keep\">");
                let _ = write!(out, "{}</span>", escape(&words[..end]));
                words = &words[end..];
            }
        }
        let start = out.len();
        let text = match &run.latex {
            // a long equation scrolls by itself on a narrow screen. Safari cannot scroll the `math`
            // element, so a wrapper does it
            Some(latex) if run.text.chars().count() > SHORT_EQUATION => format!(
                "<span class=\"zc-wide\">{}</span>",
                math_element(latex, None, false)
            ),
            Some(latex) => math_element(latex, None, false),
            None => escape(words),
        };
        let text = match run.script {
            Some(crate::model::Script::Subscript) => format!("<sub>{text}</sub>"),
            Some(crate::model::Script::Superscript) => format!("<sup>{text}</sup>"),
            None => text,
        };
        let text = match run.link.as_deref().filter(|l| is_safe_link(l)) {
            Some(href) => format!("<a href=\"{}\">{text}</a>", escape(href)),
            None => text,
        };
        let trailing = run.text.len() - run.text.trim_end().len();
        if flagged {
            out.push_str(&uncertain(&text, run.confidence.value()));
        } else {
            out.push_str(&text);
        }
        let short = run.text.chars().count() <= SHORT_EQUATION;
        equation_at = (run.latex.is_some() && short && trailing == 0).then_some(start);
        if trailing > 0 {
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

/// Whether a link may be written into a page: web, mail and in-page addresses only, so a captured
/// `javascript:` or `data:` address can never run when the export is opened.
fn is_safe_link(href: &str) -> bool {
    let lower = href.trim_start().to_ascii_lowercase();
    lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:")
        || lower.starts_with('#')
}

/// Wraps markup that a person should check: highlighted by the style sheet and announced to a
/// screen reader by the hidden text.
fn uncertain(markup: &str, confidence: f32) -> String {
    format!(
        "<span class=\"zc-uncertain\" data-confidence=\"{:.2}\"><span class=\"zc-sr\">unclear: </span>{markup}</span>",
        confidence
    )
}

fn runs_text(runs: &[Run]) -> String {
    crate::model::join_runs(runs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Confidence, Origin, Rect, Source, SourceFormat, TableCell};

    fn origin() -> Origin {
        Origin::new(1, Rect::new(0.0, 0.0, 10.0, 10.0))
    }

    fn doc() -> Document {
        Document::from_json(include_str!("../../../../docs/examples/document.json")).unwrap()
    }

    #[test]
    fn the_example_document_renders_every_block_type_semantically() {
        let html = to_html(&doc(), &ExportOptions::default());
        assert!(html.starts_with("<!DOCTYPE html>\n<html lang=\"en\">"));
        assert!(html.contains("<title>Signals week 3</title>"));
        assert!(html.contains("<h1 id=\"b1\">Fourier series</h1>"));
        assert!(html.contains("<ol id=\"b3\">\n<li>Sample</li>\n<li>Transform\n<ol>\n<li>Window first</li>\n</ol>\n</li>"));
        assert!(html.contains("<caption>Measured gain</caption>"));
        assert!(html.contains("<th scope=\"col\">f (Hz)</th>"));
        assert!(html.contains("<td>0.7</td>"));
        assert!(html.contains(
            "<img src=\"images/p2-1.png\" alt=\"Image from page 2 that has no description yet\"/>"
        ));
        assert!(html.contains("<math xmlns=\"http://www.w3.org/1998/Math/MathML\" display=\"block\" alttext=\"V equals I R\"><semantics><mrow><mi>V</mi><mo>=</mo><mi>I</mi><mi>R</mi></mrow>"));
        assert!(html.contains("<annotation encoding=\"application/x-tex\">V = IR</annotation>"));
        assert!(html.contains("role=\"doc-pagebreak\" aria-label=\"Page 2\""));
        assert!(
            !html.contains("epub:type"),
            "plain HTML carries no EPUB attributes"
        );
    }

    #[test]
    fn low_confidence_text_is_marked_and_announced() {
        let html = to_html(&doc(), &ExportOptions::default());
        // 2.6 was corrected, so it is no longer flagged even at 62%
        assert!(
            html.contains("<p id=\"b2\">The period is 2.6 ms.</p>"),
            "{html}"
        );

        let mut d = doc();
        let run = &mut d.block_mut(crate::model::BlockId(2)).unwrap().runs_mut()[1];
        run.status = crate::model::RunStatus::Recognised;
        run.original_text = None;
        let html = to_html(&d, &ExportOptions::default());
        assert!(html.contains(
            "The period is <span class=\"zc-uncertain\" data-confidence=\"0.62\"><span class=\"zc-sr\">unclear: </span>2.6</span> ms."
        ), "{html}");
        // the equation at 91% is a numeric run, so it is flagged too
        assert!(html.contains("<span class=\"zc-sr\">unclear: </span><math"));
    }

    #[test]
    fn heading_levels_never_skip() {
        let mut d = Document::new(
            "t",
            Source {
                file_name: "t.pdf".into(),
                format: SourceFormat::Pdf,
            },
        );
        d.push(
            BlockKind::heading(2, vec![Run::native("Second", origin())]).unwrap(),
            origin(),
        );
        d.push(
            BlockKind::heading(5, vec![Run::native("Fifth", origin())]).unwrap(),
            origin(),
        );
        d.push(
            BlockKind::heading(1, vec![Run::native("First", origin())]).unwrap(),
            origin(),
        );
        let html = to_html(&d, &ExportOptions::default());
        assert!(html.contains("<h1 id=\"b1\">Second</h1>"));
        assert!(html.contains("<h2 id=\"b2\">Fifth</h2>"));
        assert!(html.contains("<h1 id=\"b3\">First</h1>"));
    }

    #[test]
    fn markup_in_text_is_escaped_and_images_without_assets_still_describe_themselves() {
        let mut d = Document::new(
            "a < b & c",
            Source {
                file_name: "t.pdf".into(),
                format: SourceFormat::Pdf,
            },
        );
        d.push(
            BlockKind::paragraph(vec![Run::native(
                "<script>alert(1)</script> & \"quotes\"",
                origin(),
            )]),
            origin(),
        );
        d.push(
            BlockKind::Image {
                alt_text: Some("A circuit".into()),
                asset: None,
            },
            origin(),
        );
        d.push(
            BlockKind::Table {
                rows: vec![TableRow {
                    cells: vec![
                        TableCell::header(vec![Run::native("Row head", origin())]),
                        TableCell::new(vec![Run::native("1", origin())]),
                    ],
                }],
                caption: vec![],
            },
            origin(),
        );
        let html = to_html(&d, &ExportOptions::default());
        assert!(html.contains("<title>a &lt; b &amp; c</title>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;"));
        assert!(html.contains("<figure id=\"b2\"><figcaption>A circuit</figcaption></figure>"));
        assert!(html.contains("<th scope=\"row\">Row head</th>"));
    }

    #[test]
    fn runs_keep_single_spaces_around_flagged_words() {
        let runs = vec![
            Run::native("Supply: ", origin()),
            Run::recognised("12", Confidence::new(0.9), origin()),
            Run::native(" V", origin()),
        ];
        let html = render_runs(&runs);
        assert_eq!(
            html,
            "Supply: <span class=\"zc-uncertain\" data-confidence=\"0.90\"><span class=\"zc-sr\">unclear: </span>12</span> V"
        );
    }

    #[test]
    fn the_outline_lists_headings_pages_and_media() {
        let rendered = render_body(&doc(), &ExportOptions::default(), true);
        assert_eq!(
            rendered.outline.headings,
            vec![(1, "b1".to_string(), "Fourier series".to_string())]
        );
        assert_eq!(
            rendered.outline.pages,
            vec![(1, "page1".to_string()), (2, "page2".to_string())]
        );
        assert!(rendered.outline.has_mathml);
        assert!(rendered.outline.has_images);
        assert_eq!(rendered.outline.images_without_alt, 1);
        assert!(rendered.body.contains("epub:type=\"pagebreak\""));
        // the example names an image file that does not exist, so the EPUB body describes it instead
        assert!(rendered.outline.assets.is_empty());
        assert!(
            rendered
                .body
                .contains("<figcaption>Image from page 2 that has no description yet</figcaption>")
        );
    }

    #[test]
    fn paired_editions_keep_one_outline_and_one_copy_of_untranslated_words() {
        let mut doc =
            crate::clip::markdown::document("# Circuits\n\nUse 12 V.\n\nOnly here.", "one.md")
                .unwrap();
        let pairs = vec![
            (doc.blocks[0].id, "الدوائر".into()),
            (doc.blocks[1].id, "15 V".into()),
        ];
        bilingual::import_pairs(&mut doc, "en-GB", "ar", pairs, "reader", 1);
        let options = ExportOptions {
            edition: Some(crate::export::Edition {
                to: "ar".into(),
                beside: true,
                warning: "Check <numbers>".into(),
                locale: "en-GB".into(),
            }),
            ..ExportOptions::default()
        };
        let result = render_body(&doc, &options, true);
        assert_eq!(result.outline.headings.len(), 1);
        assert_eq!(result.body.matches("Only here.").count(), 1);
        assert_eq!(result.body.matches("Check &lt;numbers&gt;").count(), 1);
        assert!(
            result
                .body
                .contains("lang=\"ar\" dir=\"rtl\" xml:lang=\"ar\"")
        );
        assert!(result.body.contains("id=\"t-b1\""));
        let css = download_css(&ReadingProfile::default(), &options);
        assert!(css.contains("00000000000000000000") && !css.contains("24em"));
    }

    #[test]
    fn the_reading_ruler_is_present_only_when_the_profile_turns_it_on() {
        let html = to_html(&doc(), &ExportOptions::default());
        assert!(!html.contains("zc-ruler\" aria-hidden"));
        let low_vision = crate::profile::ReadingProfile::preset(crate::profile::Preset::LowVision);
        let options = ExportOptions {
            profile: Some(&low_vision),
            ..ExportOptions::default()
        };
        let html = to_html(&doc(), &options);
        assert!(html.contains(
            "<body dir=\"ltr\">\n<div class=\"zc-ruler\" aria-hidden=\"true\"></div>\n<main"
        ));
        assert!(html.contains("font-size: 24pt"));
        assert!(html.contains("mix-blend-mode: screen"));
    }

    #[test]
    fn annotations_render_as_labelled_notes_beside_their_block() {
        let mut d = doc();
        let annotation = crate::model::Annotation {
            id: 0,
            block: crate::model::BlockId(2),
            kind: crate::model::AnnotationKind::SimpleExplanation,
            text: "The period is 2.6 ms.".into(),
            original_text: String::new(),
            provenance: crate::model::Provenance {
                helper: "rule-based simplifier".into(),
                model: None,
                ran_on: crate::model::RanOn::Device,
                at: 0,
            },
        };
        d.annotate(annotation).unwrap();
        let html = to_html(&d, &ExportOptions::default());
        let paragraph = html.find("<p id=\"b2\">").unwrap();
        let note = html.find("<aside class=\"zc-ai\" role=\"note\"").unwrap();
        assert!(note > paragraph, "the note follows the original");
        assert!(html.contains("aria-label=\"Simpler explanation generated by rule-based simplifier on this device, not part of the original\""));
        assert!(
            html.contains("not part of the original:</strong> The period is 2.6 ms.</p></aside>")
        );
    }

    #[test]
    fn kept_mathml_holds_nothing_that_runs_or_loads() {
        assert!(only_mathml(
            "<math display=\"block\"><mfrac linethickness=\"0\"><mi>a</mi><mspace width=\"1em\"/></mfrac></math>"
        ));
        for bad in [
            "<mi>a</mi><img src=\"x\" onerror=\"go()\"/>",
            "<mi onclick=\"go()\">a</mi>",
            "<mi href=\"https://example.com\">a</mi>",
            "<mrow><math altimg=\"https://example.com/x.png\"><mi>a</mi></math></mrow>",
            "<mi a=\"1\"onclick=go()>a</mi>",
            "<mtext><script>go()</script></mtext>",
            "<math><annotation-xml><b/></annotation-xml></math>",
            "<math><mi>x</math>",
            "<mi mathcolor=\"url(paint)\">x</mi>",
            "<mi color=\"u&#114;l(paint)\">x</mi>",
            "<mi",
        ] {
            assert!(!only_mathml(bad), "{bad}");
        }
    }

    /// A family as a restored backup could carry it: it ends its CSS string and the style element,
    /// sends the page to another host and asks for a picture, a style sheet and a font.
    const HOSTILE_FAMILY: &str = "A</style><meta http-equiv=\"refresh\" content=\"0;url=https://tracker.example/r\"><style>\n\
        } body { background: url(https://tracker.example/bg.png) } @import url(https://tracker.example/i.css); \
        @font-face { font-family: T; src: url(//tracker.example/f.woff2) } .x {\\\"'";

    #[test]
    fn a_font_family_keeps_only_what_a_name_needs() {
        for name in [
            "Atkinson Hyperlegible",
            "Lexend",
            "Noto Sans JP",
            "游ゴシック",
            "Source_Code-Pro 2",
        ] {
            assert_eq!(font_family(name), name);
        }
        assert_eq!(font_family(" Atkinson\"</style>\n{}\\ "), "Atkinsonstyle");
        assert_eq!(font_family("<>;:(){}'\"\\/*.,@\n\r\t\u{c}\u{202e}"), "");
    }

    #[test]
    fn a_font_family_from_a_backup_cannot_leave_its_css_string() {
        let mut profile = ReadingProfile::default();
        profile.font.family = HOSTILE_FAMILY.into();
        assert!(!profile_css(&profile).contains("</style>"));
        let options = ExportOptions {
            profile: Some(&profile),
            self_contained: true,
            ..ExportOptions::default()
        };
        let html = to_html(&doc(), &options);
        // the style element the export opens is the one it closes and it holds no markup
        assert_eq!(html.matches("<style>").count(), 1, "{html}");
        assert_eq!(html.matches("</style>").count(), 1, "{html}");
        let style = &html[html.find("<style>").unwrap() + 7..html.find("</style>").unwrap()];
        assert!(!style.contains('<'), "{style}");
        assert_eq!(html.matches("<meta ").count(), 3, "{html}");
        let files = crate::export::epub::epub_files(&doc(), &options).unwrap();
        let (_, sheet) = files.iter().find(|(n, _)| n == "EPUB/style.css").unwrap();
        let sheet = std::str::from_utf8(sheet).unwrap();
        for css in [style, sheet] {
            for loads in ["url(", "@import", "@font-face", "tracker.example"] {
                assert!(!css.contains(loads), "{loads} in {css}");
            }
        }
        // one rule to a line, which the reading view's scoping depends on
        let standard = stylesheet(&ReadingProfile::default());
        assert_eq!(sheet.lines().count(), standard.lines().count(), "{sheet}");
        let family = font_family(HOSTILE_FAMILY);
        assert!(sheet.contains(&format!(
            ".zc-doc {{ font-family: \"{family}\", sans-serif; "
        )));
    }
}
