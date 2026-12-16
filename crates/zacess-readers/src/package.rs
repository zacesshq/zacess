use super::{
    archive, chart, escape, math,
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
        let value = |name: &str| {
            style
                .descendants()
                .find(|n| n.tag_name().name() == name)
                .and_then(|n| attr(n, "val"))
        };
        if let Some(level) = value("outlineLvl").and_then(|v| v.parse::<u8>().ok()) {
            levels.insert(id.to_string(), level);
        } else if let Some(parent) = value("basedOn") {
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

/// The paragraphs of a part. `headings` holds the heading styles of a Word file. `object` gives the HTML for something stored outside it.
fn text(
    xml: &str,
    ppt: bool,
    headings: &HashMap<String, u8>,
    object: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<String, String> {
    let mut out = String::new();
    let doc = parse(xml)?;
    for p in doc
        .descendants()
        .filter(|n| n.is_element() && matches!(n.tag_name().name(), "h" | "p"))
    {
        if !ppt && p.ancestors().any(|n| n.tag_name().name() == "chart") {
            continue;
        }
        let title = if ppt {
            p.ancestors()
                .find(|n| n.tag_name().name() == "sp")
                .is_some_and(|shape| {
                    shape.descendants().any(|n| {
                        n.tag_name().name() == "ph"
                            && matches!(n.attribute("type"), Some("title" | "ctrTitle"))
                    })
                })
        } else {
            p.tag_name().name() == "h"
        };
        let level = if title {
            Some(1)
        } else {
            word_heading(p, headings)
        };
        let tag = level.map_or("p".into(), |level| format!("h{level}"));
        let mut value = String::new();
        // an equation is written whole, so everything inside it is passed over
        let mut done = 0;
        for n in p.descendants() {
            if n.range().start < done {
                continue;
            }
            if math::is_equation(n) {
                value.push_str(&math::equations(n));
                done = n.range().end;
            } else if n.tag_name().name() == "object" {
                if let Some(target) = attr(n, "href") {
                    value.push_str(&object(target)?);
                }
            } else if n.is_text()
                && (!ppt
                    || n.parent()
                        .is_some_and(|parent| parent.tag_name().name() == "t"))
            {
                value.push_str(&escape(n.text().unwrap_or_default()));
            } else if matches!(n.tag_name().name(), "s" | "br" | "tab" | "line-break") {
                value.push(' ')
            }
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
            html = text(&xml, true, &styles, &mut |_| Ok(String::new()))?;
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
                html.push_str(&text(&xml, true, &HashMap::new(), &mut |_| {
                    Ok(String::new())
                })?);
                chart::linked(&mut parts, path, &xml, &mut |_| vec![], &mut html)?;
                let (dir, name) = path.rsplit_once('/').ok_or("missing slide path")?;
                let links = format!("{dir}/_rels/{name}.rels");
                if parts.zip.index_for_name(&links).is_some() {
                    let targets = relations(&parts.xml(&links)?, path)?;
                    for n in parse(&xml)?.descendants() {
                        if let Some(target) = attr(n, "embed").and_then(|k| targets.get(k)) {
                            media.push(target.clone())
                        }
                    }
                }
            }
        }
        "odt" | "odp" => {
            let xml = parts.xml("content.xml")?;
            html = text(&xml, false, &HashMap::new(), &mut |target| {
                formula(&mut parts, target)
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
