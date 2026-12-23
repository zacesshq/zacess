use super::{
    archive, chart,
    diagram::Diagrams,
    escape, math,
    xml::{Parts, attr, parse, relations, resolve},
};
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Write},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub struct Package {
    html: String,
    images: Vec<Vec<u8>>,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
impl Package {
    pub fn html(&self) -> String {
        self.html.clone()
    }
    pub fn image(&mut self) -> Option<Vec<u8>> {
        self.images.pop()
    }
}

/// The heading level of each Word paragraph style that is a heading, from the outline level the style
/// or the one it is based on sets. Names are no guide, because Word translates them.
fn heading_styles(xml: &str) -> Result<HashMap<String, u8>, String> {
    let doc = parse(xml)?;
    let mut levels = HashMap::new();
    let mut based = HashMap::new();
    for style in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "style" && attr(*n, "type") == Some("paragraph"))
    {
        let Some(id) = attr(style, "styleId") else {
            continue;
        };
        // only the style's own settings are read: searching all it holds cost the square of the
        // count when a crafted file nests styles inside styles
        fn child<'a, 'i>(
            of: roxmltree::Node<'a, 'i>,
            name: &str,
        ) -> Option<roxmltree::Node<'a, 'i>> {
            of.children().find(|n| n.tag_name().name() == name)
        }
        fn value<'a>(of: roxmltree::Node<'a, '_>, name: &str) -> Option<&'a str> {
            child(of, name).and_then(|n| attr(n, "val"))
        }
        let outline = child(style, "pPr").and_then(|settings| value(settings, "outlineLvl"));
        if let Some(level) = outline.and_then(|v| v.parse::<u8>().ok()) {
            levels.insert(id.to_string(), level);
        } else if let Some(parent) = value(style, "basedOn") {
            based.insert(id.to_string(), parent.to_string());
        }
    }
    let found = based.keys().filter_map(|id| {
        // a style based on itself through others is broken, so the search gives up after a few steps
        let mut at = id;
        for _ in 0..8 {
            at = based.get(at)?;
            if let Some(level) = levels.get(at) {
                return Some((id.clone(), *level));
            }
        }
        None
    });
    let inherited: Vec<_> = found.collect();
    levels.extend(inherited);
    // the tenth level is how Word says body text
    levels.retain(|_, level| *level < 9);
    levels
        .values_mut()
        .for_each(|level| *level = (*level + 1).min(6));
    Ok(levels)
}

fn open_document_heading(p: roxmltree::Node<'_, '_>) -> Option<u8> {
    if p.tag_name().name() == "h" {
        let level = attr(p, "outline-level").and_then(|s| s.parse::<u8>().ok());
        return Some(level.unwrap_or(1).clamp(1, 6));
    }
    // a slide title belongs to its frame. Nested lists and subtitles stay out of the outline
    let text_box = p
        .parent_element()
        .filter(|n| n.tag_name().name() == "text-box")?;
    let frame = text_box
        .parent_element()
        .filter(|n| n.tag_name().name() == "frame")?;
    (attr(frame, "class") == Some("title")).then_some(1)
}

/// The heading level of a Word paragraph, by its own outline level or by its style.
fn word_heading(p: roxmltree::Node<'_, '_>, styles: &HashMap<String, u8>) -> Option<u8> {
    let settings = p.children().find(|n| n.tag_name().name() == "pPr")?;
    let value = |name: &str| {
        settings
            .children()
            .find(|n| n.tag_name().name() == name)
            .and_then(|n| attr(n, "val"))
    };
    match value("outlineLvl").and_then(|v| v.parse::<u8>().ok()) {
        Some(level) => (level < 9).then_some((level + 1).min(6)),
        None => styles.get(value("pStyle")?).copied(),
    }
}

/// Where each node of a part sits, found in one pass over the part. Asking a node's ancestors and
/// then a shape's descendants for every paragraph cost the square of the part's size, so one
/// shape holding many paragraphs took hours.
struct Places {
    /// The nearest enclosing shape of each node, by node id.
    shape: Vec<Option<roxmltree::NodeId>>,
    /// Whether a shape holds a title placeholder anywhere inside it, by node id.
    title: Vec<bool>,
    /// Whether a node sits inside a chart, by node id.
    chart: Vec<bool>,
    /// Whether a node sits inside an equation that a paragraph writes whole, by node id.
    written: Vec<bool>,
}

/// Whether a node is a paragraph or a heading, which are read one at a time.
fn is_paragraph(n: roxmltree::Node<'_, '_>) -> bool {
    n.is_element() && matches!(n.tag_name().name(), "h" | "p")
}

impl Places {
    fn new(doc: &roxmltree::Document<'_>) -> Self {
        let size = doc.descendants().count();
        let mut shape = vec![None; size];
        let mut title = vec![false; size];
        let mut chart = vec![false; size];
        let mut paragraph = vec![false; size];
        let mut written = vec![false; size];
        // a parent always comes before its children in document order
        for n in doc.descendants() {
            let Some(parent) = n.parent() else { continue };
            let (at, up) = (n.id().get_usize(), parent.id().get_usize());
            shape[at] = if parent.tag_name().name() == "sp" {
                Some(parent.id())
            } else {
                shape[up]
            };
            chart[at] = chart[up] || parent.tag_name().name() == "chart";
            paragraph[at] = paragraph[up] || is_paragraph(parent);
            written[at] = written[up] || (paragraph[up] && math::is_equation(parent));
        }
        for n in doc.descendants().filter(|n| {
            n.tag_name().name() == "ph" && matches!(n.attribute("type"), Some("title" | "ctrTitle"))
        }) {
            // every shape around a title placeholder is a title shape. Once a marked shape is
            // reached the ones around it are marked already, so each shape is visited once
            let mut at = shape[n.id().get_usize()];
            while let Some(id) = at {
                let id = id.get_usize();
                if std::mem::replace(&mut title[id], true) {
                    break;
                }
                at = shape[id];
            }
        }
        Places {
            shape,
            title,
            chart,
            written,
        }
    }

