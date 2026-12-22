//! SmartArt diagrams, read from the diagram's own data model as a captioned nested list.
//!
//! The data model holds every point of the diagram and the connections between them. A `parOf`
//! connection, which is also what a connection without a type means, makes its target a child of
//! its source. Its order says where among the siblings it goes. The drawing PowerPoint and Word
//! keep beside it is only a picture of the same text, so it is never read.

use super::{
    escape,
    xml::{Parts, attr, parse},
};
use roxmltree::Node;
use std::collections::{HashMap, HashSet};

/// Lists nest no deeper than this. Deeper points join the deepest level, in order.
const MAX_DEPTH: usize = 8;

fn name<'a>(node: Node<'a, '_>) -> &'a str {
    node.tag_name().name()
}

/// The text of a point, with its paragraphs joined by spaces.
fn point_text(point: Node<'_, '_>) -> String {
    let Some(body) = point.children().find(|n| name(*n) == "t") else {
        return String::new();
    };
    let mut words = Vec::new();
    for paragraph in body.children().filter(|n| name(*n) == "p") {
        let text: String = paragraph
            .descendants()
            .filter(|n| name(*n) == "t")
            .filter_map(|n| n.text())
            .collect();
        if !text.trim().is_empty() {
            words.push(text.split_whitespace().collect::<Vec<_>>().join(" "));
        }
    }
    words.join(" ")
}

/// The points of a data model in reading order, each with its depth.
fn outline(xml: &str) -> Result<Vec<(usize, String)>, String> {
    let doc = parse(xml)?;
    let mut kinds = HashMap::new();
    let mut texts = HashMap::new();
    let mut roots = Vec::new();
    for point in doc.descendants().filter(|n| name(*n) == "pt") {
        if let Some(id) = attr(point, "modelId") {
            let kind = attr(point, "type").unwrap_or("node");
            if kind == "doc" {
                roots.push(id);
            }
            kinds.insert(id, kind);
            texts.insert(id, point);
        }
    }
    let mut children: HashMap<&str, Vec<(u32, usize, &str)>> = HashMap::new();
    for (position, link) in doc.descendants().filter(|n| name(*n) == "cxn").enumerate() {
        if !matches!(attr(link, "type"), None | Some("parOf")) {
            continue;
        }
        let (Some(source), Some(target)) = (attr(link, "srcId"), attr(link, "destId")) else {
            continue;
        };
        let order = attr(link, "srcOrd")
            .and_then(|v| v.parse().ok())
            .unwrap_or(u32::MAX);
        children
            .entry(source)
            .or_default()
            .push((order, position, target));
    }
    for list in children.values_mut() {
        list.sort_unstable();
    }
    let mut out = Vec::new();
    // a connection back to an earlier point would loop, so each point is visited once
    let mut seen = HashSet::new();
    // the stack holds points still to visit with their depth, the next one on top
    let mut stack: Vec<(&str, usize)> = roots.iter().rev().map(|id| (*id, 0)).collect();
    while let Some((id, depth)) = stack.pop() {
        if !seen.insert(id) {
            continue;
        }
        let mut below = depth;
        if matches!(kinds.get(id), Some(&("node" | "asst"))) {
            let text = texts.get(id).map(|p| point_text(*p)).unwrap_or_default();
            // a point with no text passes its children up to its own level
            if !text.is_empty() {
                out.push((depth.min(MAX_DEPTH - 1), text));
                below = depth + 1;
            }
        }
        if let Some(list) = children.get(id) {
            stack.extend(list.iter().rev().map(|(_, _, target)| (*target, below)));
        }
    }
    Ok(out)
}

/// The points as nested HTML lists.
fn list(items: &[(usize, String)]) -> String {
    let mut html = String::new();
    let mut open = 0usize;
    for (depth, text) in items {
        let depth = (*depth).min(open);
        while open > depth + 1 {
            html.push_str("</li></ul>");
            open -= 1;
        }
        if open == depth + 1 {
            html.push_str("</li>");
        } else {
            html.push_str("<ul>");
            open += 1;
        }
        html.push_str("<li>");
        html.push_str(&escape(text));
    }
    for _ in 0..open {
        html.push_str("</li></ul>");
    }
    html
}

