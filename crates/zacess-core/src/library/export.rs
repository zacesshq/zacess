//! Exporting the whole library to open formats and reading such an export back.
//!
//! The layout is documented in `docs/library.md`: a `library.json` manifest, each document as
//! model JSON plus a standalone HTML page, each note as Markdown, each profile as JSON, each deck as
//! JSON plus Anki text and Notion CSV, each study plan as JSON, each clip as JSON plus an HTML page
//! when it holds a document and every earlier version under `history/`.

use super::{ItemId, ItemInfo, ItemKind, Library, LibraryError, Note};
use crate::clip::{ClipContent, ClipEntry};
use crate::export::{ExportOptions, to_html};
use crate::model::Document;
use crate::recording::RecordingEntry;
use crate::study::{AnkiOptions, Deck, Plan};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// The format of the manifest written by this build.
pub const EXPORT_FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    pub format: String,
    pub format_version: u32,
    pub exported_at: i64,
    pub items: Vec<ManifestItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ManifestItem {
    #[serde(flatten)]
    pub info: ItemInfo,
    /// The current content, relative to the export directory.
    pub path: String,
    /// Every version including the current one, relative to the export directory.
    pub history: Vec<ManifestVersion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ManifestVersion {
    pub number: u32,
    pub saved_at: i64,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportSummary {
    pub directory: PathBuf,
    pub items: usize,
    pub versions: usize,
}

type Result<T> = std::result::Result<T, LibraryError>;

/// A version read from an export: its number, when it was saved and its content.
type Version = (u32, i64, String);

impl Library {
    /// Writes every item, including the bin, with its full history.
    pub fn export_all(&self, dir: &Path) -> Result<ExportSummary> {
        std::fs::create_dir_all(dir)?;
        let mut manifest = Manifest {
            format: "zacess-library".into(),
            format_version: EXPORT_FORMAT_VERSION,
            exported_at: (self.clock)(),
            items: Vec::new(),
        };
        let mut version_count = 0;
        for info in self.all_items()? {
            let (folder, extension) = match info.kind {
                ItemKind::Document => ("documents", "json"),
                ItemKind::Note => ("notes", "md"),
                ItemKind::Profile => ("profiles", "json"),
                ItemKind::Recording => ("recordings", "json"),
                ItemKind::Deck => ("decks", "json"),
                ItemKind::StudyPlan => ("study_plans", "json"),
                ItemKind::Clip => ("clips", "json"),
            };
            std::fs::create_dir_all(dir.join(folder))?;
            let current = self.version_content(&info.id, info.current_version)?;
            let path = format!("{folder}/{}.{extension}", info.id);
            std::fs::write(dir.join(&path), readable(info.kind, &current)?)?;
            if info.kind == ItemKind::Document {
                let document = Document::from_json(&current)?;
                std::fs::write(
                    dir.join(format!("{folder}/{}.html", info.id)),
                    to_html(&document, &page_options()),
                )?;
            }
            if info.kind == ItemKind::Clip
                && let ClipContent::Document { document } =
                    serde_json::from_str::<ClipEntry>(&current)?.content
            {
                std::fs::write(
                    dir.join(format!("{folder}/{}.html", info.id)),
                    to_html(&document, &page_options()),
                )?;
            }
            if info.kind == ItemKind::Deck {
                let deck: Deck = serde_json::from_str(&current)?;
                let anki = AnkiOptions {
                    deck: Some(deck.name.clone()),
                    ..AnkiOptions::default()
                };
                std::fs::write(
                    dir.join(format!("{folder}/{}.anki.txt", info.id)),
                    deck.to_anki_text_with(&anki),
                )?;
                std::fs::write(
                    dir.join(format!("{folder}/{}.notion.csv", info.id)),
                    deck.to_notion_csv(manifest.exported_at),
                )?;
            }

            let history_dir = dir.join("history").join(info.id.to_string());
            std::fs::create_dir_all(&history_dir)?;
            let mut history = Vec::new();
            for version in self.versions(&info.id)? {
                let relative = format!("history/{}/{}.json", info.id, version.number);
                std::fs::write(
                    dir.join(&relative),
                    self.version_content(&info.id, version.number)?,
                )?;
                history.push(ManifestVersion {
                    number: version.number,
                    saved_at: version.saved_at,
                    path: relative,
                });
                version_count += 1;
            }
            manifest.items.push(ManifestItem {
                info,
                path,
                history,
            });
        }
        std::fs::write(
            dir.join("library.json"),
            serde_json::to_string_pretty(&manifest)? + "\n",
        )?;
        Ok(ExportSummary {
            directory: dir.to_path_buf(),
            items: manifest.items.len(),
            versions: version_count,
        })
    }

    /// Reads an export back, keeping every id, time and version. Items already in the library are
    /// left alone.
    pub fn import_all(&mut self, dir: &Path) -> Result<usize> {
        let manifest: Manifest =
            serde_json::from_str(&std::fs::read_to_string(dir.join("library.json"))?)?;
        if manifest.format != "zacess-library" {
            return Err(LibraryError::Export(format!(
                "{} is not a Zacess library export",
                manifest.format
            )));
        }
        if manifest.format_version > EXPORT_FORMAT_VERSION {
            return Err(LibraryError::Export(format!(
                "export format {} is newer than this build reads",
                manifest.format_version
            )));
        }
        // every item is checked and read before any is stored, so a refused backup changes nothing
        let mut ready: Vec<(ItemInfo, Vec<Version>)> = Vec::new();
        let mut seen = HashSet::new();
        for item in manifest.items {
            // the id becomes a file name in the next export, so it must not name a path
            if !item.info.id.is_file_safe() {
                return Err(LibraryError::Export(format!(
                    "item id {:?} is not a plain name",
                    shorten(&item.info.id.0)
                )));
            }
            if self.item(&item.info.id).is_ok() || !seen.insert(item.info.id.clone()) {
                continue;
            }
            let mut versions = Vec::new();
            let mut numbers = HashSet::new();
            for version in &item.history {
                // the store keeps one row per number, so a repeat would fail only after earlier
                // items were stored
                if !numbers.insert(version.number) {
                    return Err(LibraryError::Export(format!(
                        "item {} has version {} twice",
                        item.info.id, version.number
                    )));
                }
                let content = std::fs::read_to_string(inside(dir, &version.path)?)?;
                validate(item.info.kind, &content)?;
                versions.push((version.number, version.saved_at, content));
            }
            if versions.is_empty() {
                return Err(LibraryError::Export(format!(
                    "item {} has no versions",
                    item.info.id
                )));
            }
            ready.push((item.info, versions));
        }
        // a full disk part way through a restore must leave the existing library intact
        let tx = self.conn.transaction()?;
        for (info, versions) in &ready {
            Self::insert_item(&tx, info, versions)?;
        }
        tx.commit()?;
        Ok(ready.len())
    }
}

/// The export carries no image files, so its pages refer to none and load nothing.
fn page_options() -> ExportOptions<'static> {
    ExportOptions {
        self_contained: true,
        ..ExportOptions::default()
    }
}

/// A path from the manifest, resolved inside the export folder. The manifest comes from a backup
/// that may have been edited, so a path that is absolute, climbs with `..` or follows a link out
/// of the folder is refused rather than read. The resolved path is returned so the file read is
/// the one that was checked, not one a link swapped in later points at.
fn inside(dir: &Path, relative: &str) -> Result<PathBuf> {
    use std::path::Component;
    let refuse = |why: &str| LibraryError::Export(format!("{:?} {why}", shorten(relative)));
    let path = Path::new(relative);
    if relative.is_empty()
        || relative.contains('\\')
        || !path
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err(refuse("is outside the export folder"));
    }
    // a missing file or a dangling link is reported as missing and never read
    let full = dir.join(path).canonicalize()?;
    if !full.starts_with(dir.canonicalize()?) {
        return Err(refuse("is outside the export folder"));
    }
    // a folder or a pipe is not content: reading a pipe would wait forever
    if !std::fs::metadata(&full)?.is_file() {
        return Err(refuse("is not a file"));
    }
    Ok(full)
}

