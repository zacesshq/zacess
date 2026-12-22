//! Turning a document plus a reading profile into accessible output.

pub mod braille;
pub mod epub;
pub mod html;
pub mod mathml;
mod zip;

use crate::profile::ReadingProfile;
use std::path::Path;

pub use braille::{
    BrailleCode, BrailleOptions, BrailleTranslator, LibLouis, to_brf, to_unicode_braille, write_brf,
};
pub use epub::{to_epub, write_epub};
pub use html::{Outline, Rendered, to_html};

#[derive(Debug, thiserror::Error)]
pub enum ExportError {
    #[error("writing the export: {0}")]
    Io(#[from] std::io::Error),
    #[error("braille translation: {0}")]
    Braille(String),
    #[error("no braille translator is available on this device")]
    NoBrailleTranslator,
}

/// A translated edition and the interface language of its number warning.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Edition {
    pub to: String,
    pub beside: bool,
    pub warning: String,
    pub locale: String,
}

/// How a document is exported.
#[derive(Debug, Clone, Default)]
pub struct ExportOptions<'a> {
    /// The reading profile whose settings style the output. The standard profile when `None`.
    pub profile: Option<&'a ReadingProfile>,
    /// The BCP 47 language tag of the text. English when empty.
    pub language: String,
    /// A title to use instead of the document's own.
    pub title: Option<String>,
    /// Where image assets named by the document live, so an export can bundle or check them.
    pub asset_dir: Option<&'a Path>,
    /// When the export was made, in Unix seconds. The system clock when `None`. WebAssembly in a
    /// browser has no clock of its own, so the browser build passes the page's.
    pub modified: Option<u64>,
    pub edition: Option<Edition>,
    /// Whether the export stands alone: no image file is referred to and an HTML page carries
    /// [`CONTENT_POLICY`]. Set where no asset file travels with the export, as in the browser.
    pub self_contained: bool,
}

/// The policy a self-contained HTML page carries. The page needs nothing but its inline style
/// sheet, so the policy refuses every request for a resource, a base address and a form target.
///
/// No policy can stop navigation, such as a meta refresh or a followed link, so nothing in the
/// page asks for anything on load: text is always escaped, kept MathML may not carry `href`,
/// `src` or `altimg` and the font family keeps only the characters a name needs. An EPUB carries
/// no policy, since reading systems apply one in a book differently and could refuse the book's
/// own style sheet; it is built the same way and refers to no image outside the book.
pub const CONTENT_POLICY: &str =
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/// Whether an asset name stays inside the folder it is read from: a relative path with no scheme,
/// no `..` part and no root. A document from a backup or a shared file is untrusted, so a name
/// such as `https://host/x.png`, `//host/x.png`, `/etc/x` or `../x` is never written into an export.
pub fn is_local_asset(asset: &str) -> bool {
    // a browser strips surrounding spaces from a URL and reads `%2e%2e` as `..`, so neither is
    // accepted; a colon rules out every scheme as well as a Windows drive letter
    if asset.is_empty()
        || asset != asset.trim()
        || asset.contains([':', '\\', '%'])
        || asset.chars().any(char::is_control)
    {
        return false;
    }
    asset
        .split('/')
        .all(|part| !part.is_empty() && part != "." && part != "..")
}

impl ExportOptions<'_> {
    pub fn profile(&self) -> ReadingProfile {
        self.profile.cloned().unwrap_or_default()
    }

    pub fn language(&self) -> &str {
        if self.language.trim().is_empty() {
            "en"
        } else {
            self.language.trim()
        }
    }

    /// Whether an asset the document names can be found.
    pub fn asset_exists(&self, asset: &str) -> bool {
        if !is_local_asset(asset) {
            return false;
        }
        let Some(dir) = self.asset_dir else {
            return false;
        };
        let path = dir.join(asset);
        // a link inside the folder may still point out of it; an EPUB would carry that file
        match (path.canonicalize(), dir.canonicalize()) {
            (Ok(path), Ok(dir)) => path.starts_with(dir) && path.is_file(),
            _ => false,
        }
    }

    /// Whether an image's asset may be written into the export.
    pub fn may_refer_to(&self, asset: &str, xhtml: bool) -> bool {
        if self.self_contained || !is_local_asset(asset) {
            return false;
        }
        // an EPUB must carry the file, so it has to be found; a page can refer to a file beside it
        if xhtml {
            self.asset_exists(asset)
        } else {
            self.asset_dir.is_none() || self.asset_exists(asset)
        }
    }
}

