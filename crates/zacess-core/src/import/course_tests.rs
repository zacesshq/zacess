//! Course exports go through the same document reader as the other packages.

use super::{Tools, import_file_with};
use crate::model::{BlockKind, SourceFormat};
use std::path::Path;

fn fixture(name: &str) -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures")
        .join(name)
}

#[test]
fn course_exports_become_outlines_named_after_the_course() {
    for (file, title, first_section) in [
        ("moodle.mbz", "Signals and Systems", "General"),
        ("cartridge.imscc", "Control Engineering", "Week 1"),
    ] {
        let document = import_file_with(&fixture(file), &Tools::default())
            .unwrap()
            .document;
        assert_eq!(document.title, title);
        assert_eq!(document.source.file_name, file);
        assert_eq!(document.source.format, SourceFormat::Other);
        let headings: Vec<(u8, String)> = document
            .blocks
            .iter()
            .filter_map(|b| match &b.kind {
                BlockKind::Heading { level, .. } => Some((*level, b.text())),
                _ => None,
            })
            .collect();
        assert_eq!(headings[0], (1, title.to_string()), "{file}");
        assert_eq!(headings[1], (2, first_section.to_string()), "{file}");
        assert!(
            document
                .blocks
                .iter()
                .any(|b| matches!(b.kind, BlockKind::List { .. })),
            "{file}"
        );
    }
}

#[test]
fn a_course_export_that_is_not_one_is_an_error() {
    let dir = std::env::temp_dir();
    // the reader is given the bytes of a real Word file under a course extension
    let word = std::fs::read(fixture("visits.docx")).unwrap();
    let path = dir.join(format!("zacess-not-a-course-{}.imscc", std::process::id()));
    std::fs::write(&path, word).unwrap();
    let result = import_file_with(&path, &Tools::default());
    std::fs::remove_file(&path).unwrap();
    assert!(result.is_err());
}