/// A manifest value cut short for an error message, so a crafted path cannot make the message huge.
fn shorten(text: &str) -> String {
    const LIMIT: usize = 200;
    match text.char_indices().nth(LIMIT) {
        Some((end, _)) => format!("{}...", &text[..end]),
        None => text.to_string(),
    }
}

/// The readable form of an item's content: pretty JSON for every kind but notes, Markdown with
/// the title as its heading for notes.
fn readable(kind: ItemKind, content: &str) -> Result<String> {
    Ok(match kind {
        ItemKind::Document => Document::from_json(content)?.to_json_pretty()?,
        ItemKind::Profile => content.to_string(),
        ItemKind::Recording => {
            serde_json::to_string_pretty(&serde_json::from_str::<RecordingEntry>(content)?)? + "\n"
        }
        ItemKind::Deck => {
            serde_json::to_string_pretty(&serde_json::from_str::<Deck>(content)?)? + "\n"
        }
        ItemKind::StudyPlan => {
            serde_json::to_string_pretty(&serde_json::from_str::<Plan>(content)?)? + "\n"
        }
        ItemKind::Clip => {
            serde_json::to_string_pretty(&serde_json::from_str::<ClipEntry>(content)?)? + "\n"
        }
        ItemKind::Note => {
            let note: Note = serde_json::from_str(content)?;
            let mut md = format!("# {}\n\n", note.title.trim());
            if let Some(document) = &note.document {
                md.push_str(&format!("Attached to document `{document}`"));
                if let Some(block) = note.block {
                    md.push_str(&format!(", block `{block}`"));
                }
                md.push_str("\n\n");
            }
            md.push_str(note.text.trim_end());
            md.push('\n');
            md
        }
    })
}