    fn in_title(&self, n: roxmltree::Node<'_, '_>) -> bool {
        self.shape[n.id().get_usize()].is_some_and(|shape| self.title[shape.get_usize()])
    }

    fn in_chart(&self, n: roxmltree::Node<'_, '_>) -> bool {
        self.chart[n.id().get_usize()]
    }

    fn in_written_equation(&self, n: roxmltree::Node<'_, '_>) -> bool {
        self.written[n.id().get_usize()]
    }
}

/// The HTML for something a part keeps elsewhere in the package, given the node that points at it.
type Object<'o> = dyn FnMut(roxmltree::Node<'_, '_>) -> Result<String, String> + 'o;

/// The paragraphs of a part. `headings` holds the heading styles of a Word file. `object` gives the
/// HTML for something stored outside it: an embedded object inside a paragraph or a diagram in the
/// place it stands.
fn text(
    xml: &str,
    ppt: bool,
    headings: &HashMap<String, u8>,
    object: &mut Object<'_>,
) -> Result<String, String> {
    paragraphs(&parse(xml)?, ppt, headings, object)
}

/// The paragraphs of a part that is already parsed.
fn paragraphs(
    doc: &roxmltree::Document<'_>,
    ppt: bool,
    headings: &HashMap<String, u8>,
    object: &mut Object<'_>,
) -> Result<String, String> {
    let mut out = String::new();
    let places = Places::new(doc);
    let mut stack = Vec::new();
    for p in doc
        .descendants()
        .filter(|n| n.is_element() && matches!(n.tag_name().name(), "h" | "p" | "relIds"))
    {
        if !ppt && places.in_chart(p) {
            continue;
        }
        // a diagram follows the paragraph that holds it. On a slide it stands among the shapes
        if p.tag_name().name() == "relIds" {
            out.push_str(&object(p)?);
            continue;
        }
        let level = if !ppt {
            open_document_heading(p)
        } else if places.in_title(p) {
            Some(1)
        } else {
            word_heading(p, headings)
        };
        let tag = level.map_or("p".into(), |level| format!("h{level}"));
        let mut value = String::new();
        // a paragraph inside this one, such as a text box or a note, is read on its own and an
        // equation is written whole, so the walk enters neither. Each node is then read once,
        // where reading every descendant cost the square of the depth when paragraphs nest
        stack.extend(p.children().rev());
        while let Some(n) = stack.pop() {
            if math::is_equation(n) {
                // the equations inside one that a paragraph writes come out with it, so a
                // paragraph sitting inside that one does not write them again
                if !places.in_written_equation(n) {
                    value.push_str(&math::equations(n));
                }
                continue;
            }
            if is_paragraph(n) {
                continue;
            }
            if n.tag_name().name() == "object" {
                value.push_str(&object(n)?);
            } else if n.is_text()
                && (!ppt
                    || n.parent()
                        .is_some_and(|parent| parent.tag_name().name() == "t"))
            {
                value.push_str(&escape(n.text().unwrap_or_default()));
            } else if matches!(n.tag_name().name(), "s" | "br" | "tab" | "line-break") {
                value.push(' ')
            }
            stack.extend(n.children().rev());
        }
        if !value.trim().is_empty() {
            out.push_str(&format!("<{tag}>{value}</{tag}>"))
        }
    }
    Ok(out)
}

/// An OpenDocument equation, which is a small MathML document of its own.
fn formula(parts: &mut Parts<'_>, target: &str) -> Result<String, String> {
    let Some(path) = resolve("content.xml", target).map(|p| format!("{p}/content.xml")) else {
        return Ok(String::new());
    };
    if parts.zip.index_for_name(&path).is_none() {
        return Ok(String::new());
    }
    let xml = parts.xml(&path)?;
    let doc = parse(&xml)?;
    let root = doc.root_element();
    if root.tag_name().name() != "math" {
        return Ok(String::new());
    }
    // the file calls every equation a display one, even in the middle of a sentence, so only the
    // content is kept and the paragraph decides. Only the core's inert HTML reader sees it
    let inner = root.children().map(|n| &xml[n.range()]);
    Ok(format!("<math>{}</math>", inner.collect::<String>()))
}

/// The relationships of a part. They are empty when it has no relationship part.
fn links(parts: &mut Parts<'_>, path: &str) -> Result<HashMap<String, String>, String> {
    let (dir, name) = path.rsplit_once('/').ok_or("missing part path")?;
    let links = format!("{dir}/_rels/{name}.rels");
    if parts.zip.index_for_name(&links).is_none() {
        return Ok(HashMap::new());
    }
    relations(&parts.xml(&links)?, path)
}

