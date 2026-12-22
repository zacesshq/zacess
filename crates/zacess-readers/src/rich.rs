//! RTF with its headings and lists kept.
//!
//! The RTF parser decodes text well, with code pages, Unicode and symbol fonts, but it does not say
//! which paragraph style or list a paragraph belongs to. So the file is scanned once here for the
//! paragraph properties alone, a short numbered mark is written in at the end of every paragraph
//! and the parser then reads the marked file. Each mark tells which properties the text before it
//! had. Anything the scan cannot follow makes it give up. The text is then read flat as before.

use super::escape;
use rtf_parser_tt::{Part, RtfDocument, TextOptions};
use std::collections::HashMap;

/// Groups nest no deeper than this in real files. A deeper file is read flat.
const MAX_DEPTH: usize = 1_000;
/// More paragraphs than this are read flat, which keeps the marked copy small.
const MAX_PARAGRAPHS: usize = 200_000;
/// Real stylesheets hold a few hundred styles.
const MAX_STYLES: usize = 10_000;
/// The longest style name kept, in bytes.
const MAX_NAME: usize = 256;
/// The outline level Word gives body text, which no heading has.
const BODY_TEXT: i32 = 9;

// private use characters that no font gives a meaning to. A file that holds them already can only
// move its own text between paragraphs, never add markup, because every piece is escaped
const MARK_START: char = '\u{f8f0}';
const MARK_END: char = '\u{f8f1}';

#[derive(Debug, Clone, Copy, PartialEq)]
enum Destination {
    Body,
    Skip,
    ListText,
    StyleSheet,
    Style,
}

#[derive(Debug, Clone, Copy)]
struct State {
    destination: Destination,
    style: i32,
    outline: Option<i32>,
    listed: bool,
    level: i32,
    /// Inside a table, where text is read as plain lines as before.
    table: bool,
    /// Where the group opened, so a list number group can be cut out whole.
    opened: usize,
}

impl State {
    fn reset(&mut self) {
        self.style = 0;
        self.outline = None;
        self.listed = false;
        self.level = 0;
        self.table = false;
    }
}

#[derive(Debug, Default, Clone)]
struct Style {
    id: i32,
    paragraph: bool,
    outline: Option<i32>,
    based: Option<i32>,
    name: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Paragraph {
    style: i32,
    outline: Option<i32>,
    /// The list level and whether the list is numbered.
    list: Option<(usize, bool)>,
}

enum Token<'a> {
    Open,
    Close,
    Word(&'a [u8], Option<i32>),
    Star,
    Par,
    Text(u8),
}

struct Lexer<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Lexer<'a> {
    fn next(&mut self) -> Option<(usize, Token<'a>)> {
        let start = self.at;
        let byte = *self.bytes.get(self.at)?;
        self.at += 1;
        let token = match byte {
            b'{' => Token::Open,
            b'}' => Token::Close,
            b'\\' => {
                let Some(&next) = self.bytes.get(self.at) else {
                    return Some((start, Token::Text(byte)));
                };
                if next.is_ascii_alphabetic() {
                    self.word()
                } else {
                    self.at += 1;
                    match next {
                        b'*' => Token::Star,
                        b'\r' | b'\n' => Token::Par,
                        b'\'' => {
                            self.at = (self.at + 2).min(self.bytes.len());
                            Token::Text(b'\'')
                        }
                        other => Token::Text(other),
                    }
                }
            }
            other => Token::Text(other),
        };
        Some((start, token))
    }

    fn word(&mut self) -> Token<'a> {
        let name_start = self.at;
        while self.bytes.get(self.at).is_some_and(u8::is_ascii_alphabetic) {
            self.at += 1;
        }
        let name = &self.bytes[name_start..self.at];
        let number_start = self.at;
        if self.bytes.get(self.at) == Some(&b'-') {
            self.at += 1;
        }
        while self.bytes.get(self.at).is_some_and(u8::is_ascii_digit) {
            self.at += 1;
        }
        // a number too long for the field reads as no number at all
        let value = std::str::from_utf8(&self.bytes[number_start..self.at])
            .ok()
            .and_then(|s| s.parse::<i32>().ok());
        if self.bytes.get(self.at) == Some(&b' ') {
            self.at += 1;
        }
        // binary data is skipped by its length so its bytes are never read as control words
        if name == b"bin" {
            let skip = usize::try_from(value.unwrap_or(0)).unwrap_or(0);
            self.at = self.at.saturating_add(skip).min(self.bytes.len());
        }
        Token::Word(name, value)
    }
}