fn validate(kind: ItemKind, content: &str) -> Result<()> {
    match kind {
        ItemKind::Document => {
            Document::from_json(content)?;
        }
        ItemKind::Note => {
            serde_json::from_str::<Note>(content)?;
        }
        ItemKind::Profile => {
            crate::profile::ReadingProfile::from_json(content)?;
        }
        ItemKind::Recording => {
            serde_json::from_str::<RecordingEntry>(content)?;
        }
        ItemKind::Deck => {
            serde_json::from_str::<Deck>(content)?;
        }
        ItemKind::StudyPlan => {
            serde_json::from_str::<Plan>(content)?;
        }
        ItemKind::Clip => {
            let entry = serde_json::from_str::<ClipEntry>(content)?;
            if let ClipContent::Document { document } = entry.content {
                // the document inside is checked against its own schema version too
                Document::from_json(&serde_json::to_string(&*document)?)?;
            }
        }
    }
    Ok(())
}

impl ItemId {
    /// Whether an id is safe to use as a file name in an export.
    pub fn is_file_safe(&self) -> bool {
        !self.0.is_empty()
            && self
                .0
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BlockKind, Origin, Rect, Run, Source, SourceFormat};
    use crate::profile::{Preset, ReadingProfile};

    fn document(title: &str, text: &str) -> Document {
        let mut doc = Document::new(
            title,
            Source {
                file_name: "n.pdf".into(),
                format: SourceFormat::Pdf,
            },
        );
        let origin = Origin::new(1, Rect::new(0.0, 0.0, 10.0, 10.0));
        doc.push(
            BlockKind::paragraph(vec![Run::native(text, origin)]),
            origin,
        );
        doc
    }