/// How far above a `relIds` element its frame may sit. A `Fallback` is looked for as far up.
/// The frame is three elements up in every file PowerPoint and Word write. The climb is capped
/// so that many references deep in a crafted part cost no more than the part's size.
const CLIMB: usize = 8;

/// How many children of a frame are searched for its alternative text. It comes first in a slide's
/// frame and within the first eight in a Word drawing. The cap keeps a crafted frame with many
/// children from being searched again for every reference inside it.
const LOOK: usize = 16;

/// The frame around a `relIds` element. `None` when the element sits in the `Fallback` of an
/// alternative content block: a reader that knows diagrams takes its `Choice`, so the diagram would
/// come out twice.
fn frame<'a, 'i>(ids: Node<'a, 'i>) -> Option<Option<Node<'a, 'i>>> {
    let mut found = None;
    for n in ids.ancestors().skip(1).take(CLIMB) {
        match name(n) {
            "Fallback" => return None,
            "graphicFrame" | "inline" | "anchor" if found.is_none() => found = Some(n),
            _ => (),
        }
    }
    Some(found)
}

/// The alternative text of a diagram's own frame, which is the nearest thing it has to a title.
fn caption<'a>(frame: Option<Node<'a, '_>>) -> Option<&'a str> {
    let first = |n: Node<'a, '_>| n.children().take(LOOK).filter(|c| c.is_element());
    let alt = first(frame?).find_map(|n| match name(n) {
        "docPr" => Some(n),
        "nvGraphicFramePr" => first(n).find(|c| name(*c) == "cNvPr"),
        _ => None,
    })?;
    attr(alt, "descr")
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .or_else(|| attr(alt, "title").map(str::trim))
        .filter(|t| !t.is_empty())
}

/// The list a data model gives. It is empty when the part is not a data model that can be read.
/// Only the archive and node limits stop the whole file: one broken diagram leaves the rest.
fn model(bytes: Vec<u8>) -> Result<String, String> {
    #[cfg(test)]
    PARSED.with(|n| n.set(n.get() + 1));
    let Ok(xml) = String::from_utf8(bytes) else {
        return Ok(String::new());
    };
    match outline(&xml) {
        Ok(items) if !items.is_empty() => Ok(list(&items)),
        Err(e) if e.contains("nodes limit") => Err(e),
        _ => Ok(String::new()),
    }
}