fn embedded_pictures(
    xml: &str,
    targets: &HashMap<String, String>,
    media: &mut Vec<String>,
) -> Result<(), String> {
    // repeated logos can reference the same picture thousands of times
    let mut seen = HashSet::new();
    for node in parse(xml)?.descendants() {
        // a file carried over from an older Word keeps its pictures as VML
        let id = match node.tag_name().name() {
            "blip" => attr(node, "embed"),
            "imagedata" => attr(node, "id"),
            _ => None,
        };
        if let Some(path) = id.and_then(|id| targets.get(id))
            && seen.insert(path)
        {
            media.push(path.clone());
        }
    }
    Ok(())
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn read_package(bytes: &[u8], ext: &str) -> Result<Package, String> {
    let mut parts = Parts {
        zip: archive(bytes)?,
        left: 128 * 1024 * 1024,
    };
    let mut html = String::new();
    let mut media = Vec::new();
    match ext {
        "docx" => {
            let xml = parts.xml("word/document.xml")?;
            let styles = if parts.zip.index_for_name("word/styles.xml").is_some() {
                heading_styles(&parts.xml("word/styles.xml")?)?
            } else {
                HashMap::new()
            };
            let targets = links(&mut parts, "word/document.xml")?;
            embedded_pictures(&xml, &targets, &mut media)?;
            let mut diagrams = Diagrams::default();
            html = text(&xml, true, &styles, &mut |n| {
                diagrams.read(&mut parts, &targets, n)
            })?;
            chart::linked(
                &mut parts,
                "word/document.xml",
                &xml,
                &mut |_| vec![],
                &mut html,
            )?;
        }
        "pptx" => {
            let base = "ppt/presentation.xml";
            let order = parts.xml(base)?;
            let rels = relations(&parts.xml("ppt/_rels/presentation.xml.rels")?, base)?;
            // one for the deck, since slides may share a data model
            let mut diagrams = Diagrams::default();
            for slide in parse(&order)?
                .descendants()
                .filter(|n| n.tag_name().name() == "sldId")
            {
                let id = slide
                    .attributes()
                    .find(|a| a.name() == "id" && a.namespace().is_some())
                    .ok_or("missing slide id")?;
                let path = rels.get(id.value()).ok_or("missing slide")?;
                let xml = parts.xml(path)?;
                let targets = links(&mut parts, path)?;
                html.push_str(&text(&xml, true, &HashMap::new(), &mut |n| {
                    diagrams.read(&mut parts, &targets, n)
                })?);
                chart::linked(&mut parts, path, &xml, &mut |_| vec![], &mut html)?;
                embedded_pictures(&xml, &targets, &mut media)?;
            }
        }
        "odt" | "odp" => {
            let xml = parts.xml("content.xml")?;
            html = text(&xml, false, &HashMap::new(), &mut |n| match attr(n, "href")
                .filter(|_| n.tag_name().name() == "object")
            {
                Some(target) => formula(&mut parts, target),
                None => Ok(String::new()),
            })?;
            chart::open_document(&mut parts, &xml, &mut |_| vec![], &mut html)?;
            for n in parse(&xml)?
                .descendants()
                .filter(|n| n.tag_name().name() == "image")
            {
                if let Some(path) = attr(n, "href").and_then(|s| resolve("content.xml", s)) {
                    media.push(path)
                }
            }
        }
        "epub" => {
            let container = parts.xml("META-INF/container.xml")?;
            let doc = parse(&container)?;
            let opf = doc
                .descendants()
                .find_map(|n| n.attribute("full-path"))
                .ok_or("missing book")?;
            let book = parts.xml(opf)?;
            let doc = parse(&book)?;
            let manifest: HashMap<_, _> = doc
                .descendants()
                .filter(|n| n.tag_name().name() == "item")
                .filter_map(|n| Some((n.attribute("id")?, resolve(opf, n.attribute("href")?)?)))
                .collect();
            for id in doc
                .descendants()
                .filter(|n| n.tag_name().name() == "itemref")
                .filter_map(|n| n.attribute("idref"))
            {
                let path = manifest.get(id).ok_or("missing chapter")?;
                let chapter = parts.xml(path)?;
                // only the core's inert HTML reader sees book markup
                html.push_str(&chapter);
                html.push('\n');
            }
        }
        _ => return Err("unknown package".into()),
    }
    let mut seen = HashSet::new();
    let mut images = Vec::new();
    for path in media {
        if seen.insert(path.clone())
            && let Ok(bytes) = parts.bytes(&path)
        {
            images.push(bytes)
        }
    }
    images.reverse();
    Ok(Package { html, images })
}

// the Word format already has a rich text reader in the browser, so only append the charts
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn word_charts(bytes: &[u8]) -> Result<String, String> {
    let mut parts = Parts {
        zip: archive(bytes)?,
        left: 128 * 1024 * 1024,
    };
    let mut html = String::new();
    let xml = parts.xml("word/document.xml")?;
    chart::linked(
        &mut parts,
        "word/document.xml",
        &xml,
        &mut |_| vec![],
        &mut html,
    )?;
    Ok(html)
}

/// The diagrams of a Word file in the order they stand, for the rich text reader in the browser,
/// which does not read them.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn word_diagrams(bytes: &[u8]) -> Result<String, String> {
    let mut parts = Parts {
        zip: archive(bytes)?,
        left: 128 * 1024 * 1024,
    };
    let xml = parts.xml("word/document.xml")?;
    let targets = links(&mut parts, "word/document.xml")?;
    let mut html = String::new();
    let mut diagrams = Diagrams::default();
    for n in parse(&xml)?
        .descendants()
        .filter(|n| n.tag_name().name() == "relIds")
    {
        html.push_str(&diagrams.read(&mut parts, &targets, n)?);
    }
    Ok(html)
}

/// A Word file whose equations are swapped for short marks. The rich text reader in the browser
/// drops equations, but it carries text through, so each mark shows where one belongs.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub struct WordMaths {
    docx: Vec<u8>,
    equations: Vec<String>,
}

// private use characters that no font gives a meaning to, so a document does not hold them
const MARK_START: char = '\u{f8f0}';
const MARK_END: char = '\u{f8f1}';

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
impl WordMaths {
    /// The file to read in place of the original.
    pub fn docx(&self) -> Vec<u8> {
        self.docx.clone()
    }

    /// The HTML made from that file with every mark swapped for its equation.
    pub fn place(&self, html: &str) -> String {
        let mut out = String::with_capacity(html.len());
        let mut rest = html;
        while let Some(at) = rest.find(MARK_START) {
            out.push_str(&rest[..at]);
            let after = &rest[at + MARK_START.len_utf8()..];
            let found = after.find(MARK_END).and_then(|end| {
                let equation = self.equations.get(after[..end].parse::<usize>().ok()?)?;
                Some((equation, &after[end + MARK_END.len_utf8()..]))
            });
            match found {
                Some((equation, tail)) => {
                    out.push_str(equation);
                    rest = tail;
                }
                None => rest = after,
            }
        }
        out.push_str(rest);
        out
    }
}

