use super::{ImportError, extract_document};
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Serialize)]
pub struct Report {
    pub checks: Vec<Check>,
}

#[derive(Serialize)]
pub struct Check {
    pub rule: &'static str,
    pub page: Option<u32>,
    pub status: &'static str,
    pub message: String,
    pub fix: Option<&'static str>,
}

impl Report {
    fn add(
        &mut self,
        rule: &'static str,
        page: Option<u32>,
        status: &'static str,
        message: impl Into<String>,
        fix: &'static str,
    ) {
        self.checks.push(Check {
            rule,
            page,
            status,
            message: message.into(),
            fix: (status != "pass").then_some(fix),
        });
    }
}

const TAGS: &str = "In Word or PowerPoint export as PDF with document structure tags enabled. Avoid Print to PDF. In current LaTeX enable tagging with \\DocumentMetadata{tagging=on} before \\documentclass.";
const TITLE: &str = "In Word or PowerPoint set Title in File > Info > Properties. In LaTeX set pdftitle with hyperref.";
const LANG: &str = "Set the proofing language in Word or PowerPoint before export. In LaTeX set lang in \\DocumentMetadata.";
const HEAD: &str = "Use Word heading styles starting at Heading 1, a PowerPoint title placeholder or LaTeX section commands. Keep each subheading one level below its parent.";
const TEXT: &str = "Replace pictures of writing with editable text in Word or PowerPoint. For a scan run OCR locally and proofread the text before exporting.";
const ORDER: &str = "Compare the spoken order with the page. Use Word columns instead of floating boxes, the PowerPoint Reading Order pane or put LaTeX blocks in source order.";

fn meaningful(title: &str) -> bool {
    !title.trim().is_empty() && !title.trim().eq_ignore_ascii_case("untitled")
}

fn has_title(doc: &Document, catalog: &Dictionary) -> bool {
    let title = doc
        .trailer
        .get_deref(b"Info", doc)
        .ok()
        .and_then(|d| d.as_dict().ok()?.get_deref(b"Title", doc).ok())
        .and_then(|t| lopdf::decode_text_string(t).ok());
    if title.is_some_and(|t| meaningful(&t)) {
        return true;
    }
    let Some(bytes) = catalog.get_deref(b"Metadata", doc).ok().and_then(|s| {
        s.as_stream()
            .ok()?
            .get_plain_content_with_limit(4 * 1024 * 1024)
            .ok()
    }) else {
        return false;
    };
    let Ok(xml) = std::str::from_utf8(&bytes) else {
        return false;
    };
    let dc = ("http://purl.org/dc/elements/1.1/", "title");
    roxmltree::Document::parse(xml).is_ok_and(|tree| {
        tree.descendants().any(|n| {
            n.attribute(dc).is_some_and(meaningful)
                || (n.has_tag_name(dc)
                    && n.descendants()
                        .any(|child| child.is_text() && child.text().is_some_and(meaningful)))
        })
    })
}

#[derive(Default)]
struct Structure {
    ids: HashMap<u32, Vec<i64>>,
    headings: Vec<(Option<u32>, u8)>,
    seen: HashSet<ObjectId>,
    last_page: u32,
    backwards: HashSet<u32>,
    incomplete: bool,
}

impl Structure {
    fn mark(&mut self, page: Option<u32>, id: i64) {
        if let Some(p) = page {
            if p < self.last_page {
                self.backwards.insert(p);
                self.backwards.insert(self.last_page);
            }
            self.last_page = p;
            self.ids.entry(p).or_default().push(id);
        } else {
            self.incomplete = true;
        }
    }

