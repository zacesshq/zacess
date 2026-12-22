//! Course exports from a learning platform: a Moodle backup (`.mbz`) and an IMS Common Cartridge
//! (`.imscc`), read from bytes into the course outline.
//!
//! Both are archives from outside, so every limit is kept on bytes really inflated and never on
//! sizes the archive declares. Only the parts that hold text are kept in memory. The rest are only
//! named and nothing touches the file system.

use super::{
    escape,
    xml::{attr, parse, resolve},
};
use roxmltree::{Document, Node};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::io::Read;

const MIB: usize = 1024 * 1024;
/// More entries than any real course export holds.
pub(crate) const MAX_ENTRIES: usize = 10_000;
/// The largest part kept and read.
pub(crate) const MAX_PART: usize = 16 * MIB;
/// All the parts kept together.
pub(crate) const MAX_KEPT: usize = 128 * MIB;
/// Everything inflated from a compressed backup, kept or passed over. Videos in a backup are only
/// named, but they still have to be inflated to reach what follows them.
pub(crate) const MAX_STREAM: u64 = 512 * MIB as u64;
/// Elements nest no deeper than this in a real export.
pub(crate) const MAX_NESTING: usize = 256;
/// The largest outline written. The core refuses HTML past its own 10 MiB limit, so a larger
/// outline would only be read in full and then thrown away.
pub(crate) const MAX_HTML: usize = 10 * MIB;
/// All the text read back out of the parts while writing the outline. A part named by many
/// activities or items is read once for each. A reference that writes nothing never reaches the
/// outline limit, so without this a small archive could cost minutes of work. Each part of a real
/// course is read about once.
pub(crate) const MAX_READ: usize = 2 * MAX_KEPT;
/// The least any read costs. Parsing even a tiny part has a cost of its own, so a budget charged
/// only by length would allow millions of reads of one small part. This floor allows 32,768
/// reads, more than three for every entry an archive may hold.
pub(crate) const READ_FLOOR: usize = 8 * 1024;
/// The longest name a tar entry can give itself through an extension header.
const MAX_NAME: usize = 64 * 1024;

struct Archive {
    /// The text parts, by path.
    kept: HashMap<String, Vec<u8>>,
    kept_size: usize,
    /// Every file in the archive, in order.
    names: Vec<String>,
    /// What is left of the read budget.
    read_left: Cell<usize>,
}

/// A path inside the archive. One that would leave it is an error.
fn safe(name: &str) -> Result<Option<String>, String> {
    let name = name.trim_start_matches("./");
    if name.starts_with('/') || name.contains('\\') || name.contains('\0') {
        return Err("unsafe path in the archive".into());
    }
    let mut parts = Vec::new();
    for part in name.split('/') {
        match part {
            "" | "." => {}
            ".." => return Err("unsafe path in the archive".into()),
            _ => parts.push(part),
        }
    }
    // a folder has no content of its own
    if parts.is_empty() || name.ends_with('/') {
        return Ok(None);
    }
    Ok(Some(parts.join("/")))
}

/// Whether a part may hold text this reader uses.
fn textual(path: &str) -> bool {
    let ext = path.rsplit_once('.').map_or("", |(_, e)| e);
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "xml" | "html" | "htm" | "xhtml" | "txt"
    )
}

impl Archive {
    fn new() -> Self {
        Archive {
            kept: HashMap::new(),
            kept_size: 0,
            names: Vec::new(),
            read_left: Cell::new(MAX_READ),
        }
    }

    fn open(bytes: &[u8]) -> Result<Self, String> {
        if bytes.starts_with(b"PK") {
            Self::zip(bytes)
        } else if bytes.starts_with(&[0x1f, 0x8b]) {
            Self::tar(flate2::read::MultiGzDecoder::new(bytes), MAX_STREAM)
        } else if bytes.get(257..262) == Some(b"ustar") {
            Self::tar(bytes, MAX_STREAM)
        } else {
            Err("not a course archive".into())
        }
    }

    /// Records a file, counting it against the entry limit.
    fn name(&mut self, path: &str) -> Result<(), String> {
        if self.names.len() >= MAX_ENTRIES {
            return Err("too many entries".into());
        }
        self.names.push(path.to_owned());
        Ok(())
    }

