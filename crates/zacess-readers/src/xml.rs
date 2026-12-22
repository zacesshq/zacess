use roxmltree::{Document, Node};
#[cfg(any(feature = "package", feature = "sheet"))]
use std::{
    collections::HashMap,
    io::{Cursor, Read},
};
#[cfg(any(feature = "package", feature = "sheet"))]
use zip::ZipArchive;
// repeated spine entries must share the expansion budget too
#[cfg(any(feature = "package", feature = "sheet"))]
pub(crate) struct Parts<'a> {
    pub(crate) zip: ZipArchive<Cursor<&'a [u8]>>,
    pub(crate) left: usize,
}
#[cfg(any(feature = "package", feature = "sheet"))]
impl Parts<'_> {
    pub(crate) fn bytes(&mut self, path: &str) -> Result<Vec<u8>, String> {
        let file = self.zip.by_name(path).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        file.take(self.left.min(16 * 1024 * 1024) as u64 + 1)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        if buf.len() > 16 * 1024 * 1024 {
            return Err("part too large".into());
        }
        self.left = self
            .left
            .checked_sub(buf.len())
            .ok_or("archive too large")?;
        Ok(buf)
    }
    pub(crate) fn xml(&mut self, path: &str) -> Result<String, String> {
        String::from_utf8(self.bytes(path)?).map_err(|e| e.to_string())
    }
}

pub(crate) fn parse(xml: &str) -> Result<Document<'_>, String> {
    Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions {
            nodes_limit: 500_000,
            ..Default::default()
        },
    )
    .map_err(|e| e.to_string())
}

pub(crate) fn attr<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|a| a.name() == name)
        .map(|a| a.value())
}

// resolve only package members, never external relationships
pub(crate) fn resolve(base: &str, reference: &str) -> Option<String> {
    if reference.contains(':') || reference.starts_with("//") {
        return None;
    }
    let mut parts: Vec<_> = if reference.starts_with('/') {
        vec![]
    } else {
        base.split('/').rev().skip(1).collect()
    };
    parts.reverse();
    for part in reference.split('#').next()?.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/").replace("%20", " "))
}

#[cfg(any(feature = "package", feature = "sheet"))]
pub(crate) fn relations(xml: &str, base: &str) -> Result<HashMap<String, String>, String> {
    Ok(parse(xml)?
        .descendants()
        .filter(|n| n.attribute("TargetMode") != Some("External"))
        .filter_map(|n| {
            Some((
                n.attribute("Id")?.to_owned(),
                resolve(base, n.attribute("Target")?)?,
            ))
        })
        .collect())
}
