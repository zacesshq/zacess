//! The capture inbox: clips kept as library items, each new until it is opened.

use super::{ItemId, ItemInfo, ItemKind, Library, LibraryError, Saved};
use crate::clip::{ClipContent, ClipEntry, ClipSource, InboxState};
use crate::model::{ModelError, SCHEMA_VERSION};
use rusqlite::{OptionalExtension, params};

type Result<T> = std::result::Result<T, LibraryError>;

/// One clip as the inbox lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct InboxItem {
    pub info: ItemInfo,
    pub state: InboxState,
    pub source: ClipSource,
}

fn read_entry(content: &str) -> Result<ClipEntry> {
    let entry: ClipEntry = serde_json::from_str(content)?;
    if let ClipContent::Document { document } = &entry.content
        && document.schema_version > SCHEMA_VERSION
    {
        return Err(ModelError::UnsupportedVersion {
            found: document.schema_version,
        }
        .into());
    }
    Ok(entry)
}

impl Library {
    pub fn create_clip(&mut self, entry: &ClipEntry) -> Result<ItemId> {
        self.create_item(ItemKind::Clip, &entry.title, &serde_json::to_string(entry)?)
    }

    pub fn save_clip(&mut self, id: &ItemId, entry: &ClipEntry) -> Result<Saved> {
        self.save_item(
            id,
            ItemKind::Clip,
            &entry.title,
            &serde_json::to_string(entry)?,
        )
    }

    /// Reads a clip without changing whether it is new.
    pub fn clip(&self, id: &ItemId) -> Result<ClipEntry> {
        read_entry(&self.current_content(id, ItemKind::Clip)?)
    }

    /// Reads a clip for the person to look at, marking it opened. Opening it again changes nothing.
    pub fn open_clip(&mut self, id: &ItemId) -> Result<ClipEntry> {
        let mut entry = self.clip(id)?;
        if entry.state == InboxState::New {
            entry.state = InboxState::Opened;
            self.save_clip(id, &entry)?;
        }
        Ok(entry)
    }

    /// Every readable clip not in the bin, most recently changed first. A clip this build cannot
    /// read (damaged or written by a newer build) is left out, so one bad row never hides the
    /// rest of the inbox. It stays in the library and a database failure is still an error.
    pub fn inbox(&self) -> Result<Vec<InboxItem>> {
        let mut inbox = Vec::new();
        for info in self.items(Some(ItemKind::Clip))? {
            let content = self.version_content(&info.id, info.current_version)?;
            let Ok(entry) = read_entry(&content) else {
                continue;
            };
            inbox.push(InboxItem {
                info,
                state: entry.state,
                source: entry.source,
            });
        }
        Ok(inbox)
    }

    /// How many clips have not been opened yet.
    pub fn new_clip_count(&self) -> Result<usize> {
        Ok(self
            .inbox()?
            .iter()
            .filter(|i| i.state == InboxState::New)
            .count())
    }

    /// A clip not in the bin with the same fingerprint, captured within `window` seconds of
    /// `captured_at`. SQLite reads the two fields from each clip's JSON, so no clip is loaded.
    pub fn find_duplicate_clip(
        &self,
        fingerprint: &str,
        captured_at: i64,
        window: i64,
    ) -> Result<Option<ItemId>> {
        // the bounds are worked out here with saturation: subtracting inside SQLite overflows
        // when a stored or requested time sits near the ends of the i64 range
        let window = window.saturating_abs();
        let (from, to) = (
            captured_at.saturating_sub(window),
            captured_at.saturating_add(window),
        );
        let found: Option<String> = self
            .conn
            .query_row(
                "SELECT items.id FROM items
                 JOIN versions ON versions.item_id = items.id
                     AND versions.number = items.current_version
                 WHERE items.kind = 'clip' AND items.deleted_at IS NULL
                     AND json_valid(versions.content)
                     AND json_extract(versions.content, '$.fingerprint') = ?1
                     AND json_extract(versions.content, '$.source.captured_at') BETWEEN ?2 AND ?3
                 ORDER BY items.created_at DESC, items.id DESC LIMIT 1",
                params![fingerprint, from, to],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.map(ItemId))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clip::{CaptureVia, DUPLICATE_WINDOW_SECS};
    use crate::model::{Document, Source, SourceFormat};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, Ordering};