    /// Keeps a text part read with at most one byte past the part limit.
    fn keep(&mut self, path: String, bytes: Vec<u8>) -> Result<(), String> {
        if bytes.len() > MAX_PART {
            return Err("part too large".into());
        }
        self.kept_size = self
            .kept_size
            .checked_add(bytes.len())
            .filter(|&n| n <= MAX_KEPT)
            .ok_or("archive too large")?;
        // the first copy of a repeated path wins, as it does for the zip reader
        self.kept.entry(path).or_insert(bytes);
        Ok(())
    }

    fn zip(bytes: &[u8]) -> Result<Self, String> {
        let mut zip =
            zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
        if zip.len() > MAX_ENTRIES {
            return Err("too many entries".into());
        }
        let mut archive = Self::new();
        for i in 0..zip.len() {
            let raw = zip.by_index_raw(i).map_err(|e| e.to_string())?;
            let name = raw.name().map_err(|e| e.to_string())?.into_owned();
            drop(raw);
            let Some(path) = safe(&name)? else { continue };
            archive.name(&path)?;
            if textual(&path) {
                let file = zip.by_index(i).map_err(|e| e.to_string())?;
                let mut buf = Vec::new();
                file.take(MAX_PART as u64 + 1)
                    .read_to_end(&mut buf)
                    .map_err(|e| e.to_string())?;
                archive.keep(path, buf)?;
            }
        }
        Ok(archive)
    }

    /// Reads a tar stream, inflating no more than `budget` bytes of it.
    fn tar(reader: impl Read, budget: u64) -> Result<Self, String> {
        let mut stream = Limited {
            inner: reader,
            left: budget,
        };
        let mut archive = Self::new();
        let mut long_name: Option<String> = None;
        let mut header = [0u8; 512];
        let mut headers = 0;
        loop {
            match read_block(&mut stream, &mut header)? {
                false => break,
                true if header.iter().all(|&b| b == 0) => break,
                true => {}
            }
            // folders, links and name headers are not files, but each still costs a header
            headers += 1;
            if headers > 2 * MAX_ENTRIES {
                return Err("too many entries".into());
            }
            if !checksum_ok(&header) {
                return Err("damaged archive".into());
            }
            let size = octal(&header[124..136]).ok_or("damaged archive")?;
            let padded = size.div_ceil(512) * 512;
            let kind = header[156];
            match kind {
                // a long name or extended header names the entry that follows
                b'L' | b'x' => {
                    if size > MAX_NAME as u64 {
                        return Err("damaged archive".into());
                    }
                    let mut data = vec![0; padded as usize];
                    read_all(&mut stream, &mut data)?;
                    data.truncate(size as usize);
                    let found = if kind == b'L' {
                        Some(field(&data))
                    } else {
                        pax_path(&data)
                    };
                    if found.is_some() {
                        long_name = found;
                    }
                    continue;
                }
                b'0' | b'\0' | b'7' => {
                    let name = long_name.take().unwrap_or_else(|| {
                        let prefix = field(&header[345..500]);
                        let name = field(&header[0..100]);
                        // only POSIX ustar has a prefix: old GNU headers keep times there
                        if prefix.is_empty() || &header[257..263] != b"ustar\0" {
                            name
                        } else {
                            format!("{prefix}/{name}")
                        }
                    });
                    if let Some(path) = safe(&name)? {
                        archive.name(&path)?;
                        if textual(&path) {
                            if size > MAX_PART as u64 {
                                return Err("part too large".into());
                            }
                            let mut data = vec![0; padded as usize];
                            read_all(&mut stream, &mut data)?;
                            data.truncate(size as usize);
                            archive.keep(path, data)?;
                            continue;
                        }
                    }
                }
                _ => {
                    long_name = None;
                }
            }
            skip(&mut stream, padded)?;
        }
        Ok(archive)
    }

    /// A kept part as text, charged against the read budget.
    fn text(&self, path: &str) -> Option<Result<&str, String>> {
        self.kept.get(path).map(|bytes| {
            let left = self
                .read_left
                .get()
                .checked_sub(bytes.len().max(READ_FLOOR))
                .ok_or("course too large")?;
            self.read_left.set(left);
            std::str::from_utf8(bytes).map_err(|e| e.to_string())
        })
    }
}

/// A reader that stops with an error once it has given its budget of bytes.
struct Limited<R> {
    inner: R,
    left: u64,
}