/// Destinations whose text is never body text, beyond the ones marked with `\*`.
const SKIPPED: &[&[u8]] = &[
    b"fonttbl",
    b"colortbl",
    b"filetbl",
    b"info",
    b"header",
    b"headerl",
    b"headerr",
    b"headerf",
    b"footer",
    b"footerl",
    b"footerr",
    b"footerf",
    b"footnote",
    b"pict",
    b"object",
    b"objdata",
    b"objclass",
    b"nonshppict",
    b"listtable",
    b"listoverridetable",
    b"revtbl",
    b"rsidtbl",
    b"fldinst",
    b"sp",
    b"tc",
    b"xe",
    b"bkmkstart",
    b"bkmkend",
    b"do",
    b"datafield",
    b"template",
    b"userprops",
    b"docvar",
    b"pntxta",
    b"pntxtb",
    b"generator",
    b"themedata",
    b"colorschememapping",
    b"latentstyles",
    b"datastore",
    b"xmlnstbl",
    b"pgdsctbl",
    b"mmathPr",
    b"upr",
];

struct Scan {
    paragraphs: Vec<Paragraph>,
    styles: HashMap<i32, Style>,
    /// Where each mark goes, by byte offset, with its paragraph number.
    marks: Vec<(usize, usize)>,
    /// The list number groups to cut out, as byte ranges. The list itself numbers its items, so
    /// a group is kept as text only in a table cell.
    cuts: Vec<(usize, usize)>,
}