    #[test]
    fn an_export_holds_every_item_in_open_formats_and_imports_back_whole() {
        let mut lib = Library::open_in_memory().unwrap();
        let doc_id = lib.create_document(&document("Week 3", "first")).unwrap();
        lib.save_document(&doc_id, &document("Week 3", "second"))
            .unwrap();
        let note_id = lib
            .create_note(&Note {
                title: "Check".into(),
                text: "Looks wrong".into(),
                document: Some(doc_id.clone()),
                block: Some(crate::model::BlockId(1)),
            })
            .unwrap();
        let profile_id = lib
            .create_profile(&ReadingProfile::preset(Preset::DyslexiaFriendly))
            .unwrap();
        let binned = lib.create_document(&document("Binned", "gone")).unwrap();
        lib.delete(&binned).unwrap();
        assert!(doc_id.is_file_safe());

        let dir = tempfile::tempdir().unwrap();
        let summary = lib.export_all(dir.path()).unwrap();
        assert_eq!((summary.items, summary.versions), (4, 5));

        let manifest: Manifest = serde_json::from_str(
            &std::fs::read_to_string(dir.path().join("library.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(manifest.format, "zacess-library");
        assert_eq!(manifest.items.len(), 4);
        let doc_item = manifest.items.iter().find(|i| i.info.id == doc_id).unwrap();
        assert_eq!(doc_item.history.len(), 2);
        assert!(dir.path().join(&doc_item.path).is_file());
        assert!(
            dir.path()
                .join(format!("documents/{doc_id}.html"))
                .is_file()
        );
        let note_md =
            std::fs::read_to_string(dir.path().join(format!("notes/{note_id}.md"))).unwrap();
        assert!(note_md.starts_with("# Check\n\nAttached to document `"));
        assert!(note_md.ends_with("Looks wrong\n"));
        assert!(
            dir.path()
                .join(format!("profiles/{profile_id}.json"))
                .is_file()
        );
        let binned_item = manifest.items.iter().find(|i| i.info.id == binned).unwrap();
        assert!(binned_item.info.deleted_at.is_some());

        let mut fresh = Library::open_in_memory().unwrap();
        assert_eq!(fresh.import_all(dir.path()).unwrap(), 4);
        assert_eq!(fresh.document(&doc_id).unwrap().plain_text(), "second");
        assert_eq!(
            fresh.document_version(&doc_id, 1).unwrap().plain_text(),
            "first"
        );
        assert_eq!(fresh.note(&note_id).unwrap().text, "Looks wrong");
        assert_eq!(
            fresh.profile(&profile_id).unwrap().name,
            "Dyslexia-Friendly"
        );
        assert_eq!(fresh.bin().unwrap().len(), 1);
        assert_eq!(
            fresh.versions(&doc_id).unwrap(),
            lib.versions(&doc_id).unwrap()
        );
        // importing again changes nothing
        assert_eq!(fresh.import_all(dir.path()).unwrap(), 0);
    }

    #[test]
    fn foreign_or_newer_exports_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("library.json"),
            r#"{"format":"other","format_version":1,"exported_at":0,"items":[]}"#,
        )
        .unwrap();
        let mut lib = Library::open_in_memory().unwrap();
        assert!(matches!(
            lib.import_all(dir.path()),
            Err(LibraryError::Export(_))
        ));
        std::fs::write(
            dir.path().join("library.json"),
            r#"{"format":"zacess-library","format_version":99,"exported_at":0,"items":[]}"#,
        )
        .unwrap();
        assert!(matches!(
            lib.import_all(dir.path()),
            Err(LibraryError::Export(_))
        ));
    }

    #[test]
    fn decks_and_plans_export_with_anki_and_notion_files_and_read_back_equal() {
        use crate::study::{Deck, Plan, Rating, Session};
        let mut lib = Library::open_in_memory()
            .unwrap()
            .with_clock(|| 86_400 * 100);
        let mut deck = Deck::new("Signals");
        deck.add_card("Is x < y?", "Yes,\nalways", None, 0);
        deck.review(1, Rating::Good, 10).unwrap();
        let deck_id = lib.create_deck(&deck).unwrap();
        let mut session = Session::start(ItemId("d-1".into()), 10);
        session.cards_reviewed = 4;
        let plan = Plan {
            name: "Exams".into(),
            sessions: vec![session],
            utc_offset_minutes: -300,
            ..Default::default()
        };
        let plan_id = lib.create_study_plan(&plan).unwrap();

        let dir = tempfile::tempdir().unwrap();
        lib.export_all(dir.path()).unwrap();
        let read = |p: String| std::fs::read_to_string(dir.path().join(p)).unwrap();
        let json: Deck = serde_json::from_str(&read(format!("decks/{deck_id}.json"))).unwrap();
        assert_eq!(json, deck);
        let anki = read(format!("decks/{deck_id}.anki.txt"));
        assert_eq!(
            anki,
            deck.to_anki_text_with(&crate::study::AnkiOptions {
                deck: Some("Signals".into()),
                html: true,
            })
        );
        assert!(
            anki.contains("#deck:Signals\n") && anki.contains("Is x &lt; y?\tYes,<br>always\t")
        );
        let notion = read(format!("decks/{deck_id}.notion.csv"));
        assert!(notion.starts_with("Name,Answer,Source,Due,Reviews,Recall,Tags,Deck\n"));
        assert!(notion.contains("Is x < y?,\"Yes,\nalways\","));
        let plan_json: Plan =
            serde_json::from_str(&read(format!("study_plans/{plan_id}.json"))).unwrap();
        assert_eq!(plan_json, plan);

        let mut fresh = Library::open_in_memory().unwrap();
        assert_eq!(fresh.import_all(dir.path()).unwrap(), 2);
        assert_eq!(fresh.deck(&deck_id).unwrap(), deck);
        assert_eq!(fresh.study_plan(&plan_id).unwrap(), plan);
        assert_eq!(fresh.item(&plan_id).unwrap().title, "Exams");
    }

    /// Writes a manifest with one item whose versions are at the given paths.
    fn manifest(dir: &Path, kind: ItemKind, id: &str, paths: &[&str]) {
        let manifest = Manifest {
            format: "zacess-library".into(),
            format_version: EXPORT_FORMAT_VERSION,
            exported_at: 0,
            items: vec![ManifestItem {
                info: ItemInfo {
                    id: ItemId(id.into()),
                    kind,
                    title: "T".into(),
                    created_at: 0,
                    updated_at: 0,
                    deleted_at: None,
                    current_version: paths.len() as u32,
                },
                path: "x.json".into(),
                history: paths
                    .iter()
                    .enumerate()
                    .map(|(i, p)| ManifestVersion {
                        number: i as u32 + 1,
                        saved_at: 0,
                        path: (*p).into(),
                    })
                    .collect(),
            }],
        };
        std::fs::write(
            dir.join("library.json"),
            serde_json::to_string(&manifest).unwrap(),
        )
        .unwrap();
    }

    fn import(dir: &Path) -> Result<usize> {
        Library::open_in_memory().unwrap().import_all(dir)
    }

    #[test]
    fn manifest_paths_outside_the_export_folder_are_refused() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("export");
        std::fs::create_dir_all(dir.join("history")).unwrap();
        let note = r#"{"title":"Stolen","text":"secret"}"#;
        std::fs::write(root.path().join("outside.json"), note).unwrap();
        std::fs::write(dir.join("history/ok.json"), note).unwrap();
        let absolute = root.path().join("outside.json");
        for path in [
            "../outside.json",
            "history/../../outside.json",
            absolute.to_str().unwrap(),
            "/outside.json",
            "",
            "history\\..\\..\\outside.json",
            // missing targets are refused for the climb itself, not reported as missing
            "../missing-outside.json",
            "history/../missing.json",
        ] {
            manifest(&dir, ItemKind::Note, "n-1", &["history/ok.json", path]);
            let err = import(&dir).unwrap_err();
            assert!(
                matches!(&err, LibraryError::Export(m) if m.contains("outside the export folder")),
                "{path:?}: {err}"
            );
        }
        manifest(
            &dir,
            ItemKind::Note,
            "n-1",
            &["history/ok.json", "./history/ok.json"],
        );
        assert_eq!(import(&dir).unwrap(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_export_folder_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("export");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            root.path().join("outside.json"),
            r#"{"title":"Stolen","text":"secret"}"#,
        )
        .unwrap();
        std::os::unix::fs::symlink(root.path().join("outside.json"), dir.join("link.json"))
            .unwrap();
        manifest(&dir, ItemKind::Note, "n-1", &["link.json"]);
        assert!(matches!(import(&dir), Err(LibraryError::Export(_))));
        // a link that stays inside is an ordinary file
        std::fs::write(dir.join("real.json"), r#"{"title":"A","text":"b"}"#).unwrap();
        std::os::unix::fs::symlink(dir.join("real.json"), dir.join("near.json")).unwrap();
        manifest(&dir, ItemKind::Note, "n-1", &["near.json"]);
        assert_eq!(import(&dir).unwrap(), 1);
    }

    #[test]
    fn an_item_with_no_versions_or_a_missing_file_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        manifest(dir.path(), ItemKind::Note, "n-1", &[]);
        assert!(
            matches!(import(dir.path()), Err(LibraryError::Export(m)) if m.contains("has no versions"))
        );
        manifest(dir.path(), ItemKind::Note, "n-1", &["history/n-1/1.json"]);
        assert!(matches!(import(dir.path()), Err(LibraryError::Io(_))));
    }

    #[test]
    fn content_that_does_not_match_its_kind_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("bad.json"), r#"{"neither":"kind"}"#).unwrap();
        std::fs::write(dir.path().join("broken.json"), "{").unwrap();
        for kind in [
            ItemKind::Document,
            ItemKind::Note,
            ItemKind::Profile,
            ItemKind::Recording,
            ItemKind::Deck,
            ItemKind::StudyPlan,
            ItemKind::Clip,
        ] {
            for file in ["bad.json", "broken.json"] {
                manifest(dir.path(), kind, "i-1", &[file]);
                let mut lib = Library::open_in_memory().unwrap();
                assert!(lib.import_all(dir.path()).is_err(), "{kind:?} {file}");
                assert!(lib.item(&ItemId("i-1".into())).is_err(), "{kind:?} {file}");
            }
        }
    }