    fn library() -> (Library, Arc<AtomicI64>) {
        let now = Arc::new(AtomicI64::new(10_000));
        let clock = now.clone();
        let lib = Library::open_in_memory()
            .unwrap()
            .with_clock(move || clock.load(Ordering::SeqCst));
        (lib, now)
    }

    fn link(title: &str, fingerprint: &str, captured_at: i64) -> ClipEntry {
        ClipEntry {
            title: title.into(),
            state: InboxState::New,
            source: ClipSource {
                via: CaptureVia::Extension,
                captured_at,
                url: Some("https://example.org/a".into()),
                page_title: None,
                file_name: None,
                selection_only: false,
            },
            fingerprint: fingerprint.into(),
            content: ClipContent::Link {
                url: "https://example.org/a".into(),
            },
        }
    }

    #[test]
    fn the_inbox_lists_live_clips_newest_first_and_counts_the_new_ones() {
        let (mut lib, now) = library();
        let first = lib.create_clip(&link("First", "f1", 100)).unwrap();
        now.store(10_100, Ordering::SeqCst);
        let second = lib.create_clip(&link("Second", "f2", 200)).unwrap();
        now.store(10_200, Ordering::SeqCst);
        let binned = lib.create_clip(&link("Binned", "f3", 300)).unwrap();
        lib.delete(&binned).unwrap();
        lib.create_note(&crate::library::Note {
            title: "Not a clip".into(),
            text: String::new(),
            document: None,
            block: None,
        })
        .unwrap();

        let inbox = lib.inbox().unwrap();
        let ids: Vec<_> = inbox.iter().map(|i| i.info.id.clone()).collect();
        assert_eq!(ids, [second.clone(), first.clone()]);
        assert!(inbox.iter().all(|i| i.state == InboxState::New));
        assert_eq!(inbox[0].source.captured_at, 200);
        assert_eq!(lib.new_clip_count().unwrap(), 2);

        // opening moves the clip to the top, as it changed last
        now.store(10_300, Ordering::SeqCst);
        let opened = lib.open_clip(&first).unwrap();
        assert_eq!(opened.state, InboxState::Opened);
        assert_eq!(lib.new_clip_count().unwrap(), 1);
        let inbox = lib.inbox().unwrap();
        assert_eq!(inbox[0].info.id, first);
        assert_eq!(inbox[0].state, InboxState::Opened);
    }

    #[test]
    fn opening_marks_a_clip_once_and_reading_marks_nothing() {
        let (mut lib, _) = library();
        let id = lib.create_clip(&link("Clip", "f", 1)).unwrap();
        assert_eq!(lib.clip(&id).unwrap().state, InboxState::New);
        assert_eq!(lib.versions(&id).unwrap().len(), 1);
        lib.open_clip(&id).unwrap();
        lib.open_clip(&id).unwrap();
        assert_eq!(lib.clip(&id).unwrap().state, InboxState::Opened);
        assert_eq!(
            lib.versions(&id).unwrap().len(),
            2,
            "a second opening saves nothing"
        );
    }

    #[test]
    fn the_duplicate_window_holds_up_to_ten_minutes_either_side() {
        let (mut lib, _) = library();
        let at = 50_000;
        let id = lib.create_clip(&link("Clip", "same", at)).unwrap();
        let w = DUPLICATE_WINDOW_SECS;
        assert_eq!(w, 600);
        for offset in [0, w, -w, w - 1, 1 - w] {
            assert_eq!(
                lib.find_duplicate_clip("same", at + offset, w).unwrap(),
                Some(id.clone()),
                "{offset}"
            );
        }
        for offset in [w + 1, -w - 1, 10 * w] {
            assert_eq!(
                lib.find_duplicate_clip("same", at + offset, w).unwrap(),
                None,
                "{offset}"
            );
        }
        assert_eq!(lib.find_duplicate_clip("other", at, w).unwrap(), None);
        // a negative window means the same span, never an empty one
        assert_eq!(
            lib.find_duplicate_clip("same", at + w, -w).unwrap(),
            Some(id.clone())
        );
    }