fn scan(bytes: &[u8]) -> Option<Scan> {
    let mut lexer = Lexer { bytes, at: 0 };
    let base = State {
        destination: Destination::Body,
        style: 0,
        outline: None,
        listed: false,
        level: 0,
        table: false,
        opened: 0,
    };
    let mut stack: Vec<State> = Vec::new();
    let mut state = base;
    let mut out = Scan {
        paragraphs: Vec::new(),
        styles: HashMap::new(),
        marks: Vec::new(),
        cuts: Vec::new(),
    };
    let mut style = Style::default();
    let mut group_start = false;
    // a list number group comes before the paragraph it numbers, often before its \pard
    let mut numbered: Option<bool> = None;
    // a letter numbers a list only when a full stop or bracket follows it, so a bullet drawn as
    // the letter o is no number
    let mut letter = false;
    // a number group is cut out only once the paragraph it belongs to is known not to be in a
    // table, because a table cell is read as plain text and would otherwise lose its number
    let mut pending: Vec<(usize, usize)> = Vec::new();
    let end = |state: &State,
               at: usize,
               numbered: &mut Option<bool>,
               pending: &mut Vec<(usize, usize)>,
               out: &mut Scan| {
        let listed = !state.table && (state.listed || numbered.is_some());
        if state.table {
            pending.clear();
        } else {
            out.cuts.append(pending);
        }
        out.marks.push((at, out.paragraphs.len()));
        out.paragraphs.push(Paragraph {
            style: state.style,
            outline: if state.table {
                Some(BODY_TEXT)
            } else {
                state.outline
            },
            list: listed.then(|| {
                (
                    state.level.clamp(0, 8) as usize,
                    // only the number group says a list is numbered. Word and LibreOffice always
                    // write one, so a list item without it is read as a bullet and its list table
                    // is not consulted
                    numbered.take().unwrap_or(false),
                )
            }),
        });
        *numbered = None;
        (out.paragraphs.len() <= MAX_PARAGRAPHS).then_some(())
    };
    while let Some((at, token)) = lexer.next() {
        let opening = std::mem::take(&mut group_start);
        match token {
            Token::Open => {
                stack.push(state);
                if stack.len() > MAX_DEPTH {
                    return None;
                }
                state.opened = at;
                group_start = true;
                if state.destination == Destination::StyleSheet {
                    state.destination = Destination::Style;
                    style = Style {
                        paragraph: true,
                        ..Style::default()
                    };
                } else if state.destination == Destination::Style {
                    state.destination = Destination::Skip;
                }
            }
            Token::Close => {
                let inner = state;
                state = stack.pop()?;
                match inner.destination {
                    Destination::Style if state.destination == Destination::StyleSheet => {
                        if style.paragraph && out.styles.len() < MAX_STYLES {
                            out.styles.insert(style.id, std::mem::take(&mut style));
                        }
                    }
                    Destination::ListText if state.destination != Destination::ListText => {
                        pending.push((inner.opened, lexer.at));
                    }
                    _ => {}
                }
                if stack.is_empty() {
                    // the end of the document group ends its last paragraph
                    end(&inner, at, &mut numbered, &mut pending, &mut out)?;
                    return Some(out);
                }
            }
            Token::Star if opening => {
                if state.destination == Destination::Style {
                    style.paragraph = false;
                }
                state.destination = Destination::Skip;
            }
            Token::Word(name, value) => {
                if opening && state.destination == Destination::Body {
                    if SKIPPED.contains(&name) {
                        state.destination = Destination::Skip;
                    } else if name == b"stylesheet" {
                        state.destination = Destination::StyleSheet;
                    } else if name == b"listtext" || name == b"pntext" {
                        state.destination = Destination::ListText;
                        numbered = Some(false);
                        letter = false;
                    }
                }
                let number = value.unwrap_or(0);
                match state.destination {
                    Destination::Body => match name {
                        b"pard" => state.reset(),
                        b"s" => state.style = number,
                        b"outlinelevel" => state.outline = Some(number),
                        b"ls" => state.listed = number > 0,
                        b"ilvl" => state.level = number,
                        b"intbl" => state.table = true,
                        // the parser starts a new line at each of these, so each ends a paragraph
                        b"par" | b"sect" | b"page" => {
                            end(&state, at, &mut numbered, &mut pending, &mut out)?
                        }
                        // a table row holds no paragraph mark of its own, so without one its text
                        // would join the next heading or list item. The mark goes after the row end
                        // because the parser writes a cell's tab only once more text follows. A row
                        // is read as plain lines with its cells split by tabs, as before
                        b"row" | b"nestrow" => {
                            let row = State {
                                table: true,
                                ..state
                            };
                            end(&row, lexer.at, &mut numbered, &mut pending, &mut out)?
                        }
                        _ => {}
                    },
                    Destination::Style => match name {
                        b"s" => style.id = number,
                        b"outlinelevel" => style.outline = Some(number),
                        b"sbasedon" => style.based = Some(number),
                        b"cs" | b"ds" | b"ts" | b"tsrowd" => style.paragraph = false,
                        _ => {}
                    },
                    _ => {}
                }
            }
            Token::Par if state.destination == Destination::Body => {
                end(&state, at, &mut numbered, &mut pending, &mut out)?
            }
            Token::Par => {}
            Token::Text(byte) => match state.destination {
                Destination::ListText => {
                    if byte.is_ascii_digit() || (letter && matches!(byte, b'.' | b')')) {
                        numbered = Some(true);
                    }
                    letter = byte.is_ascii_alphabetic();
                }
                // leading spaces end the control word before the name, so they are not part of it
                Destination::Style
                    if byte != b';'
                        && style.name.len() < MAX_NAME
                        && !(style.name.is_empty() && byte.is_ascii_whitespace()) =>
                {
                    style.name.push(byte)
                }
                _ => {}
            },
            Token::Star => {}
        }
    }
    // a document that never closes its group is read flat
    None
}

/// The heading level of a style, from its outline level, its built in name or the style it is
/// based on. The search gives up after a few steps, because a broken file can base a style on
/// itself.
fn style_level(styles: &HashMap<i32, Style>, id: i32) -> Option<u8> {
    let mut at = styles.get(&id)?;
    for _ in 0..8 {
        if let Some(outline) = at.outline {
            return level(outline);
        }
        let name = String::from_utf8_lossy(&at.name)
            .trim()
            .to_ascii_lowercase();
        if let Some(n) = name
            .strip_prefix("heading ")
            .and_then(|n| n.parse::<i32>().ok())
        {
            return n.checked_sub(1).and_then(level);
        }
        at = styles.get(&at.based?)?;
    }
    None
}