    #[test]
    fn only_plain_ids_are_file_safe_and_imported() {
        for id in ["abc", "d-1", "A_9", "0"] {
            assert!(ItemId(id.into()).is_file_safe(), "{id}");
        }
        for id in ["", "../x", "a/b", "a.b", "a b", "é", "a\\b", "/x"] {
            assert!(!ItemId(id.into()).is_file_safe(), "{id:?}");
        }
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("n.json"), r#"{"title":"A","text":"b"}"#).unwrap();
        manifest(dir.path(), ItemKind::Note, "../../escape", &["n.json"]);
        assert!(
            matches!(import(dir.path()), Err(LibraryError::Export(m)) if m.contains("not a plain name"))
        );
        // a crafted id cannot make the message huge
        manifest(dir.path(), ItemKind::Note, &"/".repeat(1_000), &["n.json"]);
        let err = import(dir.path()).unwrap_err().to_string();
        assert!(err.len() < 400, "{} bytes", err.len());
        assert!(err.contains("not a plain name"));
    }

    #[test]
    fn exported_pages_load_nothing_from_outside() {
        let mut lib = Library::open_in_memory().unwrap();
        let mut doc = document("Pictures", "text");
        doc.push(
            BlockKind::Image {
                alt_text: Some("Chart".into()),
                asset: Some("https://tracker.example/p.png".into()),
            },
            Origin::new(1, Rect::default()),
        );
        let id = lib.create_document(&doc).unwrap();
        let dir = tempfile::tempdir().unwrap();
        lib.export_all(dir.path()).unwrap();
        let html =
            std::fs::read_to_string(dir.path().join(format!("documents/{id}.html"))).unwrap();
        assert!(!html.contains("tracker.example"));
        assert!(html.contains("Content-Security-Policy"));
    }