impl<R: Read> Read for Limited<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.left == 0 {
            return Err(std::io::Error::other("archive too large"));
        }
        let most = buf
            .len()
            .min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let n = self.inner.read(&mut buf[..most])?;
        self.left -= n as u64;
        Ok(n)
    }
}

fn io_error(e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::UnexpectedEof {
        "truncated archive".into()
    } else {
        e.to_string()
    }
}

/// Reads one header block. False at a clean end of the stream.
fn read_block(stream: &mut impl Read, block: &mut [u8; 512]) -> Result<bool, String> {
    let mut filled = 0;
    while filled < block.len() {
        match stream.read(&mut block[filled..]) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err("truncated archive".into()),
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(io_error(e)),
        }
    }
    Ok(true)
}

fn read_all(stream: &mut impl Read, buf: &mut [u8]) -> Result<(), String> {
    stream.read_exact(buf).map_err(io_error)
}

fn skip(stream: &mut impl Read, size: u64) -> Result<(), String> {
    let copied = std::io::copy(&mut stream.take(size), &mut std::io::sink()).map_err(io_error)?;
    if copied < size {
        return Err("truncated archive".into());
    }
    Ok(())
}

/// A text field of a header, which ends at its first zero byte.
fn field(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

/// An octal number field. A binary size, which only files over 8 GiB need, is refused.
fn octal(bytes: &[u8]) -> Option<u64> {
    let text = field(bytes);
    let text = text.trim_matches(|c: char| c == ' ' || c == '\0');
    if text.is_empty() {
        return Some(0);
    }
    // from_str_radix would also take a leading sign, which no tar writer puts there
    if !text.bytes().all(|b| (b'0'..=b'7').contains(&b)) {
        return None;
    }
    u64::from_str_radix(text, 8).ok()
}

fn checksum_ok(header: &[u8; 512]) -> bool {
    let Some(stored) = octal(&header[148..156]) else {
        return false;
    };
    let sum: u64 = header
        .iter()
        .enumerate()
        .map(|(i, &b)| {
            if (148..156).contains(&i) {
                32
            } else {
                b as u64
            }
        })
        .sum();
    sum == stored
}

/// The path from the records of an extended header, each written as `length key=value` and a
/// line break.
fn pax_path(data: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(data);
    text.lines()
        .filter_map(|line| line.split_once(' ')?.1.strip_prefix("path="))
        .next_back()
        .map(str::to_owned)
}

/// A parsed part that nests no deeper than real exports do. The parser itself walks without
/// recursion, so the depth is checked once after parsing, in one pass.
fn document(text: &str) -> Result<Document<'_>, String> {
    let doc = parse(text)?;
    let mut depth = vec![0usize; doc.descendants().count()];
    for n in doc.descendants() {
        if let Some(parent) = n.parent() {
            let d = depth[parent.id().get_usize()] + 1;
            if d > MAX_NESTING {
                return Err("XML nested too deeply".into());
            }
            depth[n.id().get_usize()] = d;
        }
    }
    Ok(doc)
}

fn child<'a, 'b>(n: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    n.children().find(|c| c.tag_name().name() == name)
}

fn child_text<'a>(n: Node<'a, '_>, name: &str) -> &'a str {
    child(n, name).and_then(|c| c.text()).unwrap_or_default()
}

/// The outline written so far, which refuses to grow past its limit.
struct Out(String);

impl Out {
    fn push(&mut self, html: &str) -> Result<(), String> {
        if self.0.len() + html.len() > MAX_HTML {
            return Err("course too large".into());
        }
        self.0.push_str(html);
        Ok(())
    }

    fn heading(&mut self, level: usize, text: &str) -> Result<(), String> {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            return Ok(());
        }
        let level = level.clamp(1, 6);
        self.push(&format!("<h{level}>{}</h{level}>", escape(&text)))
    }

    /// Content written by the course author as HTML. Only the core's inert HTML reader sees it,
    /// and a whole page gives only its body, so its own title never names the course.
    fn content(&mut self, html: &str) -> Result<(), String> {
        let lower = html.to_ascii_lowercase();
        let body = lower
            .find("<body")
            .and_then(|start| Some(start + lower[start..].find('>')? + 1))
            .map_or(html, |start| {
                let end = lower[start..]
                    .find("</body")
                    .map_or(html.len(), |e| start + e);
                &html[start..end]
            });
        if body.trim().is_empty() {
            return Ok(());
        }
        self.push("<div>")?;
        self.push(body)?;
        self.push("</div>")
    }

    /// Files named with their kind, in a list.
    fn files(&mut self, files: &[(String, String)]) -> Result<(), String> {
        if files.is_empty() {
            return Ok(());
        }
        self.push("<ul>")?;
        for (name, kind) in files {
            self.push(&format!(
                "<li>{} ({})</li>",
                escape(name),
                escape(&crate::word(kind))
            ))?;
        }
        self.push("</ul>")
    }
}

