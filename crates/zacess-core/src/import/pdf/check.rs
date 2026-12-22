use super::{ImportError, extract_document};
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Serialize, Serializer};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Serialize)]
pub struct Report {
    pub checks: Vec<Check>,
}

/// One finding. `message` and `fix` are the English sentences the command line prints; `code`,
/// `params` and `fix_code` name the same finding and repair for a translated interface. The codes
/// are left out of the report's own JSON so `zacess check --json` keeps its documented shape.
#[derive(Serialize)]
pub struct Check {
    pub rule: &'static str,
    pub page: Option<u32>,
    pub status: &'static str,
    pub message: String,
    pub fix: Option<&'static str>,
    #[serde(skip)]
    pub code: Finding,
    #[serde(skip)]
    pub params: BTreeMap<&'static str, u32>,
    #[serde(skip)]
    pub fix_code: Option<Fix>,
}

/// A check with its codes, for the browser, which shows it in the reader's language.
#[derive(Serialize)]
pub struct CodedCheck<'a> {
    pub rule: &'static str,
    pub page: Option<u32>,
    pub status: &'static str,
    pub code: Finding,
    pub params: &'a BTreeMap<&'static str, u32>,
    pub message: &'a str,
    pub fix_code: Option<Fix>,
    pub fix: Option<&'static str>,
}

#[derive(Serialize)]
pub struct CodedReport<'a> {
    pub checks: Vec<CodedCheck<'a>>,
}

// one entry gives a code its variant and its sentence together, so a code without a sentence
// does not compile and a misspelt variant is a compile error rather than a raw code on screen
macro_rules! codes {
    ($(#[$doc:meta])* $name:ident, $table:ident { $($variant:ident = $code:literal => $text:expr,)* }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum $name {
            $($variant,)*
        }

        impl $name {
            pub const ALL: &[Self] = &[$(Self::$variant,)*];

            /// The stable name a translated interface looks the sentence up by.
            pub const fn code(self) -> &'static str {
                match self {
                    $(Self::$variant => $code,)*
                }
            }

            /// The English sentence. `{name}` stands for the parameter of that name.
            pub const fn sentence(self) -> &'static str {
                match self {
                    $(Self::$variant => $text,)*
                }
            }

            pub fn from_code(code: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|v| v.code() == code)
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.code())
            }
        }

        /// Every code with its English sentence, in declaration order.
        pub const $table: &[(&str, &str)] = &[$(($code, $text),)*];
    };
}

codes! {
    /// Every finding. The codes are stable; a sentence may be reworded without changing its code.
    Finding, FINDINGS {
        TagsPresent = "tags_present" => "The PDF declares tags and links structure to page content.",
        TagsMissing = "tags_missing" => "The PDF lacks a tagging declaration or usable structure links.",
        TitlePresent = "title_present" => "A title is set.",
        TitleMissing = "title_missing" => "The title is missing or says Untitled.",
        LanguagePresent = "language_present" => "A document language is set.",
        LanguageMissing = "language_missing" => "The document language is missing.",
        TextLayerFound = "text_layer_found" => "We found extractable text.",
        TextLayerMissing = "text_layer_missing" => "We found no extractable text. Check whether the page contains writing.",
        HeadingsSkipped = "headings_skipped" => "Found H{found} where H{expected} or a higher heading was expected.",
        HeadingsNone = "headings_none" => "The document has no tagged headings.",
        HeadingsUnclear = "headings_unclear" => "Some heading levels or locations are unclear.",
        HeadingsInOrder = "headings_in_order" => "No heading level is skipped here.",
        OrderUntaggedNoText = "order_untagged_no_text" => "There is no tagged text sequence to compare with the page.",
        OrderUntaggedMatches = "order_untagged_matches" => "The drawing order matches the estimated layout. Tags are missing so spoken order is uncertain.",
        OrderUntaggedDiffers = "order_untagged_differs" => "The drawing sequence differs from the estimated layout. Check the spoken order because tags are missing.",
        OrderUnmatchedText = "order_unmatched_text" => "Some text cannot be matched to the tag tree.",
        OrderGoesBack = "order_goes_back" => "The tag order goes back to an earlier page.",
        OrderPageUntagged = "order_page_untagged" => "No tagged text was found for this page.",
        OrderContentWithoutText = "order_content_without_text" => "Some tagged content has no matching text.",
        OrderReferenceRepeated = "order_reference_repeated" => "A text reference occurs twice in the tag tree.",
        OrderTextOmitted = "order_text_omitted" => "The tag tree omits some text.",
        OrderFollowsLayout = "order_follows_layout" => "Tagged text follows the estimated visual order.",
        OrderTextDiffers = "order_text_differs" => "The layout and tags contain different text.",
        OrderDiffers = "order_differs" => "The tag sequence differs from the estimated visual order.",
    }
}

