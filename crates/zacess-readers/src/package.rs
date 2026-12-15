use super::{
    archive, chart, escape,
    xml::{Parts, attr, parse, relations, resolve},
};
use std::collections::{HashMap, HashSet};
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

fn text(xml: &str, ppt: bool) -> Result<String, String> {
    let mut out = String::new();
    let doc = parse(xml)?;
    for p in doc
        .descendants()
        .filter(|n| n.is_element() && matches!(n.tag_name().name(), "h" | "p"))
    {
        if !ppt && p.ancestors().any(|n| n.tag_name().name() == "chart") {
            continue;
        }
        let heading = if ppt {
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
        let tag = if heading { "h1" } else { "p" };
        let mut value = String::new();
        for n in p.descendants() {
            if n.is_text()
                && (!ppt
                    || n.parent()
                        .is_some_and(|parent| parent.tag_name().name() == "t"))
            {
                value.push_str(n.text().unwrap_or_default());
            } else if matches!(n.tag_name().name(), "s" | "br" | "tab" | "line-break") {
                value.push(' ')
            }
        }
        if !value.trim().is_empty() {
            out.push_str(&format!("<{tag}>{}</{tag}>", escape(&value)))
        }
    }
    Ok(out)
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
            html = text(&xml, true)?;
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
                html.push_str(&text(&xml, true)?);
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
            html = text(&xml, false)?;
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

#[cfg(test)]
mod tests {
    #[test]
    fn paths_stay_in_the_package() {
        assert_eq!(
            super::resolve("a/b.opf", "../c%20d").as_deref(),
            Some("c d")
        );
        assert!(super::resolve("a", "../b").is_none());
        assert!(super::resolve("a", "https://example.org").is_none());
    }
}