    #[test]
    fn times_at_the_ends_of_the_range_never_break_the_duplicate_check() {
        let (mut lib, _) = library();
        let low = lib.create_clip(&link("Low", "low", i64::MIN)).unwrap();
        let high = lib.create_clip(&link("High", "high", i64::MAX)).unwrap();
        assert_eq!(lib.find_duplicate_clip("low", 0, 600).unwrap(), None);
        assert_eq!(lib.find_duplicate_clip("high", 0, 600).unwrap(), None);
        assert_eq!(
            lib.find_duplicate_clip("low", i64::MIN + 600, 600).unwrap(),
            Some(low.clone())
        );
        assert_eq!(
            lib.find_duplicate_clip("high", i64::MAX - 600, 600)
                .unwrap(),
            Some(high.clone())
        );
        assert_eq!(
            lib.find_duplicate_clip("low", i64::MIN, i64::MIN).unwrap(),
            Some(low)
        );
        assert_eq!(
            lib.find_duplicate_clip("high", i64::MAX, i64::MAX).unwrap(),
            Some(high)
        );
    }

    #[test]
    fn hostile_titles_and_fingerprints_are_kept_as_text() {
        let (mut lib, _) = library();
        let title = "\u{202e}gpj.exe'; DROP TABLE items; -- <script>\"x\"</script>\0";
        let id = lib.create_clip(&link(title, "x' OR '1'='1", 1)).unwrap();
        assert_eq!(lib.clip(&id).unwrap().title, title);
        assert_eq!(lib.inbox().unwrap()[0].info.title, title);
        assert_eq!(lib.find_duplicate_clip("%", 1, 600).unwrap(), None);
        assert_eq!(lib.find_duplicate_clip("x", 1, 600).unwrap(), None);
        assert_eq!(
            lib.find_duplicate_clip("x' OR '1'='1", 1, 600).unwrap(),
            Some(id.clone())
        );
        // the same capture stored twice is two clips: refusing it is the capture's job
        let again = lib.create_clip(&link(title, "x' OR '1'='1", 1)).unwrap();
        assert_ne!(again, id);
        assert_eq!(lib.inbox().unwrap().len(), 2);
    }

    #[test]
    fn the_newest_of_two_duplicates_is_found_and_a_saved_change_counts() {
        let (mut lib, now) = library();
        let older = lib.create_clip(&link("Older", "same", 1_000)).unwrap();
        now.store(10_001, Ordering::SeqCst);
        let newer = lib.create_clip(&link("Newer", "same", 1_100)).unwrap();
        assert_eq!(
            lib.find_duplicate_clip("same", 1_050, 600).unwrap(),
            Some(newer.clone())
        );
        // only the current version of a clip is compared
        let mut moved = lib.clip(&newer).unwrap();
        moved.fingerprint = "changed".into();
        lib.save_clip(&newer, &moved).unwrap();
        assert_eq!(
            lib.find_duplicate_clip("same", 1_050, 600).unwrap(),
            Some(older)
        );
        assert_eq!(
            lib.find_duplicate_clip("changed", 1_050, 600).unwrap(),
            Some(newer)
        );
    }

    #[test]
    fn a_clip_in_the_bin_leaves_the_inbox_and_is_no_duplicate_until_restored() {
        let (mut lib, _) = library();
        let id = lib.create_clip(&link("Clip", "same", 500)).unwrap();
        lib.delete(&id).unwrap();
        assert!(lib.inbox().unwrap().is_empty());
        assert_eq!(lib.new_clip_count().unwrap(), 0);
        assert_eq!(lib.find_duplicate_clip("same", 500, 600).unwrap(), None);
        assert_eq!(lib.bin().unwrap()[0].0.id, id);
        // a clip in the bin can still be read and opened
        assert_eq!(lib.clip(&id).unwrap().title, "Clip");
        assert_eq!(lib.open_clip(&id).unwrap().state, InboxState::Opened);
        lib.restore(&id).unwrap();
        assert_eq!(lib.inbox().unwrap().len(), 1);
        assert_eq!(lib.new_clip_count().unwrap(), 0);
        assert_eq!(lib.find_duplicate_clip("same", 500, 600).unwrap(), Some(id));
    }