codes! {
    /// Every repair an author can make.
    Fix, FIXES {
        Tags = "fix_tags" => "In Word or PowerPoint export as PDF with document structure tags enabled. Avoid Print to PDF. In current LaTeX enable tagging with \\DocumentMetadata{tagging=on} before \\documentclass.",
        Title = "fix_title" => "In Word or PowerPoint set Title in File > Info > Properties. In LaTeX set pdftitle with hyperref.",
        Language = "fix_language" => "Set the proofing language in Word or PowerPoint before export. In LaTeX set lang in \\DocumentMetadata.",
        TextLayer = "fix_text_layer" => "Replace pictures of writing with editable text in Word or PowerPoint. For a scan run OCR locally and proofread the text before exporting.",
        Headings = "fix_headings" => "Use Word heading styles starting at Heading 1, a PowerPoint title placeholder or LaTeX section commands. Keep each subheading one level below its parent.",
        ReadingOrder = "fix_reading_order" => "Compare the spoken order with the page. Use Word columns instead of floating boxes, the PowerPoint Reading Order pane or put LaTeX blocks in source order.",
    }
}

impl Finding {
    /// The English sentence with its parameters filled in. Every placeholder must be given and
    /// every parameter must be used, so a translated sentence gets exactly the same numbers.
    pub fn text<'a>(self, params: impl IntoIterator<Item = (&'a str, u32)>) -> String {
        let mut text = self.sentence().to_string();
        for (name, value) in params {
            let slot = format!("{{{name}}}");
            assert!(text.contains(&slot), "{} has no {slot}", self.code());
            text = text.replace(&slot, &value.to_string());
        }
        assert!(
            !text.contains('{'),
            "{} lacks a parameter: {text}",
            self.code()
        );
        text
    }
}

/// The English sentence of a finding named by its code, with its parameters filled in.
///
/// # Panics
///
/// When the code names no finding or the parameters do not match the sentence's placeholders.
pub fn finding_text<'a>(code: &str, params: impl IntoIterator<Item = (&'a str, u32)>) -> String {
    Finding::from_code(code)
        .unwrap_or_else(|| panic!("no finding is called {code}"))
        .text(params)
}

impl Report {
    fn add(
        &mut self,
        rule: &'static str,
        page: Option<u32>,
        status: &'static str,
        code: Finding,
        fix: Fix,
    ) {
        self.add_with(rule, page, status, code, BTreeMap::new(), fix);
    }

    fn add_with(
        &mut self,
        rule: &'static str,
        page: Option<u32>,
        status: &'static str,
        code: Finding,
        params: BTreeMap<&'static str, u32>,
        fix: Fix,
    ) {
        let fix_code = (status != "pass").then_some(fix);
        self.checks.push(Check {
            rule,
            page,
            status,
            message: code.text(params.iter().map(|(k, v)| (*k, *v))),
            fix: fix_code.map(Fix::sentence),
            code,
            params,
            fix_code,
        });
    }