/// An outline level as a heading level. The tenth level is how Word says body text.
fn level(outline: i32) -> Option<u8> {
    (0..9)
        .contains(&outline)
        .then_some((outline.clamp(0, 8) as u8 + 1).min(6))
}

/// Open lists, innermost last, each with whether it is numbered.
struct Lists(Vec<bool>);

impl Lists {
    fn item(&mut self, html: &mut String, depth: usize, numbered: bool, text: &str) {
        let depth = depth.min(self.0.len());
        while self.0.len() > depth + 1 {
            self.close(html);
        }
        if self.0.len() == depth + 1 && self.0[depth] != numbered {
            self.close(html);
        }
        if self.0.len() == depth + 1 {
            html.push_str("</li>");
        } else {
            html.push_str(if numbered { "<ol>" } else { "<ul>" });
            self.0.push(numbered);
        }
        html.push_str("<li>");
        html.push_str(text);
    }

    fn close(&mut self, html: &mut String) {
        if let Some(numbered) = self.0.pop() {
            html.push_str(if numbered { "</li></ol>" } else { "</li></ul>" });
        }
    }

    fn close_all(&mut self, html: &mut String) {
        while !self.0.is_empty() {
            self.close(html);
        }
    }
}

fn lines(html: &mut String, text: &str) {
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        html.push_str(&format!("<p>{}</p>", escape(line)));
    }
}

fn flat(text: &str) -> String {
    text.lines()
        .map(|s| format!("<p>{}</p>", escape(s)))
        .collect()
}