/// A plain word for the kind of a file, from its name.
fn kind(name: &str) -> String {
    let ext = name
        .rsplit_once('.')
        .map_or(String::new(), |(_, e)| e.to_ascii_lowercase());
    match ext.as_str() {
        "pdf" => "PDF",
        "doc" | "docx" | "odt" | "rtf" => "document",
        "ppt" | "pptx" | "odp" => "slides",
        "xls" | "xlsx" | "ods" | "csv" => "spreadsheet",
        "epub" => "book",
        "html" | "htm" | "xhtml" => "web page",
        "txt" | "md" => "text",
        "png" | "jpg" | "jpeg" | "gif" | "svg" | "webp" => "image",
        "mp4" | "mov" | "webm" | "m4v" => "video",
        "mp3" | "wav" | "m4a" | "ogg" => "audio",
        "zip" => "archive",
        _ => "file",
    }
    .into()
}

/// The path of a part inside a folder named in the backup. A missing folder names no part, so
/// one damaged entry loses only its own text and not the whole course.
fn part_in(directory: &str, file: &str) -> Result<Option<String>, String> {
    let directory = directory.trim();
    if directory.is_empty() {
        return Ok(None);
    }
    safe(&format!("{directory}/{file}"))
}

fn last_part(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Reads a course export into HTML: its title, then a heading for each section or folder in course
/// order with the text of each page under it and every attached file named.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn read_course(bytes: &[u8], ext: &str) -> Result<String, String> {
    if !matches!(ext, "mbz" | "imscc") {
        return Err("unknown course format".into());
    }
    let archive = Archive::open(bytes)?;
    let mut out = Out(String::new());
    if archive.kept.contains_key("moodle_backup.xml") {
        moodle(&archive, &mut out)?;
    } else if archive.kept.contains_key("imsmanifest.xml") {
        cartridge(&archive, &mut out)?;
    } else {
        return Err("not a course archive".into());
    }
    Ok(out.0)
}

struct Activity<'a> {
    module: &'a str,
    section: &'a str,
    kind: &'a str,
    title: &'a str,
    directory: &'a str,
}