    /// The report with every code, as the browser reads it.
    pub fn coded(&self) -> CodedReport<'_> {
        CodedReport {
            checks: self
                .checks
                .iter()
                .map(|c| CodedCheck {
                    rule: c.rule,
                    page: c.page,
                    status: c.status,
                    code: c.code,
                    params: &c.params,
                    message: &c.message,
                    fix_code: c.fix_code,
                    fix: c.fix,
                })
                .collect(),
        }
    }
}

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
    fn order(&self, tree: &Structure, page: u32, tagged: bool) -> (&'static str, Finding) {
        if !tagged {
            // untagged viewers may choose their own order even when drawing follows the page
            let code = if self.layout.is_empty() {
                Finding::OrderUntaggedNoText
            } else if self.drawn == self.layout {
                Finding::OrderUntaggedMatches
            } else {
                Finding::OrderUntaggedDiffers
            };
            return ("review", code);
        }
        if tree.incomplete || self.unmarked || self.layout.is_empty() {
            return ("review", Finding::OrderUnmatchedText);
        }
        if tree.backwards.contains(&page) {
            return ("fail", Finding::OrderGoesBack);
        }
        let Some(ids) = tree.ids.get(&page) else {
            return ("review", Finding::OrderPageUntagged);
        };
        let mut logical = String::new();
        let mut seen = HashSet::new();
        for id in ids {
            let Some(text) = self.tagged.get(id) else {
                return ("review", Finding::OrderContentWithoutText);
            };
            if !seen.insert(id) {
                return ("review", Finding::OrderReferenceRepeated);
            }
            logical.push_str(text);
        }
        if seen.len() != self.tagged.len() {
            return ("review", Finding::OrderTextOmitted);
        }
        if logical == self.layout {
            return ("pass", Finding::OrderFollowsLayout);
        }
        // layout can drop running furniture or add list markers
        let mut a: Vec<_> = logical.chars().collect();
        let mut b: Vec<_> = self.layout.chars().collect();
        a.sort_unstable();
        b.sort_unstable();
        if a != b {
            return ("review", Finding::OrderTextDiffers);
        }
        ("fail", Finding::OrderDiffers)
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
            Finding::TagsPresent,
            Finding::TagsMissing,
            Fix::Tags,
        ),
        (
            "title",
            has_title(&doc, catalog),
            Finding::TitlePresent,
            Finding::TitleMissing,
            Fix::Title,
        ),
        (
            "language",
            language,
            Finding::LanguagePresent,
            Finding::LanguageMissing,
            Fix::Language,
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
            gaps.entry(page).or_insert(BTreeMap::from([
                ("found", u32::from(level)),
                ("expected", u32::from(previous) + 1),
            ]));
        }
        previous = level;
    }
    for page in &model.pages {
        let p = Some(page.number);
        let row = by_page.entry(page.number).or_default();
        if row.unmarked || !row.tagged.is_empty() {
            report.add(
                "text-layer",
                p,
                "pass",
                Finding::TextLayerFound,
                Fix::TextLayer,
            );
        } else {
            report.add(
                "text-layer",
                p,
                "fail",
                Finding::TextLayerMissing,
                Fix::TextLayer,
            );
        }
        if let Some(gap) = gaps.get(&p) {
            report.add_with(
                "headings",
                p,
                "fail",
                Finding::HeadingsSkipped,
                gap.clone(),
                Fix::Headings,
            );
        } else if tree.headings.is_empty() {
            report.add("headings", p, "fail", Finding::HeadingsNone, Fix::Headings);
        } else if unclear {
            report.add(
                "headings",
                p,
                "review",
                Finding::HeadingsUnclear,
                Fix::Headings,
            );
        } else {
            report.add(
                "headings",
                p,
                "pass",
                Finding::HeadingsInOrder,
                Fix::Headings,
            );
        }
        let (status, code) = row.order(&tree, page.number, tagged);
        report.add("reading-order", p, status, code, Fix::ReadingOrder);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{Stream, dictionary};

    const TWO: &[u8] = b"/H1 <</MCID 8>> BDC BT /F1 24 Tf 30 700 Td (Introduction) Tj ET EMC\n/H2 <</MCID 2>> BDC BT /F1 16 Tf 30 580 Td (Overview) Tj ET EMC";
    const DRAWN_UPSIDE_DOWN: &[u8] =
        b"BT /F1 16 Tf 30 580 Td (Overview) Tj ET\nBT /F1 24 Tf 30 700 Td (Introduction) Tj ET";

    struct Pdf {
        pages: Vec<&'static [u8]>,
        /// role, page index (none leaves out `Pg`) and marked content id of each structure element
        kids: Vec<(&'static str, Option<usize>, i64)>,
        tree: bool,
        title: bool,
        language: bool,
    }

    impl Pdf {
        fn tagged(kids: &[(&'static str, Option<usize>, i64)]) -> Self {
            Pdf {
                pages: vec![TWO],
                kids: kids.to_vec(),
                tree: true,
                title: true,
                language: true,
            }
        }

        fn untagged(page: &'static [u8]) -> Self {
            Pdf {
                pages: vec![page],
                kids: Vec::new(),
                tree: false,
                title: false,
                language: false,
            }
        }

        fn bytes(&self) -> Vec<u8> {
            let mut doc = Document::with_version("1.7");
            let pages = doc.new_object_id();
            let font = doc.add_object(
                dictionary! {"Type"=>"Font","Subtype"=>"Type1","BaseFont"=>"Helvetica"},
            );
            let ids: Vec<ObjectId> = self
                .pages
                .iter()
                .map(|content| {
                    let content = doc.add_object(Stream::new(dictionary! {}, content.to_vec()));
                    doc.add_object(dictionary! {
                        "Type" => "Page", "Parent" => pages,
                        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                        "Resources" => dictionary! {"Font" => dictionary! {"F1" => font}},
                        "Contents" => content
                    })
                })
                .collect();
            let kids: Vec<Object> = ids.iter().map(|&id| id.into()).collect();
            let count = i64::try_from(kids.len()).unwrap();
            doc.objects.insert(
                pages,
                dictionary! {"Type"=>"Pages","Kids"=>kids,"Count"=>count}.into(),
            );
            let mut catalog = dictionary! {"Type"=>"Catalog","Pages"=>pages};
            if self.tree {
                let root = doc.new_object_id();
                let mut elements = Vec::<Object>::new();
                for &(role, page, mcid) in &self.kids {
                    let mut element =
                        dictionary! {"Type"=>"StructElem","S"=>role,"P"=>root,"K"=>mcid};
                    if let Some(page) = page {
                        element.set("Pg", ids[page]);
                    }
                    elements.push(doc.add_object(element).into());
                }
                doc.objects.insert(
                    root,
                    dictionary! {"Type"=>"StructTreeRoot","K"=>elements}.into(),
                );
                catalog.set("StructTreeRoot", root);
                catalog.set("MarkInfo", dictionary! {"Marked"=>true});
            }
            if self.language {
                catalog.set("Lang", Object::string_literal("en-GB"));
            }
            let catalog = doc.add_object(catalog);
            doc.trailer.set("Root", catalog);
            if self.title {
                let info =
                    doc.add_object(dictionary! {"Title"=>Object::string_literal("Course notes")});
                doc.trailer.set("Info", info);
            }
            let mut bytes = Vec::new();
            doc.save_to(&mut bytes).unwrap();
            bytes
        }
    }

    const LIST: &[u8] = b"/P <</MCID 8>> BDC BT /F1 12 Tf 30 700 Td (Heading words here) Tj ET EMC\n/L <</MCID 2>> BDC BT /F1 12 Tf 30 680 Td (1. first item) Tj ET EMC";
    const SECOND: &[u8] = b"/H2 <</MCID 4>> BDC BT /F1 16 Tf 30 700 Td (Summary) Tj ET EMC";

    /// The status each finding is given. A finding always has the same one, so a code that
    /// contradicts its status (a passing sentence on a failing page) is caught here.
    fn status_of(code: Finding) -> &'static str {
        use Finding::*;
        match code {
            TagsPresent | TitlePresent | LanguagePresent | TextLayerFound | HeadingsInOrder
            | OrderFollowsLayout => "pass",
            TagsMissing | TitleMissing | LanguageMissing | TextLayerMissing | HeadingsSkipped
            | HeadingsNone | OrderGoesBack | OrderDiffers => "fail",
            HeadingsUnclear
            | OrderUntaggedNoText
            | OrderUntaggedMatches
            | OrderUntaggedDiffers
            | OrderUnmatchedText
            | OrderPageUntagged
            | OrderContentWithoutText
            | OrderReferenceRepeated
            | OrderTextOmitted
            | OrderTextDiffers => "review",
        }
    }

    fn fix_of(rule: &str) -> Fix {
        match rule {
            "tags" => Fix::Tags,
            "title" => Fix::Title,
            "language" => Fix::Language,
            "text-layer" => Fix::TextLayer,
            "headings" => Fix::Headings,
            "reading-order" => Fix::ReadingOrder,
            _ => panic!("{rule}"),
        }
    }

    #[test]
    fn every_finding_comes_from_a_real_pdf_with_its_status_numbers_and_repair() {
        use Finding::*;
        let page = |a, b, c| [a, b, c];
        // name, file, findings of tags, title and language, then the text layer, headings and
        // reading order of each page
        type Case = (&'static str, Pdf, [Finding; 3], Vec<[Finding; 3]>);
        let cases: Vec<Case> = vec![
            (
                "in order",
                Pdf::tagged(&[("H1", Some(0), 8), ("H2", Some(0), 2)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsInOrder, OrderFollowsLayout)],
            ),
            (
                "tags read the page bottom up",
                Pdf::tagged(&[("H1", Some(0), 2), ("H2", Some(0), 8)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsInOrder, OrderDiffers)],
            ),
            (
                "a heading level skipped",
                Pdf::tagged(&[("H1", Some(0), 8), ("H3", Some(0), 2)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsSkipped, OrderFollowsLayout)],
            ),
            (
                "a tag names content that is not there",
                Pdf::tagged(&[("H1", Some(0), 8), ("H2", Some(0), 7)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(
                    TextLayerFound,
                    HeadingsInOrder,
                    OrderContentWithoutText,
                )],
            ),
            (
                "one text referenced twice",
                Pdf::tagged(&[("H1", Some(0), 8), ("H2", Some(0), 8)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(
                    TextLayerFound,
                    HeadingsInOrder,
                    OrderReferenceRepeated,
                )],
            ),
            (
                "a text left out of the tags",
                Pdf::tagged(&[("H1", Some(0), 8)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsInOrder, OrderTextOmitted)],
            ),
            (
                "a heading with no page",
                Pdf::tagged(&[("H1", Some(0), 8), ("H2", None, 2)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsUnclear, OrderUnmatchedText)],
            ),
            (
                "tags without headings",
                Pdf::tagged(&[("P", Some(0), 8), ("P", Some(0), 2)]),
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsNone, OrderFollowsLayout)],
            ),
            (
                "the layout reads a list marker the tags lack",
                Pdf {
                    pages: vec![LIST],
                    ..Pdf::tagged(&[("P", Some(0), 8), ("L", Some(0), 2)])
                },
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![page(TextLayerFound, HeadingsNone, OrderTextDiffers)],
            ),
            (
                "tags go back a page",
                Pdf {
                    pages: vec![TWO, SECOND],
                    ..Pdf::tagged(&[("H1", Some(1), 4), ("H2", Some(0), 8), ("H2", Some(0), 2)])
                },
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![
                    page(TextLayerFound, HeadingsInOrder, OrderGoesBack),
                    page(TextLayerFound, HeadingsInOrder, OrderGoesBack),
                ],
            ),
            (
                "a page the tags never reach",
                Pdf {
                    pages: vec![TWO, SECOND],
                    ..Pdf::tagged(&[("H1", Some(0), 8), ("H2", Some(0), 2)])
                },
                [TagsPresent, TitlePresent, LanguagePresent],
                vec![
                    page(TextLayerFound, HeadingsInOrder, OrderFollowsLayout),
                    page(TextLayerFound, HeadingsInOrder, OrderPageUntagged),
                ],
            ),
            (
                "untagged and drawn top down",
                Pdf::untagged(TWO),
                [TagsMissing, TitleMissing, LanguageMissing],
                vec![page(TextLayerFound, HeadingsNone, OrderUntaggedMatches)],
            ),
            (
                "untagged and drawn bottom up",
                Pdf::untagged(DRAWN_UPSIDE_DOWN),
                [TagsMissing, TitleMissing, LanguageMissing],
                vec![page(TextLayerFound, HeadingsNone, OrderUntaggedDiffers)],
            ),
            (
                "untagged with no text",
                Pdf::untagged(b"0 0 m 10 10 l S"),
                [TagsMissing, TitleMissing, LanguageMissing],
                vec![page(TextLayerMissing, HeadingsNone, OrderUntaggedNoText)],
            ),
        ];
        let mut produced = HashSet::new();
        for (name, pdf, document, pages) in cases {
            let report = check_pdf(&pdf.bytes()).unwrap();
            let mut expected: Vec<(&str, Option<u32>, Finding)> = ["tags", "title", "language"]
                .into_iter()
                .zip(document)
                .map(|(r, c)| (r, None, c))
                .collect();
            for (n, codes) in (1..).zip(pages) {
                for (rule, code) in ["text-layer", "headings", "reading-order"]
                    .into_iter()
                    .zip(codes)
                {
                    expected.push((rule, Some(n), code));
                }
            }
            let found: Vec<_> = report
                .checks
                .iter()
                .map(|c| (c.rule, c.page, c.code))
                .collect();
            assert_eq!(found, expected, "{name}");
            for c in &report.checks {
                produced.insert(c.code);
                assert_eq!(c.status, status_of(c.code), "{name}: {:?}", c.code);
                let fix = (c.status != "pass").then(|| fix_of(c.rule));
                assert_eq!(c.fix_code, fix, "{name}: {:?}", c.code);
                assert_eq!(c.fix, fix.map(Fix::sentence), "{name}: {:?}", c.code);
                assert_eq!(
                    c.message,
                    c.code.text(c.params.iter().map(|(k, v)| (*k, *v)))
                );
                let params: Vec<_> = c.params.iter().map(|(k, v)| (*k, *v)).collect();
                if c.code != HeadingsSkipped {
                    assert_eq!(params, [], "{name}: {:?}", c.code);
                }
            }
            // the numbers a translated sentence needs come from the real heading levels
            let skipped: Vec<_> = report
                .checks
                .iter()
                .filter(|c| c.code == HeadingsSkipped)
                .map(|c| (c.page, c.message.as_str()))
                .collect();
            match name {
                "a heading level skipped" => assert_eq!(
                    skipped,
                    [(
                        Some(1),
                        "Found H3 where H2 or a higher heading was expected."
                    )]
                ),
                _ => assert_eq!(skipped, [], "{name}"),
            }
        }
        let missing: Vec<_> = Finding::ALL
            .iter()
            .filter(|c| !produced.contains(*c))
            .collect();
        assert_eq!(
            missing,
            Vec::<&Finding>::new(),
            "no PDF here produces these findings"
        );
    }

    /// The parameter names of a finding's sentence, sorted. Panics on a brace that opens no
    /// `{name}` placeholder, since `Finding::text` would then panic inside `check_pdf`.
    fn placeholders(code: &str, sentence: &str) -> Vec<String> {
        let mut names = Vec::new();
        let mut rest = sentence;
        while let Some(open) = rest.find('{') {
            let close = rest[open..]
                .find('}')
                .unwrap_or_else(|| panic!("{code} has an unclosed brace"));
            let name = &rest[open + 1..open + close];
            assert!(
                !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
                "{code} has a brace that is not a placeholder: {{{name}}}"
            );
            names.push(name.to_string());
            rest = &rest[open + close + 1..];
        }
        assert!(!rest.contains('}'), "{code} has a stray closing brace");
        names.sort_unstable();
        names
    }

    #[test]
    fn every_code_is_unique_and_has_a_sentence() {
        let mut seen = HashSet::new();
        for (code, text) in FINDINGS.iter().chain(FIXES) {
            assert!(seen.insert(*code), "{code} twice");
            assert!(text.ends_with('.'), "{code}");
            assert!(code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
        }
        // every brace in a finding opens a placeholder that a number fills, so no sentence can
        // make check_pdf panic; repairs are never filled in and may quote LaTeX braces
        for finding in Finding::ALL {
            let names = placeholders(finding.code(), finding.sentence());
            let params = names.iter().map(|n| (n.as_str(), 7));
            assert!(!finding.text(params).contains(['{', '}']), "{finding:?}");
        }
        assert_eq!(seen.len(), 30);
        for finding in Finding::ALL {
            assert_eq!(Finding::from_code(finding.code()), Some(*finding));
        }
        assert_eq!(Finding::from_code("order_differ"), None);
    }

    #[test]
    #[should_panic(expected = "no finding is called order_differ")]
    fn an_unknown_code_is_refused_rather_than_shown() {
        finding_text("order_differ", []);
    }

    #[test]
    #[should_panic(expected = "headings_skipped lacks a parameter")]
    fn a_sentence_missing_a_number_is_refused() {
        finding_text("headings_skipped", [("found", 3)]);
    }

    #[test]
    #[should_panic(expected = "title_missing has no {found}")]
    fn a_number_the_sentence_does_not_use_is_refused() {
        // a translated sentence would show a number the English one drops, so they would disagree
        finding_text("title_missing", [("found", 1)]);
    }

    /// FNV-1a, enough to notice any change to the sentences.
    fn digest(table: &[(&str, &str)]) -> u64 {
        let mut hash = 0xcbf2_9ce4_8422_2325_u64;
        for (code, text) in table {
            for byte in code.bytes().chain([0]).chain(text.bytes()).chain([0]) {
                hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
            }
        }
        hash
    }

    #[test]
    fn the_command_line_sentences_are_unchanged() {
        // `zacess check` prints these sentences and its JSON is documented, so a reworded
        // sentence or a repair paired with the wrong code is a deliberate change to that output.
        // Update the numbers only alongside the documentation and the browser's catalogue.
        assert_eq!(
            (digest(FINDINGS), digest(FIXES)),
            (0x60f6_f48b_fa74_4eb8, 0x8c5a_dde8_f3a8_fd5d),
            "{FINDINGS:#?}\n{FIXES:#?}"
        );
    }

    #[test]
    fn the_browser_knows_every_code() {
        // the web app types its report with these unions, so a code added here must be added there
        let types = include_str!("../../../../../apps/web/src/core/types.ts");
        for (name, table) in [("PdfFindingCode", FINDINGS), ("PdfFixCode", FIXES)] {
            let start = types.find(&format!("export type {name} =")).unwrap();
            let union = &types[start..start + types[start..].find(';').unwrap()];
            let mut listed: Vec<_> = union.split('"').skip(1).step_by(2).collect();
            let mut codes: Vec<_> = table.iter().map(|(c, _)| *c).collect();
            listed.sort_unstable();
            codes.sort_unstable();
            assert_eq!(listed, codes, "{name}");
        }

        // PdfFinding types each code's params, so its names must be the sentence's placeholders
        let start = types.find("export type PdfFinding =").unwrap();
        let block = &types[start..start + types[start..].find("\n\n").unwrap()];
        let mut excluded = Vec::new();
        let mut typed = 0;
        for line in block.lines().filter(|l| l.trim_start().starts_with('|')) {
            let quoted: Vec<_> = line.split('"').skip(1).step_by(2).collect();
            for code in &quoted {
                assert!(
                    Finding::from_code(code).is_some(),
                    "PdfFinding names {code}"
                );
            }
            if line.contains("Exclude<PdfFindingCode") {
                assert!(line.contains("params: Record<string, never>"), "{line}");
                excluded.extend(quoted);
                continue;
            }
            let [code] = quoted[..] else {
                panic!("one code per PdfFinding line: {line}")
            };
            let fields = line
                .split("params: {")
                .nth(1)
                .and_then(|s| s.split('}').next());
            let mut names: Vec<_> = fields
                .unwrap_or_else(|| panic!("{code} lacks params"))
                .split(';')
                .filter_map(|f| f.split(':').next().map(str::trim))
                .filter(|n| !n.is_empty())
                .map(str::to_string)
                .collect();
            names.sort_unstable();
            let finding = Finding::from_code(code).unwrap();
            assert_eq!(names, placeholders(code, finding.sentence()), "{code}");
            typed += 1;
        }
        // every finding with numbers gets its own line and only those are left out of the rest
        let mut with_numbers: Vec<_> = Finding::ALL
            .iter()
            .filter(|f| f.sentence().contains('{'))
            .map(|f| f.code())
            .collect();
        excluded.sort_unstable();
        with_numbers.sort_unstable();
        assert_eq!(excluded, with_numbers);
        assert_eq!(typed, with_numbers.len());
    }

    #[test]
    fn the_sentence_comes_from_the_code_and_its_numbers() {
        let mut report = Report { checks: Vec::new() };
        report.add_with(
            "headings",
            Some(2),
            "fail",
            Finding::HeadingsSkipped,
            BTreeMap::from([("found", 3), ("expected", 2)]),
            Fix::Headings,
        );
        report.add("title", None, "pass", Finding::TitlePresent, Fix::Title);
        let head = Fix::Headings.sentence();
        let [skipped, title] = &report.checks[..] else {
            panic!()
        };
        assert_eq!(
            skipped.message,
            "Found H3 where H2 or a higher heading was expected."
        );
        assert_eq!(skipped.fix, Some(head));
        assert_eq!(skipped.fix_code, Some(Fix::Headings));
        // a passing check needs no repair
        assert_eq!((title.fix, title.fix_code), (None, None));

        // the command line's JSON keeps its shape and the browser's carries the codes
        let plain = serde_json::to_value(&report).unwrap();
        assert_eq!(
            plain["checks"][0],
            serde_json::json!({"rule":"headings","page":2,"status":"fail",
                "message":"Found H3 where H2 or a higher heading was expected.","fix":head})
        );
        let coded = serde_json::to_value(report.coded()).unwrap();
        assert_eq!(
            coded["checks"][0],
            serde_json::json!({"rule":"headings","page":2,"status":"fail","code":"headings_skipped",
                "params":{"expected":2,"found":3},
                "message":"Found H3 where H2 or a higher heading was expected.",
                "fix_code":"fix_headings","fix":head})
        );
        assert_eq!(coded["checks"][1]["params"], serde_json::json!({}));
        assert_eq!(coded["checks"][1]["fix_code"], serde_json::Value::Null);
    }
}