/// Escapes text for XML and HTML content and attribute values.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BlockKind, Document, Origin, Rect, Source, SourceFormat};

    const HOSTILE: &[&str] = &[
        "https://tracker.example/pixel.png",
        "http://tracker.example/pixel.png",
        "HTTPS://tracker.example/pixel.png",
        "//tracker.example/pixel.png",
        "\\\\tracker.example\\pixel.png",
        " https://tracker.example/pixel.png",
        "data:image/png;base64,AAAA",
        "blob:https://tracker.example/1",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "/etc/passwd",
        "../outside.png",
        "images/../../outside.png",
        "%2e%2e/outside.png",
        "C:\\outside.png",
        "images\n/x.png",
        // a browser strips the spaces, which leaves `../outside.png` and a name it can find
        " ../outside.png",
        "images/x.png ",
    ];

    fn with_image(asset: &str) -> Document {
        let mut doc = Document::new(
            "Images",
            Source {
                file_name: "images.txt".into(),
                format: SourceFormat::Other,
            },
        );
        doc.push(
            BlockKind::Image {
                alt_text: Some("A diagram".into()),
                asset: Some(asset.into()),
            },
            Origin::new(1, Rect::default()),
        );
        doc
    }

    #[test]
    fn only_plain_relative_names_count_as_local_assets() {
        for name in ["images/p2-1.png", "p1.png", "a/b/c.jpeg", "with space.png"] {
            assert!(is_local_asset(name), "{name}");
        }
        for name in
            HOSTILE
                .iter()
                .copied()
                .chain(["", "images/", "./x.png", "a//b.png", "images/.."])
        {
            assert!(!is_local_asset(name), "{name:?}");
        }
    }

    #[test]
    fn no_export_refers_to_an_asset_outside_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let inner = dir.path().join("inner");
        std::fs::create_dir(&inner).unwrap();
        std::fs::write(dir.path().join("outside.png"), b"secret").unwrap();
        for asset in HOSTILE {
            let doc = with_image(asset);
            for asset_dir in [None, Some(inner.as_path())] {
                let options = ExportOptions {
                    asset_dir,
                    ..ExportOptions::default()
                };
                let html = to_html(&doc, &options);
                assert!(!html.contains("<img"), "{asset:?} in {html}");
                assert!(html.contains("<figcaption>A diagram</figcaption>"));
                let files = epub::epub_files(&doc, &options).unwrap();
                assert_eq!(files.len(), 6, "{asset:?} added a file");
                let everything: Vec<u8> = files.iter().flat_map(|(_, b)| b.clone()).collect();
                let text = String::from_utf8_lossy(&everything);
                assert!(!text.contains("tracker.example"), "{asset:?}");
                assert!(!text.contains("outside.png"), "{asset:?}");
                assert!(!text.contains("secret"), "{asset:?}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_the_folder_that_points_out_is_not_carried() {
        let dir = tempfile::tempdir().unwrap();
        let inner = dir.path().join("inner");
        std::fs::create_dir(&inner).unwrap();
        std::fs::write(dir.path().join("outside.png"), b"secret").unwrap();
        std::fs::write(inner.join("inside.png"), b"fine").unwrap();
        std::os::unix::fs::symlink(dir.path().join("outside.png"), inner.join("link.png")).unwrap();
        let options = ExportOptions {
            asset_dir: Some(&inner),
            ..ExportOptions::default()
        };
        assert!(options.asset_exists("inside.png"));
        assert!(!options.asset_exists("link.png"));
        let files = epub::epub_files(&with_image("link.png"), &options).unwrap();
        assert!(files.iter().all(|(_, bytes)| bytes != b"secret"));
        let files = epub::epub_files(&with_image("inside.png"), &options).unwrap();
        assert!(files.iter().any(|(name, _)| name == "EPUB/inside.png"));
    }

    #[test]
    fn a_self_contained_page_refers_to_no_file_and_refuses_every_resource() {
        let doc = with_image("images/p2-1.png");
        let open = to_html(&doc, &ExportOptions::default());
        assert!(open.contains("<img src=\"images/p2-1.png\""));
        assert!(!open.contains("Content-Security-Policy"));
        let options = ExportOptions {
            self_contained: true,
            ..ExportOptions::default()
        };
        let html = to_html(&doc, &options);
        assert!(!html.contains("<img"));
        // the policy follows the charset and comes before anything it governs
        assert!(html.contains(
            "<head>\n<meta charset=\"utf-8\"/>\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;\"/>\n"
        ), "{html}");
        assert!(html.find("Content-Security-Policy").unwrap() < html.find("<style>").unwrap());
        let files = epub::epub_files(&doc, &options).unwrap();
        assert!(files.iter().all(|(name, _)| !name.ends_with(".png")));
    }

    #[test]
    fn options_fall_back_to_english_and_the_standard_profile() {
        let options = ExportOptions {
            language: "  ".into(),
            ..ExportOptions::default()
        };
        assert_eq!(options.language(), "en");
        assert_eq!(options.profile(), ReadingProfile::default());
        let options = ExportOptions {
            language: " cy ".into(),
            ..ExportOptions::default()
        };
        assert_eq!(options.language(), "cy");
        assert!(!options.asset_exists("images/p2-1.png"));
    }

    #[test]
    fn escape_covers_the_five_xml_characters_and_nothing_else() {
        assert_eq!(
            escape("<a href=\"x\">Tom & Jerry's</a> é"),
            "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt; é"
        );
        assert_eq!(escape(""), "");
    }
}
