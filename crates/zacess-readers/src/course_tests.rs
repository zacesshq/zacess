//! The course reader on the fixtures and on hostile archives built in memory.

use super::*;
use std::io::{Cursor, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn error(result: Result<String, String>) -> String {
    match result {
        Ok(_) => panic!("a hostile archive was read"),
        Err(e) => e,
    }
}

/// One tar header block in the ustar layout, with its checksum.
fn header(name: &str, size: usize, kind: u8) -> [u8; 512] {
    header_with(name, "", size, kind, b"ustar\x0000")
}

/// A header with a prefix field and the given magic and version, with its checksum.
fn header_with(name: &str, prefix: &str, size: usize, kind: u8, magic: &[u8; 8]) -> [u8; 512] {
    let mut block = [0u8; 512];
    block[..name.len()].copy_from_slice(name.as_bytes());
    block[345..345 + prefix.len()].copy_from_slice(prefix.as_bytes());
    block[100..108].copy_from_slice(b"0000644\0");
    block[108..116].copy_from_slice(b"0000000\0");
    block[116..124].copy_from_slice(b"0000000\0");
    block[124..136].copy_from_slice(format!("{size:011o}\0").as_bytes());
    block[136..148].copy_from_slice(b"00000000000\0");
    block[148..156].copy_from_slice(b"        ");
    block[156] = kind;
    block[257..265].copy_from_slice(magic);
    let sum: u32 = block.iter().map(|&b| b as u32).sum();
    block[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    block
}

fn tar(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    for (name, data) in entries {
        out.extend_from_slice(&header(name, data.len(), b'0'));
        out.extend_from_slice(data);
        out.resize(out.len().div_ceil(512) * 512, 0);
    }
    out.extend_from_slice(&[0; 1024]);
    out
}

fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(bytes).unwrap();
    encoder.finish().unwrap()
}

fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    // stored parts keep the large tests quick, since a debug build inflates slowly
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(true);
    for (name, data) in entries {
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

const BACKUP: &str = "<moodle_backup><information><original_course_fullname>Course</original_course_fullname>\
    <contents><activities/><sections/></contents></information></moodle_backup>";

/// A backup holding one section with the given pages, each read from its own part.
fn backup_with_pages(pages: &[String]) -> Vec<(String, Vec<u8>)> {
    let activities: String = (0..pages.len())
        .map(|i| {
            format!(
                "<activity><moduleid>{i}</moduleid><sectionid>1</sectionid><modulename>page</modulename>\
                 <title>P{i}</title><directory>activities/page_{i}</directory></activity>"
            )
        })
        .collect();
    let mut files = vec![(
        "moodle_backup.xml".to_string(),
        format!(
            "<moodle_backup><information><original_course_fullname>Course</original_course_fullname><contents>\
             <activities>{activities}</activities><sections><section><sectionid>1</sectionid><title>1</title>\
             <directory>sections/section_1</directory></section></sections></contents></information></moodle_backup>"
        )
        .into_bytes(),
    )];
    for (i, page) in pages.iter().enumerate() {
        files.push((
            format!("activities/page_{i}/page.xml"),
            format!("<activity><page><name>P{i}</name><content>{page}</content></page></activity>")
                .into_bytes(),
        ));
    }
    files
}

fn as_entries(files: &[(String, Vec<u8>)]) -> Vec<(&str, &[u8])> {
    files
        .iter()
        .map(|(n, d)| (n.as_str(), d.as_slice()))
        .collect()
}

#[test]
fn a_moodle_backup_reads_in_course_order() {
    let html = read_course(&fixture("moodle.mbz"), "mbz").unwrap();
    let order = [
        "<h1>Signals and Systems</h1>",
        "<h2>General</h2>",
        "Welcome to the module.",
        "<h2>Week 1: Sampling</h2>",
        "Sampling and aliasing.",
        "<h3>Lecture slides</h3><ul><li>week1-slides.pdf (PDF)</li></ul>",
        "<h3>Sampling notes</h3>",
        "<h2>Section 2</h2>",
        "<h3>Filters</h3>",
        "<h3>Further reading</h3><ul><li>https://www.example.org/sampling (link)</li></ul>",
    ];
    let mut at = 0;
    for part in order {
        let found = html[at..]
            .find(part)
            .unwrap_or_else(|| panic!("{part} in {html}"));
        at += found + part.len();
    }
    // the folder entry Moodle stores as a full stop is no attachment
    assert!(!html.contains("<li>. ("));
}

#[test]
fn a_zipped_backup_reads_the_same_as_a_gzipped_tar() {
    let packed = fixture("moodle.mbz");
    let mut tar_bytes = Vec::new();
    flate2::read::MultiGzDecoder::new(packed.as_slice())
        .read_to_end(&mut tar_bytes)
        .unwrap();
    let archive = Archive::tar(tar_bytes.as_slice(), MAX_STREAM).unwrap();
    let files: Vec<(String, Vec<u8>)> = archive
        .kept
        .iter()
        .map(|(n, d)| (n.clone(), d.clone()))
        .collect();
    let zipped = zip(&as_entries(&files));
    assert_eq!(
        read_course(&zipped, "mbz").unwrap(),
        read_course(&packed, "mbz").unwrap()
    );
    // a plain tar is read too
    assert_eq!(
        read_course(&tar_bytes, "mbz").unwrap(),
        read_course(&packed, "mbz").unwrap()
    );
}

#[test]
fn a_common_cartridge_reads_its_organisation() {
    let html = read_course(&fixture("cartridge.imscc"), "imscc").unwrap();
    assert!(html.starts_with("<h1>Control Engineering</h1><h2>Week 1</h2><h3>Introduction</h3>"));
    assert!(
        html.contains("<h3>Worksheet</h3><ul><li>worksheet.pdf (PDF)</li></ul><h2>Week 2</h2>")
    );
    assert!(html.contains("Post one example of an unstable system."));
    assert!(html.ends_with("<ul><li>https://www.example.org/control (link)</li></ul>"));
    // a page's own title never stands in for the course title
    assert!(!html.contains("Not the course title"));
}

#[test]
fn more_entries_than_the_limit_are_refused() {
    let names: Vec<String> = (0..=MAX_ENTRIES).map(|i| format!("f{i}.bin")).collect();
    let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
    assert_eq!(
        error(read_course(&zip(&entries), "mbz")),
        "too many entries"
    );
    assert_eq!(
        error(read_course(&gzip(&tar(&entries)), "mbz")),
        "too many entries"
    );
    // folders are no files but still cost a header each
    let mut folders = Vec::new();
    for i in 0..=2 * MAX_ENTRIES {
        folders.extend_from_slice(&header(&format!("d{i}/"), 0, b'5'));
    }
    folders.extend_from_slice(&[0; 1024]);
    assert_eq!(error(read_course(&folders, "mbz")), "too many entries");
}

#[test]
fn a_text_part_over_the_part_limit_is_refused() {
    let big = vec![b' '; MAX_PART + 1];
    let fits = vec![b' '; MAX_PART];
    for (data, ok) in [(&fits, true), (&big, false)] {
        let entries = [("moodle_backup.xml", BACKUP.as_bytes()), ("x.xml", data)];
        for (archive, how) in [(zip(&entries), "zip"), (tar(&entries), "tar")] {
            let read = read_course(&archive, "mbz");
            assert_eq!(read.is_ok(), ok, "{how}");
            if !ok {
                assert_eq!(error(read), "part too large", "{how}");
            }
        }
    }
}

#[test]
fn the_text_parts_share_one_budget() {
    let part = vec![b' '; 15 * MIB];
    let names: Vec<String> = (0..9).map(|i| format!("p{i}.xml")).collect();
    let mut entries = vec![("moodle_backup.xml", BACKUP.as_bytes())];
    entries.extend(names.iter().map(|n| (n.as_str(), part.as_slice())));
    assert_eq!(
        error(read_course(&tar(&entries), "mbz")),
        "archive too large"
    );
    entries.truncate(8);
    read_course(&tar(&entries), "mbz").unwrap();
}

#[test]
fn inflating_past_the_stream_budget_stops() {
    // gzip members joined end to end inflate as one stream, so a few kilobytes become far more
    // without any one member being large. Inflating the whole 512 MiB budget takes about a minute in
    // a debug build, so the same reader is tried with a smaller budget
    let mib = gzip(&vec![0; MIB]);
    let size = 16 * MIB;
    let mut bomb = gzip(&header("video.mp4", size, b'0'));
    for _ in 0..size / MIB {
        bomb.extend_from_slice(&mib);
    }
    bomb.extend_from_slice(&gzip(&[0; 1024]));
    assert!(bomb.len() < MIB);
    let inflate = |budget| Archive::tar(flate2::read::MultiGzDecoder::new(bomb.as_slice()), budget);
    assert!(inflate(17 * MIB as u64).is_ok());
    match inflate(8 * MIB as u64) {
        Err(e) => assert_eq!(e, "archive too large"),
        Ok(_) => panic!("the budget was passed"),
    }
    assert_eq!(MAX_STREAM, 512 * MIB as u64);
}

#[test]
fn paths_that_leave_the_archive_are_refused() {
    for name in [
        "../moodle_backup.xml",
        "/etc/x.xml",
        "a/../../b.xml",
        "a\\b.xml",
    ] {
        let entries = [
            ("moodle_backup.xml", BACKUP.as_bytes()),
            (name, &b"<a/>"[..]),
        ];
        assert_eq!(
            error(read_course(&tar(&entries), "mbz")),
            "unsafe path in the archive",
            "{name}"
        );
        assert_eq!(
            error(read_course(&zip(&entries), "imscc")),
            "unsafe path in the archive",
            "{name}"
        );
    }
    // a section folder named in the backup cannot reach outside either
    let escaping = BACKUP.replace(
        "<sections/>",
        "<sections><section><sectionid>1</sectionid><directory>../up</directory></section></sections>",
    );
    assert_eq!(
        error(read_course(
            &tar(&[("moodle_backup.xml", escaping.as_bytes())]),
            "mbz"
        )),
        "unsafe path in the archive"
    );
}

#[test]
fn xml_nesting_and_size_are_capped() {
    let nested = |depth: usize| {
        format!(
            "<moodle_backup><contents/>{}{}</moodle_backup>",
            "<a>".repeat(depth),
            "</a>".repeat(depth)
        )
    };
    let read = |xml: String| read_course(&tar(&[("moodle_backup.xml", xml.as_bytes())]), "mbz");
    read(nested(MAX_NESTING - 1)).unwrap();
    assert_eq!(error(read(nested(MAX_NESTING))), "XML nested too deeply");
    let crowded = format!(
        "<moodle_backup><contents/>{}</moodle_backup>",
        "<a/>".repeat(500_000)
    );
    assert!(error(read(crowded)).contains("nodes limit"));
}

#[test]
fn the_outline_stops_at_its_limit() {
    // the core takes no more than 10 MiB of HTML, so a larger outline is refused here by name
    assert_eq!(MAX_HTML, 10 * MIB);
    let page = "x".repeat(6 * MIB);
    let files = backup_with_pages(&vec![page; 2]);
    assert_eq!(
        error(read_course(&tar(&as_entries(&files)), "mbz")),
        "course too large"
    );
    let files = backup_with_pages(&["y".repeat(MIB)]);
    read_course(&tar(&as_entries(&files)), "mbz").unwrap();
}

#[test]
fn damaged_foreign_and_unknown_files_are_errors() {
    let good = fixture("moodle.mbz");
    // the end of the stream past the last entry holds nothing to lose, so only earlier cuts count
    for cut in [1, 10, good.len() / 2] {
        assert!(read_course(&good[..cut], "mbz").is_err(), "{cut}");
    }
    let plain = tar(&[("moodle_backup.xml", BACKUP.as_bytes())]);
    assert_eq!(
        error(read_course(&plain[..600], "mbz")),
        "truncated archive"
    );
    let mut damaged = tar(&[("moodle_backup.xml", BACKUP.as_bytes())]);
    damaged[0] = b'n';
    assert_eq!(error(read_course(&damaged, "mbz")), "damaged archive");
    assert_eq!(
        error(read_course(b"%PDF-1.7", "mbz")),
        "not a course archive"
    );
    assert_eq!(
        error(read_course(&zip(&[("a.xml", b"<a/>")]), "imscc")),
        "not a course archive"
    );
    assert_eq!(error(read_course(&good, "zip")), "unknown course format");
}

#[test]
fn long_names_from_extension_headers_are_used() {
    let name = "moodle_backup.xml";
    let mut out = Vec::new();
    // a GNU long name and then a pax path, each naming the entry after it
    let long = format!("{name}\0");
    out.extend_from_slice(&header("././@LongLink", long.len(), b'L'));
    out.extend_from_slice(long.as_bytes());
    out.resize(out.len().div_ceil(512) * 512, 0);
    out.extend_from_slice(&header("placeholder", BACKUP.len(), b'0'));
    out.extend_from_slice(BACKUP.as_bytes());
    out.resize(out.len().div_ceil(512) * 512, 0);
    out.extend_from_slice(&[0; 1024]);
    assert!(
        read_course(&out, "mbz")
            .unwrap()
            .contains("<h1>Course</h1>")
    );
    let record = format!("26 path={name}\n");
    let mut pax = Vec::new();
    pax.extend_from_slice(&header("PaxHeader", record.len(), b'x'));
    pax.extend_from_slice(record.as_bytes());
    pax.resize(pax.len().div_ceil(512) * 512, 0);
    pax.extend_from_slice(&header("placeholder", BACKUP.len(), b'0'));
    pax.extend_from_slice(BACKUP.as_bytes());
    pax.resize(pax.len().div_ceil(512) * 512, 0);
    pax.extend_from_slice(&[0; 1024]);
    assert!(
        read_course(&pax, "mbz")
            .unwrap()
            .contains("<h1>Course</h1>")
    );
}

/// A backup whose activities are given as `(module, kind, title, directory)` with the given parts.
fn backup_with(activities: &[(&str, &str, &str, &str)], parts: &[(&str, String)]) -> Vec<u8> {
    let listed: String = activities
        .iter()
        .map(|(module, kind, title, directory)| {
            format!(
                "<activity><moduleid>{module}</moduleid><sectionid>1</sectionid><modulename>{kind}</modulename>\
                 <title>{title}</title><directory>{directory}</directory></activity>"
            )
        })
        .collect();
    let sequence: Vec<&str> = activities.iter().map(|a| a.0).collect();
    let backup = format!(
        "<moodle_backup><information><original_course_fullname>Course</original_course_fullname><contents>\
         <activities>{listed}</activities><sections><section><sectionid>1</sectionid><title>1</title>\
         <directory>sections/section_1</directory></section></sections></contents></information></moodle_backup>"
    );
    let section = format!(
        "<section><number>1</number><name>Week</name><sequence>{}</sequence></section>",
        sequence.join(",")
    );
    let mut files = vec![
        ("moodle_backup.xml".to_string(), backup.into_bytes()),
        (
            "sections/section_1/section.xml".to_string(),
            section.into_bytes(),
        ),
    ];
    files.extend(
        parts
            .iter()
            .map(|(n, d)| (n.to_string(), d.clone().into_bytes())),
    );
    tar(&as_entries(&files))
}

#[test]
fn labels_have_no_heading_and_pictures_in_a_description_are_not_attachments() {
    let html = read_course(
        &backup_with(
            &[("1", "label", "Welcome", "activities/label_1"), ("2", "page", "Notes", "activities/page_2")],
            &[
                (
                    "activities/label_1/label.xml",
                    "<activity><label><name>Welcome</name><intro>&lt;p&gt;Hello there&lt;/p&gt;</intro></label></activity>".into(),
                ),
                (
                    "activities/page_2/page.xml",
                    "<activity><page><name>Notes</name><intro></intro><content>Read me</content></page></activity>".into(),
                ),
                (
                    "activities/page_2/inforef.xml",
                    "<inforef><fileref><file><id>1</id></file><file><id>2</id></file></fileref></inforef>".into(),
                ),
                (
                    "files.xml",
                    "<files><file id=\"1\"><filearea>intro</filearea><filename>picture.png</filename></file>\
                     <file id=\"2\"><filearea>content</filearea><filename>notes.pdf</filename></file></files>"
                        .into(),
                ),
            ],
        ),
        "mbz",
    )
    .unwrap();
    assert!(html.contains("<p>Hello there</p>"), "{html}");
    assert!(!html.contains("<h3>Welcome</h3>"), "{html}");
    assert!(html.contains("<h3>Notes</h3>"), "{html}");
    assert!(html.contains("<li>notes.pdf (PDF)</li>"), "{html}");
    assert!(!html.contains("picture.png"), "{html}");
}

#[test]
fn an_entry_without_a_folder_loses_only_its_own_text() {
    let html = read_course(
        &backup_with(
            &[
                ("1", "page", "Lost", ""),
                ("2", "page", "Kept", "activities/page_2"),
            ],
            &[(
                "activities/page_2/page.xml",
                "<activity><page><name>Kept</name><content>Still here</content></page></activity>"
                    .into(),
            )],
        ),
        "mbz",
    )
    .unwrap();
    assert!(html.contains("<h3>Lost</h3><h3>Kept</h3>"), "{html}");
    assert!(html.contains("Still here"), "{html}");
    // a section with no folder keeps its title from the backup
    let bare = BACKUP.replace(
        "<sections/>",
        "<sections><section><sectionid>1</sectionid><title>Plain</title><directory></directory></section></sections>",
    );
    let html = read_course(&tar(&[("moodle_backup.xml", bare.as_bytes())]), "mbz").unwrap();
    assert!(html.contains("<h2>Plain</h2>"), "{html}");
}

#[test]
fn every_read_of_a_part_is_charged_to_one_budget() {
    assert_eq!(MAX_READ, 2 * MAX_KEPT);
    let mut archive = Archive::new();
    assert_eq!(archive.read_left.get(), MAX_READ);
    archive.keep("a.xml".into(), b"<a/>".to_vec()).unwrap();
    // a tiny part still costs the floor, so two reads use up a budget of two floors
    archive.read_left.set(2 * READ_FLOOR);
    assert!(archive.text("a.xml").unwrap().is_ok());
    assert!(archive.text("a.xml").unwrap().is_ok());
    assert_eq!(
        archive.text("a.xml").unwrap().unwrap_err(),
        "course too large"
    );
}

#[test]
fn many_references_to_one_tiny_part_stop_early() {
    // 40,000 reads of a topic that writes nothing, more than the floor allows
    let files = "<file href=\"d.xml\"/>".repeat(200);
    let items = "<item identifierref=\"r\"/>".repeat(200);
    let manifest = format!(
        "<manifest><organizations><organization>{items}</organization></organizations>\
         <resources><resource identifier=\"r\" type=\"imsdt_xmlv1p1\">{files}</resource></resources></manifest>"
    );
    let archive = zip(&[
        ("imsmanifest.xml", manifest.as_bytes()),
        ("d.xml", b"<topic/>"),
    ]);
    assert_eq!(error(read_course(&archive, "imscc")), "course too large");
}

#[test]
fn sections_that_share_an_id_write_its_activities_once() {
    let backup = BACKUP
        .replace(
            "<activities/>",
            "<activities><activity><moduleid>1</moduleid><sectionid>1</sectionid>\
             <modulename>page</modulename><title>Only</title></activity></activities>",
        )
        .replace(
            "<sections/>",
            &format!(
                "<sections>{}</sections>",
                "<section><sectionid>1</sectionid><title>Same</title></section>".repeat(3)
            ),
        );
    let html = read_course(&tar(&[("moodle_backup.xml", backup.as_bytes())]), "mbz").unwrap();
    assert_eq!(html.matches("<h3>Only</h3>").count(), 1, "{html}");
    assert!(
        html.contains("<h2>Same</h2><h3>Only</h3><h2>Same</h2><h2>Same</h2>"),
        "{html}"
    );
}

#[test]
fn the_first_place_a_module_is_named_in_the_sequence_wins() {
    let backup = BACKUP
        .replace(
            "<activities/>",
            "<activities><activity><moduleid>1</moduleid><sectionid>1</sectionid>\
             <modulename>page</modulename><title>One</title></activity><activity><moduleid>2</moduleid>\
             <sectionid>1</sectionid><modulename>page</modulename><title>Two</title></activity></activities>",
        )
        .replace(
            "<sections/>",
            "<sections><section><sectionid>1</sectionid><directory>s</directory></section></sections>",
        );
    let section =
        b"<section><number>1</number><name>Week</name><sequence>2,1,2</sequence></section>";
    let html = read_course(
        &tar(&[
            ("moodle_backup.xml", backup.as_bytes()),
            ("s/section.xml", section),
        ]),
        "mbz",
    )
    .unwrap();
    assert!(
        html.contains("<h2>Week</h2><h3>Two</h3><h3>One</h3>"),
        "{html}"
    );
}

#[test]
fn the_outline_may_reach_its_limit_but_not_pass_it() {
    let mut out = Out(String::new());
    out.push(&"x".repeat(MAX_HTML)).unwrap();
    assert_eq!(out.push("y").unwrap_err(), "course too large");
}

#[test]
fn many_references_to_one_large_part_stop_early() {
    // a page that writes nothing, named by more activities than the read budget allows
    let filler = " ".repeat(15 * MIB);
    let page =
        format!("<activity><page><name>P</name><content></content></page>{filler}</activity>");
    let activities: Vec<(String, &str, &str, &str)> = (0..1000)
        .map(|i| (i.to_string(), "page", "P", "activities/page_1"))
        .collect();
    let activities: Vec<(&str, &str, &str, &str)> = activities
        .iter()
        .map(|(m, k, t, d)| (m.as_str(), *k, *t, *d))
        .collect();
    let archive = backup_with(&activities, &[("activities/page_1/page.xml", page)]);
    assert_eq!(error(read_course(&archive, "mbz")), "course too large");
}

#[test]
fn a_ustar_prefix_is_joined_to_the_name_but_an_old_gnu_header_has_none() {
    let course = "<course><fullname>Prefixed</fullname><summary></summary></course>";
    let build = |magic: &[u8; 8]| {
        let mut out = tar(&[("moodle_backup.xml", BACKUP.as_bytes())]);
        out.truncate(out.len() - 1024);
        out.extend_from_slice(&header_with(
            "course.xml",
            "course",
            course.len(),
            b'0',
            magic,
        ));
        out.extend_from_slice(course.as_bytes());
        out.resize(out.len().div_ceil(512) * 512, 0);
        out.extend_from_slice(&[0; 1024]);
        out
    };
    let posix = read_course(&build(b"ustar\x0000"), "mbz").unwrap();
    assert!(posix.starts_with("<h1>Prefixed</h1>"), "{posix}");
    // old GNU tar keeps times where the prefix would be, so they must not join the name
    let gnu = read_course(&build(b"ustar  \0"), "mbz").unwrap();
    assert!(gnu.starts_with("<h1>Course</h1>"), "{gnu}");
}

#[test]
fn a_checksum_with_a_sign_is_damage() {
    let mut block = tar(&[("moodle_backup.xml", BACKUP.as_bytes())]);
    let sum = octal(&block[148..156]).unwrap();
    block[148..156].copy_from_slice(format!("+{sum:05o}\0 ").as_bytes());
    assert_eq!(error(read_course(&block, "mbz")), "damaged archive");
}