/// Finds the equations in a Word file. Nothing when it has none, so the file is read as it is.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn word_maths(bytes: &[u8]) -> Result<Option<WordMaths>, String> {
    let mut parts = Parts {
        zip: archive(bytes)?,
        left: 128 * 1024 * 1024,
    };
    let mut equations = Vec::new();
    let mut changed = HashMap::new();
    for path in [
        "word/document.xml",
        "word/footnotes.xml",
        "word/endnotes.xml",
    ] {
        if parts.zip.index_for_name(path).is_none() {
            continue;
        }
        let xml = parts.xml(path)?;
        let before = equations.len();
        let marked = mark_equations(&xml, &mut equations)?;
        if equations.len() > before {
            changed.insert(path, marked);
        }
    }
    if changed.is_empty() {
        return Ok(None);
    }
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    // the file is only read again in memory, so packing the changed parts would gain nothing
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for i in 0..parts.zip.len() {
        let file = parts.zip.by_index_raw(i).map_err(|e| e.to_string())?;
        let name = file.name().map_err(|e| e.to_string())?.into_owned();
        match changed.get(name.as_str()) {
            Some(xml) => {
                writer
                    .start_file(name, options)
                    .map_err(|e| e.to_string())?;
                writer
                    .write_all(xml.as_bytes())
                    .map_err(|e| e.to_string())?;
            }
            None => writer.raw_copy_file(file).map_err(|e| e.to_string())?,
        }
    }
    let docx = writer.finish().map_err(|e| e.to_string())?.into_inner();
    Ok(Some(WordMaths { docx, equations }))
}