    fn walk(
        &mut self,
        doc: &Document,
        pages: &HashMap<ObjectId, u32>,
        roles: Option<&Dictionary>,
        node: &Object,
        parent: Option<u32>,
        depth: usize,
    ) {
        // damaged trees can point back to an ancestor or reuse the same subtree
        if depth > 96 || node.as_reference().is_ok_and(|id| !self.seen.insert(id)) {
            self.incomplete = true;
            return;
        }
        match doc.dereference(node).map(|(_, v)| v) {
            Ok(Object::Array(items)) => {
                for child in items {
                    self.walk(doc, pages, roles, child, parent, depth + 1);
                }
            }
            Ok(Object::Integer(id)) => self.mark(parent, *id),
            Ok(Object::Dictionary(d)) => {
                let page = match d.get(b"Pg") {
                    Ok(id) => id.as_reference().ok().and_then(|i| pages.get(&i).copied()),
                    Err(_) => parent,
                };
                if d.has(b"Stm") {
                    self.incomplete = true;
                    return;
                }
                if let Ok(id) = d.get_deref(b"MCID", doc).and_then(Object::as_i64) {
                    self.mark(page, id);
                    return;
                }
                if let Ok(role) = d.get_deref(b"S", doc).and_then(Object::as_name) {
                    let role = roles
                        .and_then(|map| map.get_deref(role, doc).ok()?.as_name().ok())
                        .unwrap_or(role);
                    match role {
                        [b'H', n @ b'1'..=b'6'] => self.headings.push((page, n - b'0')),
                        b"H" => self.headings.push((page, 0)),
                        _ => {}
                    }
                }
                if let Ok(child) = d.get(b"K") {
                    self.walk(doc, pages, roles, child, page, depth + 1);
                }
            }
            _ => self.incomplete = true,
        }
    }
}

#[derive(Default)]
struct PageText {
    tagged: HashMap<i64, String>,
    unmarked: bool,
    layout: String,
    drawn: String,
}

impl PageText {
    fn order(&self, tree: &Structure, page: u32, tagged: bool) -> (&'static str, &'static str) {
        if !tagged {
            // untagged viewers may choose their own order even when drawing follows the page
            let message = if self.layout.is_empty() {
                "There is no tagged text sequence to compare with the page."
            } else if self.drawn == self.layout {
                "The drawing order matches the estimated layout. Tags are missing so spoken order is uncertain."
            } else {
                "The drawing sequence differs from the estimated layout. Check the spoken order because tags are missing."
            };
            return ("review", message);
        }
        if tree.incomplete || self.unmarked || self.layout.is_empty() {
            return ("review", "Some text cannot be matched to the tag tree.");
        }
        if tree.backwards.contains(&page) {
            return ("fail", "The tag order goes back to an earlier page.");
        }
        let Some(ids) = tree.ids.get(&page) else {
            return ("review", "No tagged text was found for this page.");
        };
        let mut logical = String::new();
        let mut seen = HashSet::new();
        for id in ids {
            let Some(text) = self.tagged.get(id) else {
                return ("review", "Some tagged content has no matching text.");
            };
            if !seen.insert(id) {
                return ("review", "A text reference occurs twice in the tag tree.");
            }
            logical.push_str(text);
        }
        if seen.len() != self.tagged.len() {
            return ("review", "The tag tree omits some text.");
        }
        if logical == self.layout {
            return ("pass", "Tagged text follows the estimated visual order.");
        }
        // layout can drop running furniture or add list markers
        let mut a: Vec<_> = logical.chars().collect();
        let mut b: Vec<_> = self.layout.chars().collect();
        a.sort_unstable();
        b.sort_unstable();
        if a != b {
            return ("review", "The layout and tags contain different text.");
        }
        (
            "fail",
            "The tag sequence differs from the estimated visual order.",
        )
    }
}

fn compact(s: &str) -> impl Iterator<Item = char> + '_ {
    s.chars().filter(|c| !c.is_whitespace())
}