pub(crate) fn read(bytes: &[u8]) -> Result<String, String> {
    let Some(found) = scan(bytes) else {
        let doc = RtfDocument::from_bytes(bytes).map_err(|e| e.to_string())?;
        return Ok(flat(&doc.get_text()));
    };
    // each edit is a byte range to replace, with the number of the paragraph a mark ends
    let mut edits: Vec<(usize, usize, Option<usize>)> = found
        .marks
        .iter()
        .map(|&(at, index)| (at, at, Some(index)))
        .chain(found.cuts.iter().map(|&(start, stop)| (start, stop, None)))
        .collect();
    // a row mark can share its offset with the start of the number group cut after it. The mark
    // must be written first, since the cut then skips past that offset
    edits.sort_by_key(|edit| (edit.0, edit.2.is_none()));
    let mut marked = Vec::with_capacity(bytes.len() + found.marks.len() * 32);
    let mut at = 0;
    for (start, stop, mark) in edits {
        if start < at {
            continue;
        }
        marked.extend_from_slice(&bytes[at..start]);
        if let Some(index) = mark {
            // its own group keeps the mark visible whatever the text around it is set to
            marked.extend_from_slice(format!("{{\\v0\\uc1\\u63728?{index}\\u63729?}}").as_bytes());
        }
        at = stop;
    }
    marked.extend_from_slice(&bytes[at..]);
    let doc = RtfDocument::from_bytes(&marked).map_err(|e| e.to_string())?;
    let visible = TextOptions::default();
    let mut body = String::new();
    let mut rest = String::new();
    for block in doc.body.iter().filter(|b| visible.includes(b)) {
        match block.part {
            Part::Body | Part::NoteReference(_) => body.push_str(&block.text),
            _ => rest.push_str(&block.text),
        }
    }
    let mut html = String::new();
    let mut lists = Lists(Vec::new());
    let mut pieces = body.split(MARK_START);
    let mut text = pieces.next().unwrap_or_default().to_owned();
    for piece in pieces {
        let found_mark = piece.split_once(MARK_END).and_then(|(number, tail)| {
            let paragraph = found.paragraphs.get(number.parse::<usize>().ok()?)?;
            Some((*paragraph, tail))
        });
        let Some((paragraph, tail)) = found_mark else {
            text.push_str(piece);
            continue;
        };
        let heading = match paragraph.outline {
            Some(outline) => level(outline),
            None => style_level(&found.styles, paragraph.style),
        };
        let joined = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if joined.is_empty() {
            // an empty paragraph leaves any open list as it is
        } else if let Some(level) = heading {
            lists.close_all(&mut html);
            html.push_str(&format!("<h{level}>{}</h{level}>", escape(&joined)));
        } else if let Some((depth, numbered)) = paragraph.list {
            lists.item(&mut html, depth, numbered, &escape(&joined));
        } else {
            lists.close_all(&mut html);
            lines(&mut html, &text);
        }
        // the line break of the paragraph end that follows the mark needs no care: headings and
        // list items join their words and plain text drops empty lines
        text = tail.to_owned();
    }
    lists.close_all(&mut html);
    lines(&mut html, &text);
    lines(&mut html, &rest);
    Ok(html)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn html(rtf: &str) -> String {
        read(rtf.as_bytes()).unwrap()
    }

    const STYLES: &str = r"{\stylesheet{\s0 Normal;}{\s1\outlinelevel0\sbasedon0 Titre 1;}{\s2\sbasedon0 heading 2;}{\s3\sbasedon1 Mine;}{\s4\sbasedon4 Loop;}{\*\cs10 heading 3;}}";

    #[test]
    fn headings_come_from_outline_levels_and_style_names() {
        let doc = format!(
            r"{{\rtf1\ansi{STYLES}\pard\s1 One\par\pard\s2 Two\par\pard\s3 Three\par\pard\s4 Four\par\pard\s10 Five\par\pard\outlinelevel3 Six\par\pard\s1\outlinelevel9 Seven\par\pard Eight}}"
        );
        assert_eq!(
            html(&doc),
            "<h1>One</h1><h2>Two</h2><h1>Three</h1><p>Four</p><p>Five</p><h4>Six</h4><p>Seven</p><p>Eight</p>"
        );
    }

    #[test]
    fn paragraph_settings_last_until_the_next_pard() {
        assert_eq!(
            html(r"{\rtf1\ansi\outlinelevel0 A\par B\par\pard C}"),
            "<h1>A</h1><h1>B</h1><p>C</p>"
        );
        // settings made inside a group end with it
        assert_eq!(
            html(r"{\rtf1\ansi{\outlinelevel1 A\par}B}"),
            "<h2>A</h2><p>B</p>"
        );
    }

    #[test]
    fn lists_keep_their_kind_and_nesting_without_their_numbers() {
        let doc = r"{\rtf1\ansi Intro\par
{\listtext\pard\plain\f3\'b7\tab}\pard\ls1\ilvl0 Apples\par
{\listtext\pard\plain\'b7\tab}\pard\ls1\ilvl1 Green\par
{\listtext\pard\plain\'b7\tab}\pard\ls1\ilvl0 Pears\par
{\listtext\pard\plain o\tab}\pard\ls1\ilvl0 Plums\par
{\listtext 1.\tab}\pard\ls2\ilvl0 First\par
{\pntext 2.\tab}\pard Second\par
\pard After}";
        assert_eq!(
            html(doc),
            "<p>Intro</p><ul><li>Apples<ul><li>Green</li></ul></li><li>Pears</li><li>Plums</li></ul>\
             <ol><li>First</li><li>Second</li></ol><p>After</p>"
        );
    }

    #[test]
    fn table_rows_and_section_ends_stay_apart_from_the_next_paragraph() {
        let doc = format!(
            r"{{\rtf1\ansi{STYLES}\pard\s1 Results\par
\trowd\cellx1000\cellx2000\pard\intbl Name\cell Score\cell\row
{{\trowd\cellx1000\cellx2000\pard\intbl Ada\cell 10\cell\row }}
\pard\s2 Discussion\par
{{\listtext\'b7\tab}}\pard\ls1\ilvl0 First\par
\trowd\pard\intbl\s1 X\cell Y\par Z\cell\row
\trowd{{\listtext\'b7\tab}}\pard\intbl\ls1 In a cell\cell\row
\trowd\pard\intbl Up\cell Down\cell\row{{\listtext\'b7\tab}}\pard\ls1 Straight after\par
\trowd\pard\s1 No intbl\cell Still a row\cell\row
\pard\intbl\itap2 Inner\nestcell\nestrow\pard\s2 Below a nested row\par
\pard Plain\par
\pard\ls1 After\par
\pard Last of one{{\sect }}\sectd\pard\s1 Part two\page\pard Next\par}}"
        );
        assert_eq!(
            html(&doc),
            "<h1>Results</h1><p>Name\tScore</p><p>Ada\t10</p><h2>Discussion</h2><ul><li>First</li></ul>\
             <p>X\tY</p><p>Z</p><p>·\tIn a cell</p><p>Up\tDown</p><ul><li>Straight after</li></ul>\
             <p>No intbl\tStill a row</p><p>Inner</p><h2>Below a nested row</h2><p>Plain</p><ul><li>After</li></ul><p>Last of one</p><h1>Part two</h1><p>Next</p>"
        );
    }

    #[test]
    fn text_is_decoded_by_the_parser_and_stays_inert() {
        assert_eq!(
            html(r"{\rtf1\ansi\outlinelevel0 <b>\u945?\'e9\par\pard x & y}"),
            "<h1>&lt;b&gt;αé</h1><p>x &amp; y</p>"
        );
    }

    #[test]
    fn hidden_text_notes_and_headers_keep_their_old_places() {
        assert_eq!(
            html(
                r"{\rtf1\ansi{\header Head\par}\outlinelevel0 Shown{\v Hidden}\par\pard Body{\super\chftn}{\footnote\pard\plain{\super\chftn} Note.}\par}"
            ),
            "<h1>Shown</h1><p>Body1</p><p>1 Note.</p><p>Head</p>"
        );
    }

    #[test]
    fn a_hidden_paragraph_end_still_ends_its_paragraph() {
        assert_eq!(
            html(r"{\rtf1\ansi\outlinelevel0 A{\v\par}\pard B}"),
            "<h1>A</h1><p>B</p>"
        );
    }

    #[test]
    fn marks_written_by_the_file_itself_change_no_markup() {
        let doc = r"{\rtf1\ansi A\u63728?0\u63729?<i>\par\pard\u63728?99\u63729?B}";
        let out = html(doc);
        assert!(!out.contains("<i>"), "{out}");
        assert!(out.contains("&lt;i&gt;"), "{out}");
        assert!(out.contains('B'), "{out}");
    }

    #[test]
    fn files_the_scan_cannot_follow_are_read_flat() {
        let deep = format!(
            r"{{\rtf1\ansi\outlinelevel0 {}A{} B\par C}}",
            "{".repeat(MAX_DEPTH + 1),
            "}".repeat(MAX_DEPTH + 1)
        );
        assert_eq!(html(&deep), "<p>A B</p><p>C</p>");
        let many = format!(
            r"{{\rtf1\ansi\outlinelevel0 {}x}}",
            r"a\par ".repeat(MAX_PARAGRAPHS + 1)
        );
        let out = html(&many);
        assert!(!out.contains("<h1>"));
        assert_eq!(out.matches("<p>").count(), MAX_PARAGRAPHS + 2);
    }

    #[test]
    fn binary_data_is_never_read_as_control_words() {
        assert_eq!(
            html(r"{\rtf1\ansi{\pict\bin5 \par}}\outlinelevel0 A}"),
            "<h1>A</h1>"
        );
    }

    #[test]
    fn a_style_based_on_itself_is_no_heading() {
        let mut styles = HashMap::new();
        styles.insert(
            1,
            Style {
                id: 1,
                paragraph: true,
                based: Some(2),
                ..Style::default()
            },
        );
        styles.insert(
            2,
            Style {
                id: 2,
                paragraph: true,
                based: Some(1),
                ..Style::default()
            },
        );
        assert_eq!(style_level(&styles, 1), None);
        assert_eq!(level(i32::MIN), None);
        assert_eq!(level(-1), None);
        assert_eq!(level(8), Some(6));
    }
}