/// One part of a Word file with a marked run of text in place of each equation.
fn mark_equations(xml: &str, equations: &mut Vec<String>) -> Result<String, String> {
    let doc = parse(xml)?;
    let words = doc
        .root_element()
        .tag_name()
        .namespace()
        .unwrap_or_default();
    let mut out = String::with_capacity(xml.len());
    let mut done = 0;
    for node in doc.descendants().filter(|n| math::is_equation(*n)) {
        let range = node.range();
        if range.start < done {
            continue;
        }
        // the root namespace is copied into each run. Bound its expansion before allocating the next mark
        if words.len() > 256 {
            return Err("Word namespace too long".into());
        }
        out.push_str(&xml[done..range.start]);
        out.push_str(&format!(
            "<r xmlns=\"{}\"><t>{MARK_START}{}{MARK_END}</t></r>",
            escape(words),
            equations.len()
        ));
        equations.push(math::equations(node));
        done = range.end;
    }
    out.push_str(&xml[done..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_found_once_in_either_form_word_keeps_it() {
        let xml = r#"<d xmlns:r="R"><blip r:embed="a"/><blip r:embed="a"/><imagedata r:id="b"/><imagedata r:id="gone"/><oleObject r:id="c"/></d>"#;
        let targets = [
            ("a", "word/media/new.png"),
            ("b", "word/media/old.png"),
            ("c", "word/embeddings/sheet.bin"),
        ];
        let targets = targets
            .iter()
            .map(|(id, path)| (id.to_string(), path.to_string()))
            .collect();
        let mut media = Vec::new();
        embedded_pictures(xml, &targets, &mut media).unwrap();
        assert_eq!(media, ["word/media/new.png", "word/media/old.png"]);
    }

    #[test]
    fn marks_come_back_as_their_equations() {
        let maths = WordMaths {
            docx: Vec::new(),
            equations: vec!["<math>a</math>".into(), "<math>b</math>".into()],
        };
        assert_eq!(
            maths.place("<p>x \u{f8f0}1\u{f8f1} y \u{f8f0}0\u{f8f1}</p>"),
            "<p>x <math>b</math> y <math>a</math></p>"
        );
        // a mark that points at nothing disappears and the text around it stays
        assert_eq!(maths.place("a \u{f8f0}9\u{f8f1} b"), "a 9\u{f8f1} b");
    }

    #[test]
    fn a_long_namespace_cannot_multiply_with_the_number_of_marks() {
        let xml = format!(
            "<w:p xmlns:w='{}' xmlns:m='M'>{}</w:p>",
            "W".repeat(4096),
            "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>".repeat(1000)
        );
        let marked = mark_equations(&xml, &mut Vec::new());
        assert!(marked.is_err() || marked.unwrap().len() < xml.len() * 4);
    }

    #[test]
    fn equations_are_swapped_for_marks_in_the_same_place() {
        let xml = "<w:p xmlns:w='W' xmlns:m='M'><w:r><w:t>If </w:t></w:r><m:oMathPara><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></m:oMathPara></w:p>";
        let mut equations = Vec::new();
        let marked = mark_equations(xml, &mut equations).unwrap();
        assert_eq!(
            equations,
            ["<math display=\"block\"><mi>x</mi></math>".to_string()]
        );
        assert!(
            marked
                .ends_with("<w:t>If </w:t></w:r><r xmlns=\"W\"><t>\u{f8f0}0\u{f8f1}</t></r></w:p>")
        );
        parse(&marked).unwrap();
    }

    /// How long a walk over a crafted part may take. It is wall time with room for a busy machine:
    /// the linear walks take under a second of processor time in a debug build, while the square
    /// walks they replaced do not finish within it.
    const WALK_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

    /// Work on a crafted input, done on a thread of their own. A walk that has slowed down then
    /// fails the test with its own message, where waiting for it to end held the run until the
    /// job's time limit cancelled it. The work calls `ready` once its input is parsed: parsing is
    /// linear and capped by the node limit, so only what follows is timed.
    fn within<T: Send + 'static>(work: impl FnOnce(&dyn Fn()) -> T + Send + 'static) -> T {
        use std::sync::mpsc::{RecvTimeoutError, channel};
        let (parsed, ready) = channel();
        let (read, done) = channel();
        std::thread::spawn(move || {
            let out = work(&|| parsed.send(()).unwrap());
            // a test that gave up waiting has dropped the receiver, which is not a second failure
            let _ = read.send(out);
        });
        ready.recv().expect("the part parses");
        let start = std::time::Instant::now();
        match done.recv_timeout(WALK_LIMIT) {
            Ok(out) => {
                println!("read in {:?}", start.elapsed());
                out
            }
            Err(RecvTimeoutError::Timeout) => panic!("the part was not read within {WALK_LIMIT:?}"),
            Err(RecvTimeoutError::Disconnected) => panic!("reading the part failed"),
        }
    }

    /// The paragraphs of a part, read by `within`.
    fn read_within(xml: String) -> String {
        within(move |ready| {
            let doc = parse(&xml).unwrap();
            ready();
            paragraphs(&doc, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap()
        })
    }

    // a body shape gives no early way out of the title search, so every paragraph cost a walk of
    // the whole shape before the title shapes were found once
    #[test]
    fn a_shape_with_many_paragraphs_is_read_in_one_pass() {
        let xml = format!(
            "<p:sld xmlns:p='P' xmlns:a='A'><p:sp><p:nvSpPr><p:nvPr><p:ph type='title'/></p:nvPr></p:nvSpPr>\
             <p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>\
             <p:sp><p:txBody>{}<a:p><a:r><a:t>Last</a:t></a:r></a:p></p:txBody></p:sp></p:sld>",
            "<a:p/>".repeat(250_000)
        );
        assert_eq!(read_within(xml), "<h1>Title</h1><p>Last</p>");
    }

    // without stopping at a shape already marked, every title placeholder walked all the shapes
    // above it, so shapes nested deep with many placeholders at the bottom cost the square
    #[test]
    fn many_title_placeholders_deep_in_shapes_are_marked_once() {
        let depth = 100_000;
        let xml = format!(
            "<p:sld xmlns:p='P' xmlns:a='A'>{}{}<a:p><a:r><a:t>Deep</a:t></a:r></a:p>{}</p:sld>",
            "<p:sp>".repeat(depth),
            "<p:ph type='title'/>".repeat(depth),
            "</p:sp>".repeat(depth)
        );
        assert_eq!(read_within(xml), "<h1>Deep</h1>");
    }

    // a paragraph read with every node under it cost the square of the depth when paragraphs nest.
    // The text of a nested paragraph also came out again in every paragraph around it
    #[test]
    fn nested_paragraphs_are_each_read_once() {
        let depth = 100_000;
        let xml = format!(
            "<w:body xmlns:w='W'><w:p><w:r><w:t>Top </w:t></w:r>{}<w:r><w:t>Bottom</w:t></w:r>{}\
             <w:r><w:t>end</w:t></w:r></w:p></w:body>",
            "<w:p>".repeat(depth),
            "</w:p>".repeat(depth)
        );
        assert_eq!(read_within(xml), "<p>Top end</p><p>Bottom</p>");
    }

    #[test]
    fn a_word_text_box_is_read_after_its_paragraph_and_not_inside_it() {
        let xml = "<w:body xmlns:w='W' xmlns:v='V'><w:p><w:r><w:t>Outer</w:t><w:tab/><w:t>text</w:t></w:r>\
                   <w:r><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>Inner</w:t></w:r></w:p>\
                   </w:txbxContent></v:textbox></v:shape></w:pict></w:r><w:r><w:t> after</w:t></w:r></w:p></w:body>";
        assert_eq!(
            text(xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<p>Outer text after</p><p>Inner</p>"
        );
    }

    // an OpenDocument note sits inside the paragraph that cites it, so its text came out in that
    // paragraph as well as after it. A heading inside it is read on its own in the same way
    #[test]
    fn an_open_document_note_is_read_after_the_paragraph_that_cites_it() {
        let xml = "<office:text xmlns:office='O' xmlns:text='T'><text:p>Seen<text:note>\
                   <text:note-citation>1</text:note-citation><text:note-body><text:p>A note.</text:p>\
                   <text:h>Noted</text:h></text:note-body></text:note> here.</text:p></office:text>";
        assert_eq!(
            text(xml, false, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<p>Seen1 here.</p><p>A note.</p><h1>Noted</h1>"
        );
    }

    #[test]
    fn an_equation_is_written_once_in_its_place() {
        let xml = "<w:body xmlns:w='W' xmlns:m='M'><w:p><w:r><w:t>If </w:t></w:r>\
                   <m:oMath><m:r><m:t>x</m:t></m:r></m:oMath><w:r><w:t> then</w:t></w:r></w:p></w:body>";
        assert_eq!(
            text(xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<p>If <math><mi>x</mi></math> then</p>"
        );
        // an equation on a line of its own is written whole too, with the equation inside it
        let xml = "<w:body xmlns:w='W' xmlns:m='M'><w:p><m:oMathPara><m:oMath><m:r><m:t>x</m:t></m:r>\
                   </m:oMath></m:oMathPara></w:p></w:body>";
        assert_eq!(
            text(xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<p><math display=\"block\"><mi>x</mi></math></p>"
        );
    }

    // a paragraph inside an equation wrote every equation below it once more, although the
    // paragraph around the outer equation had written them all, so a slide of 30 KB gave 221 MB of
    // HTML. The paragraph's own text is still read
    #[test]
    fn an_equation_inside_a_written_equation_is_not_written_again() {
        let xml = "<w:body xmlns:w='W' xmlns:m='M'><w:p><m:oMath><m:r><m:t>x</m:t></m:r><m:f><m:num>\
                   <w:p><w:r><w:t>own</w:t></w:r><m:oMath><m:r><m:t>y</m:t></m:r></m:oMath></w:p></m:num>\
                   <m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></w:p></w:body>";
        let html = text(xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap();
        assert!(html.starts_with("<p><math>"), "{html}");
        assert!(html.ends_with("</p><p>own</p>"), "{html}");
        assert_eq!(html.matches("<p>").count(), 2, "{html}");
        // a slide keeps its equations a few elements below the paragraph, which still writes them
        let xml = "<p:sld xmlns:p='P' xmlns:a='A' xmlns:a14='A14' xmlns:m='M'><a:p><a14:m>\
                   <m:oMath><m:r><m:t>x</m:t></m:r><m:f><m:num><a:p><a:r><a:t>own</a:t></a:r><m:oMath>\
                   <m:r><m:t>y</m:t></m:r></m:oMath></a:p></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den>\
                   </m:f></m:oMath></a14:m></a:p></p:sld>";
        let html = text(xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap();
        assert!(html.starts_with("<p><math>"), "{html}");
        assert!(html.ends_with("</p><p>own</p>"), "{html}");
        // an equation that no paragraph writes leaves the equations of a paragraph inside it to
        // that paragraph
        let xml = "<w:body xmlns:w='W' xmlns:m='M'><m:oMath><m:f><m:num><w:p><w:r><w:t>own</w:t></w:r>\
                   <m:oMath><m:r><m:t>y</m:t></m:r></m:oMath></w:p></m:num></m:f></m:oMath></w:body>";
        assert_eq!(
            text(xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<p>own<math><mi>y</mi></math></p>"
        );
    }

    #[test]
    fn slide_titles_come_from_title_placeholders() {
        let shape = |kind: &str, words: &str| {
            format!(
                "<p:sp><p:nvSpPr><p:nvPr>{kind}</p:nvPr></p:nvSpPr>\
                 <p:txBody><a:p><a:r><a:t>{words}</a:t></a:r></a:p></p:txBody></p:sp>"
            )
        };
        let shapes = [
            shape("<p:ph type='ctrTitle'/>", "Centred"),
            shape("<p:ph type='title'/>", "Title"),
            shape("<p:ph type='subTitle' idx='1'/>", "Subtitle"),
            shape("<p:ph type='body' idx='1'/>", "Body"),
            // a placeholder without a type is an object placeholder, which holds body text
            shape("<p:ph idx='2'/>", "Untyped"),
            // a title in a group is still a title, but a placeholder on the group marks nothing
            format!("<p:grpSp>{}</p:grpSp>", shape("<p:ph type='title'/>", "Grouped")),
            format!(
                "<p:grpSp><p:nvGrpSpPr><p:nvPr><p:ph type='title'/></p:nvPr></p:nvGrpSpPr>{}</p:grpSp>",
                shape("", "Member")
            ),
            // a shape around a title shape is a title shape for its own paragraphs too
            format!(
                "<p:sp><p:txBody><a:p><a:r><a:t>Outer</a:t></a:r></a:p></p:txBody>{}</p:sp>",
                shape("<p:ph type='title'/>", "Inner")
            ),
        ]
        .concat();
        let xml = format!(
            "<p:sld xmlns:p='P' xmlns:a='A'><p:cSld><p:spTree>{shapes}</p:spTree></p:cSld></p:sld>"
        );
        assert_eq!(
            text(&xml, true, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<h1>Centred</h1><h1>Title</h1><p>Subtitle</p><p>Body</p><p>Untyped</p>\
             <h1>Grouped</h1><p>Member</p><h1>Outer</h1><h1>Inner</h1>"
        );
    }

    // the chart reader reads a chart in the part itself, so its paragraphs would come out twice
    #[test]
    fn chart_text_in_an_open_document_is_left_to_the_chart_reader() {
        let xml = "<office:text xmlns:office='O' xmlns:text='T' xmlns:chart='C'><text:p>Before</text:p>\
                   <chart:chart><chart:title><text:p>Sales</text:p></chart:title></chart:chart>\
                   <text:p>After</text:p></office:text>";
        assert_eq!(
            text(xml, false, &HashMap::new(), &mut |_| Ok(String::new())).unwrap(),
            "<p>Before</p><p>After</p>"
        );
    }

    /// A deck of one slide whose relationship `d` points at `diagrams/data1.xml`, `e` at
    /// `diagrams/data2.xml` and `m` at a part the package does not hold.
    fn diagram_deck(slide: &str, first: &[u8], second: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in [
            (
                "ppt/presentation.xml",
                "<p:presentation xmlns:p='P' xmlns:r='R'><p:sldIdLst><p:sldId r:id='s'/></p:sldIdLst></p:presentation>".as_bytes(),
            ),
            (
                "ppt/_rels/presentation.xml.rels",
                b"<Relationships><Relationship Id='s' Target='slides/slide1.xml'/></Relationships>",
            ),
            (
                "ppt/slides/slide1.xml",
                format!(
                    "<p:sld xmlns:p='P' xmlns:a='A' xmlns:r='R' xmlns:dgm='D'><p:cSld><p:spTree>\
                     <p:nvGrpSpPr><p:cNvPr id='1' name='' descr='Tree'/></p:nvGrpSpPr>{slide}</p:spTree></p:cSld></p:sld>"
                )
                .as_bytes(),
            ),
            (
                "ppt/slides/_rels/slide1.xml.rels",
                b"<Relationships><Relationship Id='d' Target='../diagrams/data1.xml'/>\
                  <Relationship Id='e' Target='../diagrams/data2.xml'/>\
                  <Relationship Id='m' Target='../diagrams/missing.xml'/></Relationships>",
            ),
            ("ppt/diagrams/data1.xml", first),
            ("ppt/diagrams/data2.xml", second),
        ] {
            writer.start_file(name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    /// A data model of `count` top level points.
    fn data_model(count: usize) -> String {
        let points: String = (0..count)
            .map(|i| format!("<pt modelId='{i}'><t><p><r><t>Point {i}</t></r></p></t></pt>"))
            .collect();
        let links: String = (0..count)
            .map(|i| format!("<cxn srcId='doc' destId='{i}' srcOrd='{i}'/>"))
            .collect();
        format!(
            "<dataModel><ptLst><pt modelId='doc' type='doc'/>{points}</ptLst><cxnLst>{links}</cxnLst></dataModel>"
        )
    }

    #[test]
    fn a_broken_diagram_leaves_the_rest_of_the_slide() {
        let frame = |id: &str, alt: &str| {
            format!(
                "<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id='2' name='D' descr='{alt}'/></p:nvGraphicFramePr>\
                 <a:graphic><a:graphicData><dgm:relIds r:dm='{id}'/></a:graphicData></a:graphic></p:graphicFrame>"
            )
        };
        let slide = format!(
            "<p:sp><p:txBody><a:p><a:r><a:t>Keep me</a:t></a:r></a:p></p:txBody></p:sp>{}{}{}{}",
            frame("e", "Broken"),
            // a relationship to a part the package lacks is passed over like a broken part
            frame("m", "Missing"),
            frame("d", "&lt;b&gt;&amp;"),
            // a reference with no frame of its own has no caption
            "<a:graphicData><dgm:relIds r:dm='d'/></a:graphicData>"
        );
        let list = "<ul><li>Point 0</li></ul>";
        for broken in [&b"<dataModel"[..], b"<dataModel>\xff</dataModel>"] {
            let deck = diagram_deck(&slide, data_model(1).as_bytes(), broken);
            assert_eq!(
                read_package(&deck, "pptx").unwrap().html(),
                format!(
                    "<p>Keep me</p><figure><figcaption>&lt;b&gt;&amp;</figcaption>{list}</figure><figure>{list}</figure>"
                )
            );
        }
    }

    // each reference searched every node near it for alt text, so a slide of bare references cost
    // the square of their count. A data model was also parsed again for every reference to it
    #[test]
    fn many_references_to_one_diagram_are_read_in_one_pass() {
        let slide =
            |count: usize| "<a:graphicData><dgm:relIds r:dm='d'/></a:graphicData>".repeat(count);
        // about 4 KB, so parsing it again for each of 30,000 references would read 115 MB, which
        // is inside the budget
        let model = data_model(40);
        let deck = diagram_deck(&slide(30_000), model.as_bytes(), b"");
        let html = within(move |ready| {
            ready();
            read_package(&deck, "pptx").unwrap().html()
        });
        assert_eq!(html.matches("<figure><ul>").count(), 30_000);
        assert_eq!(html.matches("<li>Point 39</li>").count(), 30_000);
        // a reference read from the cache still costs the budget, so the HTML stays bounded by it
        let deck = diagram_deck(&slide(40_000), model.as_bytes(), b"");
        assert_eq!(
            read_package(&deck, "pptx").err().as_deref(),
            Some("archive too large")
        );
    }

    // the caption is copied into every figure, so a frame with long alt text around many
    // references to a small data model could make far more HTML than the package holds
    #[test]
    fn a_long_caption_on_many_references_stays_inside_the_budget() {
        let refs = |count: usize| {
            format!(
                "<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id='2' name='D' descr='{}'/></p:nvGraphicFramePr>\
                 <a:graphic><a:graphicData>{}</a:graphicData></a:graphic></p:graphicFrame>",
                "a".repeat(1024 * 1024),
                "<dgm:relIds r:dm='d'/>".repeat(count)
            )
        };
        let model = data_model(1);
        // 130 copies of a 1 MB caption pass the 128 MB budget though the package is small
        let deck = diagram_deck(&refs(130), model.as_bytes(), b"");
        assert!(deck.len() < 64 * 1024, "{}", deck.len());
        assert_eq!(
            read_package(&deck, "pptx").err().as_deref(),
            Some("archive too large")
        );
        let deck = diagram_deck(&refs(3), model.as_bytes(), b"");
        let html = read_package(&deck, "pptx").unwrap().html();
        assert_eq!(html.matches("<figure><figcaption>").count(), 3);
    }

    // slides may share a data model, so the deck keeps one list of the models it has read. Slides
    // also reuse relationship ids such as rId2 for different models, so the list is keyed by path
    #[test]
    fn slides_that_share_a_data_model_parse_it_once() {
        use std::io::Write;
        let deck = |second: &str| {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            let options = zip::write::SimpleFileOptions::default();
            let slide = "<p:sld xmlns:p='P' xmlns:a='A' xmlns:r='R' xmlns:dgm='D'><p:cSld><p:spTree>\
                <a:graphicData><dgm:relIds r:dm='d'/></a:graphicData></p:spTree></p:cSld></p:sld>";
            let rels = |target: &str| {
                format!(
                    "<Relationships><Relationship Id='d' Target='../diagrams/{target}'/></Relationships>"
                )
            };
            let other = "<dataModel><ptLst><pt modelId='doc' type='doc'/><pt modelId='x'><t><p><r><t>Other</t></r></p></t></pt>\
                </ptLst><cxnLst><cxn srcId='doc' destId='x'/></cxnLst></dataModel>";
            for (name, bytes) in [
                (
                    "ppt/presentation.xml",
                    "<p:presentation xmlns:p='P' xmlns:r='R'><p:sldIdLst><p:sldId r:id='s'/><p:sldId r:id='t'/></p:sldIdLst></p:presentation>".to_string(),
                ),
                (
                    "ppt/_rels/presentation.xml.rels",
                    "<Relationships><Relationship Id='s' Target='slides/slide1.xml'/>\
                     <Relationship Id='t' Target='slides/slide2.xml'/></Relationships>"
                        .to_string(),
                ),
                ("ppt/slides/slide1.xml", slide.to_string()),
                ("ppt/slides/slide2.xml", slide.to_string()),
                ("ppt/slides/_rels/slide1.xml.rels", rels("data1.xml")),
                ("ppt/slides/_rels/slide2.xml.rels", rels(second)),
                ("ppt/diagrams/data1.xml", data_model(2)),
                ("ppt/diagrams/data2.xml", other.to_string()),
            ] {
                writer.start_file(name, options).unwrap();
                writer.write_all(bytes.as_bytes()).unwrap();
            }
            writer.finish().unwrap().into_inner()
        };
        let read = |second: &str| {
            let before = crate::diagram::PARSED.with(|n| n.get());
            let html = read_package(&deck(second), "pptx").unwrap().html();
            (crate::diagram::PARSED.with(|n| n.get()) - before, html)
        };
        let first = "<figure><ul><li>Point 0</li><li>Point 1</li></ul></figure>";
        assert_eq!(read("data1.xml"), (1, first.repeat(2)));
        // the same id on another slide that names another model gives that slide its own list
        assert_eq!(
            read("data2.xml"),
            (
                2,
                format!("{first}<figure><ul><li>Other</li></ul></figure>")
            )
        );
    }

    // the search for a frame and for its alt text is capped, since references deep in a crafted
    // slide or many inside one crowded frame would otherwise walk the same nodes for each one
    #[test]
    fn references_deep_or_in_a_crowded_frame_are_read_in_one_pass() {
        let count = 100_000;
        let model = data_model(1);
        let read = |slide: String| {
            let deck = diagram_deck(&slide, model.as_bytes(), b"");
            within(move |ready| {
                ready();
                read_package(&deck, "pptx").unwrap().html()
            })
        };
        let deep = format!(
            "{}{}{}",
            "<a:x>".repeat(count),
            "<dgm:relIds r:dm='d'/>".repeat(count),
            "</a:x>".repeat(count)
        );
        assert_eq!(read(deep).matches("<figure><ul>").count(), count);
        let crowded = format!(
            "<p:graphicFrame>{}<a:graphic><a:graphicData>{}</a:graphicData></a:graphic></p:graphicFrame>",
            "<a:x/>".repeat(count),
            "<dgm:relIds r:dm='d'/>".repeat(count)
        );
        assert_eq!(read(crowded).matches("<figure><ul>").count(), count);
    }

    #[test]
    fn paths_stay_in_the_package() {
        assert_eq!(resolve("a/b.opf", "../c%20d").as_deref(), Some("c d"));
        assert!(resolve("a", "../b").is_none());
        assert!(resolve("a", "https://example.org").is_none());
    }

    #[test]
    fn word_headings_come_from_the_outline_and_not_the_name() {
        let styles = heading_styles(
            "<w:styles xmlns:w='W'>\
             <w:style w:type='paragraph' w:styleId='Titre1'><w:pPr><w:outlineLvl w:val='0'/></w:pPr></w:style>\
             <w:style w:type='paragraph' w:styleId='Mine'><w:basedOn w:val='Titre1'/></w:style>\
             <w:style w:type='paragraph' w:styleId='Loop'><w:basedOn w:val='Loop'/></w:style>\
             <w:style w:type='paragraph' w:styleId='Body'><w:pPr><w:outlineLvl w:val='9'/></w:pPr></w:style>\
             </w:styles>",
        )
        .unwrap();
        let part =
            |settings: &str| format!("<w:p><w:pPr>{settings}</w:pPr><w:r><w:t>A</w:t></w:r></w:p>");
        let body = [
            "<w:pStyle w:val='Titre1'/>",
            "<w:pStyle w:val='Mine'/>",
            "<w:pStyle w:val='Loop'/>",
            "<w:pStyle w:val='Body'/>",
            "<w:outlineLvl w:val='2'/>",
        ]
        .map(part)
        .concat();
        let xml = format!("<w:body xmlns:w='W'>{body}</w:body>");
        assert_eq!(
            text(&xml, true, &styles, &mut |_| Ok(String::new())).unwrap(),
            "<h1>A</h1><h1>A</h1><p>A</p><p>A</p><h3>A</h3>"
        );
    }

    // each style's settings were searched for among everything it holds, so styles nested in
    // styles cost the square of their count. Only a style's own settings are its own
    #[test]
    fn styles_nested_in_styles_are_read_once() {
        let depth = 50_000;
        let xml = format!(
            "<w:styles xmlns:w='W'>{}<w:pPr><w:outlineLvl w:val='0'/></w:pPr>{}</w:styles>",
            (0..depth)
                .map(|i| format!("<w:style w:type='paragraph' w:styleId='S{i}'>"))
                .collect::<String>(),
            "</w:style>".repeat(depth)
        );
        let styles = within(move |ready| {
            ready();
            heading_styles(&xml).unwrap()
        });
        assert_eq!(styles, HashMap::from([(format!("S{}", depth - 1), 1)]));
    }

    #[test]
    fn an_office_equation_written_to_nest_without_end_is_survived() {
        for (depth, whole) in [(40, true), (20_000, false)] {
            let xml = format!(
                "<w:p xmlns:w='W' xmlns:m='M'><m:oMath>{}<m:r><m:t>x</m:t></m:r>{}</m:oMath></w:p>",
                "<m:rad><m:e>".repeat(depth),
                "</m:e></m:rad>".repeat(depth)
            );
            let mut equations = Vec::new();
            let read = mark_equations(&xml, &mut equations);
            assert!(!whole || (read.is_ok() && equations[0].contains("<mi>x</mi>")));
        }
    }
}