pub fn check_pdf(bytes: &[u8]) -> Result<Report, ImportError> {
    let doc = Document::load_mem(bytes).map_err(|e| ImportError::Pdf(e.to_string()))?;
    let mut marks = Vec::new();
    let text = extract_document(&doc, "", Some(&mut marks))?;
    if text.pages.is_empty() {
        return Err(ImportError::Pdf("No pages found".into()));
    }
    let catalog = doc.catalog().map_err(|e| ImportError::Pdf(e.to_string()))?;
    let mut report = Report { checks: Vec::new() };
    let mut tree = Structure::default();
    let pages: HashMap<_, _> = doc
        .get_pages()
        .into_iter()
        .map(|(number, id)| (id, number))
        .collect();
    if let Ok(root) = catalog
        .get_deref(b"StructTreeRoot", &doc)
        .and_then(Object::as_dict)
        && let Ok(kids) = root.get(b"K")
    {
        let roles = root
            .get_deref(b"RoleMap", &doc)
            .and_then(Object::as_dict)
            .ok();
        tree.walk(&doc, &pages, roles, kids, None, 0);
    }
    let marked = catalog
        .get_deref(b"MarkInfo", &doc)
        .and_then(Object::as_dict)
        .and_then(|d| d.get_deref(b"Marked", &doc))
        .and_then(Object::as_bool)
        .unwrap_or(false);
    let tagged = marked && !tree.ids.is_empty();
    let language = catalog
        .get_deref(b"Lang", &doc)
        .ok()
        .and_then(|o| lopdf::decode_text_string(o).ok())
        .is_some_and(|s| !s.trim().is_empty());
    for (rule, ok, yes, no, fix) in [
        (
            "tags",
            tagged,
            "The PDF declares tags and links structure to page content.",
            "The PDF lacks a tagging declaration or usable structure links.",
            TAGS,
        ),
        (
            "title",
            has_title(&doc, catalog),
            "A title is set.",
            "The title is missing or says Untitled.",
            TITLE,
        ),
        (
            "language",
            language,
            "A document language is set.",
            "The document language is missing.",
            LANG,
        ),
    ] {
        report.add(
            rule,
            None,
            if ok { "pass" } else { "fail" },
            if ok { yes } else { no },
            fix,
        );
    }
    let mut by_page: HashMap<u32, PageText> = HashMap::new();
    for (f, id) in text.fragments.iter().zip(marks) {
        if f.text.trim().is_empty() {
            continue;
        }
        let row = by_page.entry(f.page).or_default();
        if !tagged {
            row.drawn.extend(compact(&f.text));
        }
        if let Some(i) = id {
            row.tagged.entry(i).or_default().extend(compact(&f.text));
        } else {
            row.unmarked = true;
        }
    }
    let model = text.into_imported().document;
    for block in &model.blocks {
        by_page
            .entry(block.origin.page)
            .or_default()
            .layout
            .extend(compact(&block.text()));
    }
    let mut previous = 0;
    let mut gaps = HashMap::new();
    let mut unclear = tree.incomplete || !tagged;
    for &(page, level) in &tree.headings {
        if level == 0 || page.is_none() {
            unclear = true;
            continue;
        }
        if level > previous + 1 {
            gaps.entry(page).or_insert(format!(
                "Found H{level} where H{} or a higher heading was expected.",
                previous + 1
            ));
        }
        previous = level;
    }
    for page in &model.pages {
        let p = Some(page.number);
        let row = by_page.entry(page.number).or_default();
        if row.unmarked || !row.tagged.is_empty() {
            report.add("text-layer", p, "pass", "We found extractable text.", TEXT);
        } else {
            report.add(
                "text-layer",
                p,
                "fail",
                "We found no extractable text. Check whether the page contains writing.",
                TEXT,
            );
        }
        if let Some(gap) = gaps.get(&p) {
            report.add("headings", p, "fail", gap, HEAD);
        } else if tree.headings.is_empty() {
            report.add(
                "headings",
                p,
                "fail",
                "The document has no tagged headings.",
                HEAD,
            );
        } else if unclear {
            report.add(
                "headings",
                p,
                "review",
                "Some heading levels or locations are unclear.",
                HEAD,
            );
        } else {
            report.add(
                "headings",
                p,
                "pass",
                "No heading level is skipped here.",
                HEAD,
            );
        }
        let (status, message) = row.order(&tree, page.number, tagged);
        report.add("reading-order", p, status, message, ORDER);
    }
    Ok(report)
}