fn moodle(archive: &Archive, out: &mut Out) -> Result<(), String> {
    let backup = archive
        .text("moodle_backup.xml")
        .ok_or("missing backup")??;
    let doc = document(backup)?;
    let contents = doc
        .descendants()
        .find(|n| n.tag_name().name() == "contents")
        .ok_or("missing course contents")?;
    let mut title = doc
        .descendants()
        .find(|n| n.tag_name().name() == "original_course_fullname")
        .and_then(|n| n.text())
        .unwrap_or_default()
        .to_owned();
    let mut summary = String::new();
    if let Some(course) = archive.text("course/course.xml") {
        let course = course?;
        let course = document(course)?;
        if let Some(node) = course
            .descendants()
            .find(|n| n.tag_name().name() == "course")
        {
            let name = child_text(node, "fullname");
            if !name.trim().is_empty() {
                title = name.to_owned();
            }
            summary = child_text(node, "summary").to_owned();
        }
    }
    out.heading(1, &title)?;
    out.content(&summary)?;
    let activities: Vec<Activity> = contents
        .descendants()
        .filter(|n| n.tag_name().name() == "activity")
        .map(|n| Activity {
            module: child_text(n, "moduleid"),
            section: child_text(n, "sectionid"),
            kind: child_text(n, "modulename"),
            title: child_text(n, "title"),
            directory: child_text(n, "directory"),
        })
        .collect();
    let files = moodle_files(archive)?;
    // grouped once, so a course with many sections never scans every activity for each
    let mut by_section: HashMap<&str, Vec<&Activity>> = HashMap::new();
    for activity in &activities {
        by_section
            .entry(activity.section)
            .or_default()
            .push(activity);
    }
    let mut done = HashSet::new();
    for section in contents
        .descendants()
        .filter(|n| n.tag_name().name() == "section")
    {
        let id = child_text(section, "sectionid");
        let directory = child_text(section, "directory");
        let mut name = child_text(section, "title").to_owned();
        let mut summary = String::new();
        let mut sequence: HashMap<String, usize> = HashMap::new();
        if let Some(text) = part_in(directory, "section.xml")?.and_then(|path| archive.text(&path))
        {
            let text = text?;
            let part = document(text)?;
            let root = part.root_element();
            let own = child_text(root, "name");
            // Moodle writes this when the section keeps its default name
            if !own.trim().is_empty() && own != "$@NULL@$" {
                name = own.to_owned();
            } else {
                let number = child_text(root, "number");
                name = if number == "0" {
                    crate::word("General")
                } else {
                    crate::word("Section {number}").replace("{number}", number)
                };
            }
            summary = child_text(root, "summary").to_owned();
            // the first place a module is named is where it stands
            for (place, module) in child_text(root, "sequence").split(',').enumerate() {
                sequence.entry(module.trim().to_owned()).or_insert(place);
            }
        }
        out.heading(2, &name)?;
        out.content(&summary)?;
        // taken out, so sections that repeat one id write its activities only under the first
        // and never walk them again
        let mut here: Vec<&Activity> = by_section.remove(id).unwrap_or_default();
        // the section's own sequence is the order a student sees and the rest keep backup order
        here.sort_by_key(|a| sequence.get(a.module).copied().unwrap_or(usize::MAX));
        for activity in here {
            done.insert(activity.module);
            moodle_activity(archive, &files, activity, out)?;
        }
    }
    for activity in activities.iter().filter(|a| !done.contains(a.module)) {
        moodle_activity(archive, &files, activity, out)?;
    }
    Ok(())
}

/// The files of a backup by id, with their names and the area they belong to.
fn moodle_files(archive: &Archive) -> Result<HashMap<String, (String, String)>, String> {
    let mut files = HashMap::new();
    let Some(text) = archive.text("files.xml") else {
        return Ok(files);
    };
    let text = text?;
    let doc = document(text)?;
    for file in doc.descendants().filter(|n| n.tag_name().name() == "file") {
        let name = child_text(file, "filename");
        // a folder is stored as a file named with a full stop
        if name.is_empty() || name == "." {
            continue;
        }
        if let Some(id) = attr(file, "id") {
            files.insert(
                id.to_owned(),
                (name.to_owned(), child_text(file, "filearea").to_owned()),
            );
        }
    }
    Ok(files)
}

fn moodle_activity(
    archive: &Archive,
    files: &HashMap<String, (String, String)>,
    activity: &Activity,
    out: &mut Out,
) -> Result<(), String> {
    let mut name = activity.title.to_owned();
    let mut intro = String::new();
    let mut content = String::new();
    let mut link = String::new();
    if let Some(text) = part_in(activity.directory, &format!("{}.xml", activity.kind))?
        .and_then(|path| archive.text(&path))
    {
        let text = text?;
        let doc = document(text)?;
        if let Some(node) = doc
            .descendants()
            .find(|n| n.tag_name().name() == activity.kind)
        {
            let own = child_text(node, "name");
            if !own.trim().is_empty() {
                name = own.to_owned();
            }
            intro = child_text(node, "intro").to_owned();
            content = child_text(node, "content").to_owned();
            link = child_text(node, "externalurl").to_owned();
        }
    }
    let mut attached = Vec::new();
    if let Some(text) =
        part_in(activity.directory, "inforef.xml")?.and_then(|path| archive.text(&path))
    {
        let text = text?;
        let doc = document(text)?;
        let mut seen = HashSet::new();
        for id in doc
            .descendants()
            .filter(|n| n.tag_name().name() == "file")
            .map(|n| child_text(n, "id"))
        {
            // pictures placed in the description are part of its text, not attachments
            if let Some((name, area)) = files.get(id)
                && area != "intro"
                && seen.insert(name.as_str())
            {
                attached.push((name.clone(), kind(name)));
            }
        }
    }
    match activity.kind {
        // a label is text placed on the course page between activities, so it has no heading
        "label" => out.content(&intro),
        _ => {
            out.heading(3, &name)?;
            out.content(&intro)?;
            out.content(&content)?;
            if !link.trim().is_empty() {
                out.files(&[(link.trim().to_owned(), "link".into())])?;
            }
            out.files(&attached)
        }
    }
}