#[cfg(test)]
thread_local! {
    /// How many data models this thread has parsed, so a test can tell a reuse from a second read.
    pub(crate) static PARSED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The diagrams of one package. A data model that many frames point at is parsed once.
#[derive(Default)]
pub(crate) struct Diagrams {
    /// The list each data model gives with the size of its part, by path.
    lists: HashMap<String, (String, usize)>,
}

impl Diagrams {
    /// The HTML for the diagram a `relIds` element points at. Any other node gives nothing.
    /// `targets` holds the part's own relationships.
    pub(crate) fn read(
        &mut self,
        parts: &mut Parts<'_>,
        targets: &HashMap<String, String>,
        ids: Node<'_, '_>,
    ) -> Result<String, String> {
        if name(ids) != "relIds" {
            return Ok(String::new());
        }
        let Some(frame) = frame(ids) else {
            return Ok(String::new());
        };
        let Some(path) = attr(ids, "dm").and_then(|id| targets.get(id)) else {
            return Ok(String::new());
        };
        // what reading the part has already cost the budget
        let mut paid = 0;
        if !self.lists.contains_key(path) {
            if parts.zip.index_for_name(path).is_none() {
                return Ok(String::new());
            }
            let bytes = parts.bytes(path)?;
            paid = bytes.len();
            self.lists.insert(path.clone(), (model(bytes)?, paid));
        }
        let (items, size) = &self.lists[path];
        let figure = if items.is_empty() {
            String::new()
        } else {
            // without alternative text the figure has no caption, since a fallback would be a
            // word in one language inside a document read in any
            let caption = caption(frame)
                .map(|text| format!("<figcaption>{}</figcaption>", escape(text)))
                .unwrap_or_default();
            format!("<figure>{caption}{items}</figure>")
        };
        // each reference costs the budget the larger of its part and its figure. A reuse then
        // costs what reading the part again would, while a long caption copied into many figures
        // is paid for too, so no number of references makes more HTML than the archive limit
        let cost = figure.len().max(*size) - paid;
        parts.left = parts.left.checked_sub(cost).ok_or("archive too large")?;
        Ok(figure)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(points: &str, links: &str) -> String {
        format!(
            "<dgm:dataModel xmlns:dgm='D' xmlns:a='A'><dgm:ptLst>{points}</dgm:ptLst><dgm:cxnLst>{links}</dgm:cxnLst></dgm:dataModel>"
        )
    }

    fn point(id: &str, text: &str) -> String {
        format!(
            "<dgm:pt modelId='{id}'><dgm:t><a:p><a:r><a:t>{text}</a:t></a:r></a:p></dgm:t></dgm:pt>"
        )
    }

    fn link(source: &str, target: &str, order: u32) -> String {
        format!(
            "<dgm:cxn modelId='c{source}{target}' srcId='{source}' destId='{target}' srcOrd='{order}'/>"
        )
    }

    #[test]
    fn connections_give_the_order_and_the_nesting() {
        let points = format!(
            "<dgm:pt modelId='0' type='doc'/>{}{}{}{}<dgm:pt modelId='s' type='sibTrans'/><dgm:pt modelId='p' type='pres'/>",
            point("b", "Term two"),
            point("a", "Term one"),
            point("a2", "Signals"),
            point("a1", "Circuits &lt;b&gt;"),
        );
        // two paragraphs of one point read as one line
        let points = format!(
            "{points}<dgm:pt modelId='z'><dgm:t><a:p><a:r><a:t>Last</a:t></a:r></a:p><a:p><a:r><a:t>word</a:t></a:r></a:p></dgm:t></dgm:pt>"
        );
        // the file lists points and links out of order, so only the link order counts
        let links = [
            // a link with no order goes after its ordered siblings, even listed before them
            "<dgm:cxn modelId='y' srcId='0' destId='z'/>".into(),
            link("a", "a2", 1),
            link("0", "b", 1),
            link("a", "a1", 0),
            link("0", "a", 0),
            "<dgm:cxn modelId='x' type='presOf' srcId='a' destId='p'/>".into(),
        ]
        .concat();
        let items = outline(&data(&points, &links)).unwrap();
        assert_eq!(
            list(&items),
            "<ul><li>Term one<ul><li>Circuits &lt;b&gt;</li><li>Signals</li></ul></li><li>Term two</li><li>Last word</li></ul>"
        );
    }

    #[test]
    fn loops_and_deep_chains_end() {
        let mut points = String::from("<dgm:pt modelId='0' type='doc'/>");
        let mut links = link("0", "n0", 0);
        for i in 0..40 {
            points.push_str(&point(&format!("n{i}"), &format!("Step {i}")));
            links.push_str(&link(&format!("n{i}"), &format!("n{}", i + 1), 0));
        }
        // the last point leads back to the first
        points.push_str(&point("n40", "Last"));
        links.push_str(&link("n40", "n0", 0));
        let items = outline(&data(&points, &links)).unwrap();
        assert_eq!(items.len(), 41);
        assert_eq!(items[40], (MAX_DEPTH - 1, "Last".into()));
        let html = list(&items);
        assert_eq!(html.matches("<ul>").count(), MAX_DEPTH);
        assert_eq!(html.matches("</ul>").count(), MAX_DEPTH);
    }

    #[test]
    fn diagrams_stand_where_they_are_placed() {
        let read = |name: &str| {
            std::fs::read(format!(
                "{}/../../tests/fixtures/{name}",
                env!("CARGO_MANIFEST_DIR")
            ))
            .unwrap()
        };
        let list = "<figure><figcaption>Course structure</figcaption><ul><li>Term one<ul>\
            <li>Circuits</li><li>Signals</li></ul></li><li>Term two<ul><li>Control</li>\
            <li>Project</li></ul></li></ul></figure>";
        let slides = crate::read_package(&read("diagram.pptx"), "pptx")
            .unwrap()
            .html();
        assert!(
            slides.ends_with(&format!("<p>The year has two terms.</p>{list}")),
            "{slides}"
        );
        let page = crate::read_package(&read("diagram.docx"), "docx")
            .unwrap()
            .html();
        assert!(page.ends_with(list), "{page}");
        // the rich text reader in the browser gets the same list on its own
        assert_eq!(crate::word_diagrams(&read("diagram.docx")).unwrap(), list);
        assert_eq!(crate::word_diagrams(&read("visits.docx")).unwrap(), "");
    }

    // a data model in the shape PowerPoint and Word write, with the points and connections that
    // only lay the diagram out. Real files leave their text empty, so text is put in them here to
    // show that none of it is read
    #[test]
    fn a_real_data_model_reads_only_its_own_points() {
        let empty =
            "<dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang='en-GB'/></a:p></dgm:t>";
        let said = |words: &str| {
            format!(
                "<dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang='en-GB'/><a:t>{words}</a:t></a:r></a:p></dgm:t>"
            )
        };
        let point = |id: &str, kind: &str, extra: &str, body: &str| {
            format!(
                "<dgm:pt modelId='{{{id}}}'{kind}{extra}><dgm:prSet/><dgm:spPr/>{body}</dgm:pt>"
            )
        };
        let points = [
            point(
                "D",
                " type='doc'",
                "",
                &format!(
                    "<dgm:prSet loTypeId='urn:microsoft.com/office/officeart/2005/8/layout/hierarchy2'/>{}",
                    said("Doc leak")
                ),
            ),
            point("A", "", "", &said("Plan &amp; do")),
            point("B", "", "", &said("&lt;script&gt;alert(1)&lt;/script&gt;")),
            point("C", "", "", &said("Review")),
            point("T1", " type='parTrans'", " cxnId='{X1}'", &said("Transition leak")),
            point("S1", " type='sibTrans'", " cxnId='{X1}'", &said("Sibling leak")),
            point("P0", " type='pres'", "", &said("Pres leak")),
            point("P1", " type='pres'", "", empty),
        ]
        .concat();
        let links = "<dgm:cxn modelId='{X1}' srcId='{D}' destId='{A}' srcOrd='0' destOrd='0' parTransId='{T1}' sibTransId='{S1}'/>\
            <dgm:cxn modelId='{X2}' srcId='{D}' destId='{C}' srcOrd='1' destOrd='0'/>\
            <dgm:cxn modelId='{X3}' srcId='{A}' destId='{B}' srcOrd='0' destOrd='0'/>\
            <dgm:cxn modelId='{X4}' type='presOf' srcId='{A}' destId='{P1}' srcOrd='0' destOrd='0'/>\
            <dgm:cxn modelId='{X5}' type='presParOf' srcId='{P0}' destId='{P1}' srcOrd='0' destOrd='0'/>\
            <dgm:cxn modelId='{X6}' type='presOf' srcId='{D}' destId='{P0}' srcOrd='0' destOrd='0'/>\
            <dgm:cxn modelId='{X7}' type='presOf' srcId='{B}' destId='{C}' srcOrd='0' destOrd='0'/>\
            <dgm:cxn modelId='{X8}' srcId='{C}' destId='{P0}' srcOrd='0' destOrd='0'/>\
            <dgm:cxn modelId='{X9}' srcId='{C}' destId='{T1}' srcOrd='1' destOrd='0'/>\
            <dgm:cxn modelId='{XA}' srcId='{C}' destId='{S1}' srcOrd='2' destOrd='0'/>";
        let xml = format!(
            "<dgm:dataModel xmlns:dgm='http://schemas.openxmlformats.org/drawingml/2006/diagram' \
             xmlns:a='http://schemas.openxmlformats.org/drawingml/2006/main'><dgm:ptLst>{points}</dgm:ptLst>\
             <dgm:cxnLst>{links}</dgm:cxnLst><dgm:bg/><dgm:whole/><dgm:extLst><a:ext uri='U'>\
             <dsp:dataModelExt xmlns:dsp='S' relId='rId6' minVer='M'/></a:ext></dgm:extLst></dgm:dataModel>"
        );
        // a link that only presents a point never moves it, so Review stays a top level point.
        // A parent link that reaches a pres or transition point still keeps that point's text out
        assert_eq!(
            model(xml.into_bytes()).unwrap(),
            "<ul><li>Plan &amp; do<ul><li>&lt;script&gt;alert(1)&lt;/script&gt;</li></ul></li><li>Review</li></ul>"
        );
    }

    #[test]
    fn the_caption_comes_from_the_diagram_s_own_frame() {
        let caption_of = |xml: &str| {
            let doc = parse(xml).unwrap();
            let ids = doc.descendants().find(|n| name(*n) == "relIds").unwrap();
            frame(ids).map(|f| caption(f).map(str::to_string))
        };
        let graphic =
            "<a:graphic><a:graphicData><dgm:relIds r:dm='d'/></a:graphicData></a:graphic>";
        let slide = |frame: &str| {
            format!(
                "<p:sld xmlns:p='P' xmlns:a='A' xmlns:r='R' xmlns:dgm='D' xmlns:mc='MC'><p:cSld><p:spTree>\
                 <p:nvGrpSpPr><p:cNvPr id='1' name='' descr='Tree'/></p:nvGrpSpPr>{frame}</p:spTree></p:cSld></p:sld>"
            )
        };
        let framed = |alt: &str| {
            format!(
                "<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id='4' name='Diagram 3' {alt}/></p:nvGraphicFramePr>{graphic}</p:graphicFrame>"
            )
        };
        assert_eq!(
            caption_of(&slide(&framed("descr=' &lt;b&gt;&amp; ' title='Title'"))),
            Some(Some("<b>&".into()))
        );
        assert_eq!(
            caption_of(&slide(&framed("descr=' ' title='Title'"))),
            Some(Some("Title".into()))
        );
        assert_eq!(caption_of(&slide(&framed(""))), Some(None));
        // blank alt text gives no caption at all, since an empty one is still announced
        assert_eq!(
            caption_of(&slide(&framed("descr=' ' title=' '"))),
            Some(None)
        );
        // a frame inside another frame takes its own alt text
        assert_eq!(
            caption_of(&slide(&format!(
                "<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id='3' name='Outer' descr='Outer'/></p:nvGraphicFramePr>\
                 <a:graphic><a:graphicData>{}</a:graphicData></a:graphic></p:graphicFrame>",
                framed("descr='Inner'")
            ))),
            Some(Some("Inner".into()))
        );
        // a reference with no frame of its own takes no alt text from the tree around it
        assert_eq!(caption_of(&slide(graphic)), Some(None));
        // a Word drawing keeps its alt text beside the extent
        let page = format!(
            "<w:body xmlns:w='W' xmlns:wp='WP' xmlns:a='A' xmlns:r='R' xmlns:dgm='D'><w:p><w:r><w:drawing>\
             <wp:anchor><wp:simplePos/><wp:positionH/><wp:positionV/><wp:extent/><wp:wrapNone/>\
             <wp:docPr id='1' name='Diagram 1' descr='Course'/>{graphic}</wp:anchor></w:drawing></w:r></w:p></w:body>"
        );
        assert_eq!(caption_of(&page), Some(Some("Course".into())));
        // a reader that knows diagrams takes the choice, so the fallback is passed over
        let alternative = slide(&format!(
            "<mc:AlternateContent><mc:Choice Requires='dgm'>{}</mc:Choice><mc:Fallback>{}</mc:Fallback></mc:AlternateContent>",
            framed("descr='Choice'"),
            framed("descr='Fallback'")
        ));
        let doc = parse(&alternative).unwrap();
        let found: Vec<_> = doc
            .descendants()
            .filter(|n| name(*n) == "relIds")
            .map(|ids| frame(ids).map(|f| caption(f).unwrap_or_default()))
            .collect();
        assert_eq!(found, vec![Some("Choice"), None]);
    }

    #[test]
    fn a_point_without_text_hands_its_children_up() {
        let points = format!(
            "<dgm:pt modelId='0' type='doc'/><dgm:pt modelId='e'/>{}",
            point("c", "Child")
        );
        let links = [link("0", "e", 0), link("e", "c", 0)].concat();
        assert_eq!(
            outline(&data(&points, &links)).unwrap(),
            vec![(0, "Child".to_string())]
        );
    }
}
