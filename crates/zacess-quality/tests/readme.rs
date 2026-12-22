//! The fixtures README names every document the suite scores, so a fixture cannot join the
//! manifest without a row that says what it tests.

use std::collections::BTreeSet;
use std::path::Path;
use zacess_quality::ManifestEntry;

fn fixtures() -> &'static Path {
    Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/fixtures"))
}

/// The file and category of every row in the table of the README's Fixtures section. One cell can
/// name several files. A name that starts with a dot takes the stem of the full name before it,
/// so "`equations.docx`, `.pptx`" is two files.
fn table(readme: &str) -> Vec<(String, String)> {
    let section = readme
        .split("\n## ")
        .find(|part| part.starts_with("Fixtures\n"))
        .expect("the README has a Fixtures section");
    let mut rows = Vec::new();
    // markdown still renders a row indented by a few spaces, so an indented row is read too.
    // the first two lines of the table are its header and the line under it
    for line in section
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with('|'))
        .skip(2)
    {
        let mut cells = line.trim_matches('|').splitn(3, '|').map(str::trim);
        let (names, category) = (cells.next().unwrap_or(""), cells.next().unwrap_or(""));
        // a name outside backticks would be skipped, so its row could name any file and still pass
        assert!(
            names.contains('`'),
            "row names no file in backticks: {line}"
        );
        // an odd count would show a stray backtick and shift which text counts as a name
        assert!(
            names.matches('`').count() % 2 == 0,
            "row has an unclosed backtick: {line}"
        );
        // the text between backticked names may only be one comma or one "and", so a bare name
        // on either side of a backticked one cannot slip through
        for gap in names.split('`').step_by(2) {
            assert!(
                matches!(gap.trim(), "" | "," | "and"),
                "row names a file outside backticks or joins two names oddly: {line}"
            );
        }
        let mut stem = "";
        for name in names.split('`').skip(1).step_by(2) {
            let file = if name.starts_with('.') {
                format!("{stem}{name}")
            } else {
                stem = name.rsplit_once('.').map_or(name, |(base, _)| base);
                name.to_string()
            };
            rows.push((file, category.to_lowercase()));
        }
    }
    rows
}

/// The rows as a set. Two rows for one file would let one of them go stale unnoticed.
fn distinct(rows: &[(String, String)]) -> BTreeSet<(String, String)> {
    let listed: BTreeSet<_> = rows.iter().cloned().collect();
    assert_eq!(listed.len(), rows.len(), "a file has two rows: {rows:?}");
    listed
}

#[test]
fn a_cell_can_name_several_files_of_one_stem() {
    let readme = "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
                  | `a.docx`, `.pptx` and `b.odt` | Documents | Words |\n| `c.png` | QR | A code |\n\n## Next\n\n| `d.pdf` | Later | Not in the table |\n";
    let named = |file: &str, category: &str| (file.to_string(), category.to_string());
    assert_eq!(
        table(readme),
        [
            named("a.docx", "documents"),
            named("a.pptx", "documents"),
            named("b.odt", "documents"),
            named("c.png", "qr"),
        ]
    );
}

#[test]
#[should_panic(expected = "row names no file in backticks")]
fn a_row_without_a_backticked_name_is_refused() {
    table(
        "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
         | ghost.pdf | Documents | Not a fixture |\n",
    );
}

#[test]
#[should_panic(expected = "row names a file outside backticks")]
fn a_bare_name_beside_a_backticked_one_is_refused() {
    table(
        "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
         | `outline.rtf` and ghost.pdf | Documents | Not a fixture |\n",
    );
}

#[test]
#[should_panic(expected = "row names a file outside backticks")]
fn a_bare_name_before_a_backticked_one_is_refused() {
    table(
        "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
         | ghost.pdf, `outline.rtf` | Documents | Not a fixture |\n",
    );
}

#[test]
#[should_panic(expected = "joins two names oddly")]
fn a_doubled_joiner_is_refused() {
    table(
        "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
         | `outline.rtf` and and `ghost.pdf` | Documents | Not a fixture |\n",
    );
}

#[test]
#[should_panic(expected = "row has an unclosed backtick")]
fn an_unclosed_backtick_is_refused() {
    table(
        "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
         | `outline.rtf | Documents | Not a fixture |\n",
    );
}

#[test]
fn an_indented_row_is_read() {
    let readme = "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
                  \x20\x20| `ghost.pdf` | Documents | Indented |\n";
    assert_eq!(
        table(readme),
        [("ghost.pdf".to_string(), "documents".to_string())]
    );
}

#[test]
#[should_panic(expected = "a file has two rows")]
fn a_file_with_two_rows_is_refused() {
    distinct(&table(
        "# Suite\n\n## Fixtures\n\n| Fixture | Category | What it tests |\n| --- | --- | --- |\n\
         | `course.rtf` | Documents | Flat RTF |\n| `course.rtf` | Documents | Again |\n",
    ));
}

#[test]
fn the_readme_has_a_row_for_every_fixture_in_the_manifest() {
    let readme = std::fs::read_to_string(fixtures().join("README.md")).unwrap();
    let manifest: Vec<ManifestEntry> =
        serde_json::from_str(&std::fs::read_to_string(fixtures().join("manifest.json")).unwrap())
            .unwrap();
    let listed = distinct(&table(&readme));
    let scored: BTreeSet<_> = manifest
        .into_iter()
        .map(|entry| (entry.file, entry.category))
        .collect();
    assert!(!scored.is_empty());
    let unlisted: Vec<_> = scored.difference(&listed).collect();
    let unscored: Vec<_> = listed.difference(&scored).collect();
    assert!(
        unlisted.is_empty() && unscored.is_empty(),
        "fixtures with no row or the wrong category: {unlisted:?}\nrows for no fixture: {unscored:?}"
    );
}