    /// Adds an item with the given id and version paths to the manifest already in `dir`.
    fn add_item(dir: &Path, id: &str, paths: &[&str]) {
        let file = dir.join("library.json");
        let mut whole: Manifest =
            serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        let mut item = whole.items[0].clone();
        item.info.id = ItemId(id.into());
        item.history = paths
            .iter()
            .enumerate()
            .map(|(i, p)| ManifestVersion {
                number: i as u32 + 1,
                saved_at: 0,
                path: (*p).into(),
            })
            .collect();
        whole.items.push(item);
        std::fs::write(&file, serde_json::to_string(&whole).unwrap()).unwrap();
    }

    #[test]
    fn a_store_failure_rolls_back_every_item_in_the_import() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("n.json"), r#"{"title":"A","text":"b"}"#).unwrap();
        manifest(dir.path(), ItemKind::Note, "first", &["n.json"]);
        add_item(dir.path(), "second", &["n.json"]);
        let mut lib = Library::open_in_memory().unwrap();
        lib.conn
            .execute_batch(
                "CREATE TEMP TRIGGER stop_second BEFORE INSERT ON items
            WHEN NEW.id = 'second' BEGIN SELECT RAISE(ABORT, 'full'); END",
            )
            .unwrap();
        assert!(lib.import_all(dir.path()).is_err());
        assert!(lib.items(None).unwrap().is_empty());
    }

    #[test]
    fn a_refused_backup_stores_nothing() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("n.json"), r#"{"title":"A","text":"b"}"#).unwrap();
        for bad in ["../outside.json", "missing.json"] {
            manifest(dir.path(), ItemKind::Note, "good", &["n.json"]);
            add_item(dir.path(), "bad", &[bad]);
            let mut lib = Library::open_in_memory().unwrap();
            assert!(lib.import_all(dir.path()).is_err(), "{bad}");
            assert!(lib.item(&ItemId("good".into())).is_err(), "{bad}");
        }
        // a version number named twice is refused before the good item is stored
        manifest(dir.path(), ItemKind::Note, "good", &["n.json"]);
        add_item(dir.path(), "bad", &["n.json", "n.json"]);
        let file = dir.path().join("library.json");
        let mut whole: Manifest =
            serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        whole.items[1].history[1].number = 1;
        std::fs::write(&file, serde_json::to_string(&whole).unwrap()).unwrap();
        let mut lib = Library::open_in_memory().unwrap();
        let err = lib.import_all(dir.path()).unwrap_err();
        assert!(
            matches!(&err, LibraryError::Export(m) if m.contains("has version 1 twice")),
            "{err}"
        );
        assert!(lib.item(&ItemId("good".into())).is_err());
        manifest(dir.path(), ItemKind::Note, "n-1", &["n.json"]);
        add_item(dir.path(), "n-2", &["n.json"]);
        assert_eq!(import(dir.path()).unwrap(), 2);
    }

    #[test]
    fn an_id_named_twice_in_one_backup_is_imported_once() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("n.json"), r#"{"title":"A","text":"b"}"#).unwrap();
        manifest(dir.path(), ItemKind::Note, "n-1", &["n.json"]);
        add_item(dir.path(), "n-1", &["n.json"]);
        assert_eq!(import(dir.path()).unwrap(), 1);
    }

    #[test]
    fn a_folder_named_as_a_version_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("history/n-1")).unwrap();
        for path in ["history/n-1", ".", "history/"] {
            manifest(dir.path(), ItemKind::Note, "n-1", &[path]);
            let err = import(dir.path()).unwrap_err();
            assert!(
                matches!(&err, LibraryError::Export(m) if m.contains("is not a file")),
                "{path:?}: {err}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_pipe_named_as_a_version_is_refused_without_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let pipe = dir.path().join("p.json");
        let made = std::process::Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap();
        assert!(made.success());
        // a writer that closes at once, so a weakened check reads an empty pipe and fails the
        // test instead of hanging it
        let writer = {
            let pipe = pipe.clone();
            std::thread::spawn(move || drop(std::fs::OpenOptions::new().write(true).open(pipe)))
        };
        manifest(dir.path(), ItemKind::Note, "n-1", &["p.json"]);
        let result = import(dir.path());
        // opening both ends never waits. Holding them until the writer is done frees it however
        // late its thread reaches its own open
        let both = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&pipe)
            .unwrap();
        writer.join().unwrap();
        drop(both);
        let err = result.unwrap_err();
        assert!(
            matches!(&err, LibraryError::Export(m) if m.contains("is not a file")),
            "{err}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_checked_file_is_the_one_read() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("real.json"), "{}").unwrap();
        std::os::unix::fs::symlink(dir.path().join("real.json"), dir.path().join("near.json"))
            .unwrap();
        // the resolved target is returned, so swapping the link after the check changes nothing
        assert_eq!(
            inside(dir.path(), "near.json").unwrap(),
            dir.path().join("real.json").canonicalize().unwrap()
        );
        // a link to nothing is missing, not read
        std::os::unix::fs::symlink(dir.path().join("gone.json"), dir.path().join("dangle.json"))
            .unwrap();
        assert!(matches!(
            inside(dir.path(), "dangle.json"),
            Err(LibraryError::Io(_))
        ));
    }

    #[test]
    fn a_long_path_gives_a_short_message() {
        let dir = tempfile::tempdir().unwrap();
        let long = format!("../{}", "a".repeat(100_000));
        let err = inside(dir.path(), &long).unwrap_err().to_string();
        assert!(err.len() < 400, "{} bytes", err.len());
        assert!(err.contains("outside the export folder"));
        assert_eq!(shorten("é".repeat(300).as_str()).chars().count(), 203);
        assert_eq!(shorten("short"), "short");
    }
}