    #[test]
    fn a_clip_from_a_newer_build_or_of_another_kind_is_refused() {
        let (mut lib, now) = library();
        let document_clip = |version| {
            let mut doc = Document::new(
                "Doc",
                Source {
                    file_name: "x.html".into(),
                    format: SourceFormat::Html,
                },
            );
            doc.schema_version = version;
            let mut entry = link("Doc", "f", 1);
            entry.content = ClipContent::Document {
                document: Box::new(doc),
            };
            entry
        };
        let current = lib.create_clip(&document_clip(SCHEMA_VERSION)).unwrap();
        assert!(lib.clip(&current).is_ok());
        // the unreadable clips change later, so the inbox lists them before the readable one
        now.store(20_000, Ordering::SeqCst);
        let id = lib.create_clip(&document_clip(SCHEMA_VERSION + 1)).unwrap();
        assert!(matches!(
            lib.clip(&id),
            Err(LibraryError::Model(ModelError::UnsupportedVersion { .. }))
        ));
        assert!(lib.open_clip(&id).is_err());

        // a damaged row is unreadable too
        let damaged = lib.create_clip(&link("Damaged", "d", 2)).unwrap();
        lib.conn
            .execute(
                "UPDATE versions SET content = '{\"title\":\"Bad\"}' WHERE item_id = ?1",
                params![damaged.0],
            )
            .unwrap();
        assert!(matches!(lib.clip(&damaged), Err(LibraryError::Json(_))));
        // a row that is not JSON at all would make SQLite's json_extract fail the whole query
        let garbled = lib.create_clip(&link("Garbled", "d", 2)).unwrap();
        lib.conn
            .execute(
                "UPDATE versions SET content = 'not json' WHERE item_id = ?1",
                params![garbled.0],
            )
            .unwrap();
        assert!(matches!(lib.clip(&garbled), Err(LibraryError::Json(_))));
        assert_eq!(lib.find_duplicate_clip("d", 2, 600).unwrap(), None);

        // the inbox and its count leave unreadable clips out and keep the rest
        let ids: Vec<_> = lib
            .inbox()
            .unwrap()
            .into_iter()
            .map(|i| i.info.id)
            .collect();
        assert_eq!(ids, [current]);
        assert_eq!(lib.new_clip_count().unwrap(), 1);
        assert_eq!(lib.items(Some(ItemKind::Clip)).unwrap().len(), 4);

        let note = lib
            .create_note(&crate::library::Note {
                title: "Note".into(),
                text: String::new(),
                document: None,
                block: None,
            })
            .unwrap();
        assert!(matches!(
            lib.clip(&note),
            Err(LibraryError::WrongKind { .. })
        ));
        assert!(matches!(
            lib.open_clip(&ItemId("missing".into())),
            Err(LibraryError::NotFound(_))
        ));
    }

    #[test]
    fn a_clip_whose_current_version_is_missing_fails_the_inbox() {
        let (mut lib, _) = library();
        lib.create_clip(&link("Fine", "f1", 1)).unwrap();
        let broken = lib.create_clip(&link("Broken", "f2", 2)).unwrap();
        assert_eq!(lib.inbox().unwrap().len(), 2);
        // a missing version row is a fault in the library itself, not an unreadable clip, so it
        // is reported rather than hidden
        lib.conn
            .execute(
                "UPDATE items SET current_version = 99 WHERE id = ?1",
                params![broken.0],
            )
            .unwrap();
        assert!(matches!(
            lib.inbox(),
            Err(LibraryError::NoSuchVersion { number: 99, .. })
        ));
        assert!(lib.new_clip_count().is_err());
    }
}