struct Resource {
    kind: String,
    href: Option<String>,
    files: Vec<String>,
}

fn cartridge(archive: &Archive, out: &mut Out) -> Result<(), String> {
    let manifest = archive
        .text("imsmanifest.xml")
        .ok_or("missing manifest")??;
    let doc = document(manifest)?;
    let title = doc
        .descendants()
        .find(|n| n.tag_name().name() == "metadata")
        .and_then(|meta| {
            meta.descendants()
                .find(|n| n.tag_name().name() == "title")?
                .descendants()
                .find(|n| n.tag_name().name() == "string")?
                .text()
        })
        .unwrap_or_default();
    out.heading(1, title)?;
    let path = |href: &str| resolve("imsmanifest.xml", href);
    let mut resources = HashMap::new();
    for resource in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "resource")
    {
        let Some(id) = attr(resource, "identifier") else {
            continue;
        };
        resources.insert(
            id,
            Resource {
                kind: attr(resource, "type").unwrap_or_default().to_owned(),
                href: attr(resource, "href").and_then(path),
                files: resource
                    .children()
                    .filter(|n| n.tag_name().name() == "file")
                    .filter_map(|n| attr(n, "href").and_then(path))
                    .collect(),
            },
        );
    }
    let Some(organization) = doc
        .descendants()
        .find(|n| n.tag_name().name() == "organization")
    else {
        return Ok(());
    };
    // items still to write with their depth, the next one on top, so nesting costs no recursion
    let mut stack: Vec<(Node, usize)> = organization
        .children()
        .filter(|n| n.tag_name().name() == "item")
        .map(|n| (n, 0))
        .collect();
    stack.reverse();
    while let Some((item, depth)) = stack.pop() {
        let name = child_text(item, "title");
        let below = if name.trim().is_empty() {
            // the root item of a rooted hierarchy has no title and only holds the rest
            depth
        } else {
            out.heading(depth + 2, name)?;
            depth + 1
        };
        if let Some(resource) = attr(item, "identifierref").and_then(|id| resources.get(id)) {
            cartridge_resource(archive, resource, out)?;
        }
        let children: Vec<_> = item
            .children()
            .filter(|n| n.tag_name().name() == "item")
            .collect();
        stack.extend(children.into_iter().rev().map(|n| (n, below)));
    }
    Ok(())
}

fn cartridge_resource(archive: &Archive, resource: &Resource, out: &mut Out) -> Result<(), String> {
    let mut read = HashSet::new();
    let kind = resource.kind.as_str();
    let page = resource
        .href
        .iter()
        .chain(&resource.files)
        .find(|f| matches!(self::kind(f).as_str(), "web page" | "text"));
    if kind == "webcontent"
        && let Some(page) = page
        && let Some(text) = archive.text(page)
    {
        let text = text?;
        if self::kind(page) == "text" {
            out.push(&format!("<pre>{}</pre>", escape(text)))?;
        } else {
            out.content(text)?;
        }
        read.insert(page.as_str());
    } else if kind.starts_with("imsdt") || kind.starts_with("imswl") {
        // a discussion topic holds its text and a web link its address, each in its own part
        for file in &resource.files {
            let Some(text) = archive.text(file) else {
                continue;
            };
            let text = text?;
            let doc = document(text)?;
            let root = doc.root_element();
            if kind.starts_with("imsdt") {
                if let Some(body) = child(root, "text").and_then(|n| n.text()) {
                    out.content(body)?;
                }
            } else if let Some(url) = child(root, "url").and_then(|n| attr(n, "href")) {
                out.files(&[(url.to_owned(), "link".into())])?;
            }
            read.insert(file.as_str());
        }
    }
    let listed: Vec<(String, String)> = resource
        .files
        .iter()
        .filter(|f| !read.contains(f.as_str()))
        .map(|f| (last_part(f).to_owned(), self::kind(f)))
        .collect();
    out.files(&listed)
}

#[cfg(test)]
#[path = "course_tests.rs"]
mod tests;
