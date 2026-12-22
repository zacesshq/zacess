use crate::{Result, inside_the_app, read_document, read_profile, text_error};
use serde::Deserialize;
use serde_json::{Value, json};
use zacess_core::bilingual;
use zacess_core::export::ExportOptions;
use zacess_core::export::html::render_translation;
use zacess_core::model::BlockId;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Action {
    /// The passages of the document and of the translated file, for laying one beside the other.
    ///
    /// The other document is read by itself, since a tagged value loses the number keys of a
    /// translation it already carries.
    Passages {
        other: Value,
    },
    /// Keeps the pairs the person settled on.
    Add {
        from: String,
        pairs: Vec<(BlockId, String)>,
        now: i64,
    },
    Remove,
    /// Every pair with its warnings.
    Pairs,
    /// The markup of the reading view.
    Html {
        profile: Value,
        beside: bool,
    },
}

/// The bilingual view of a document. `to` is the language of the translation, as a BCP 47 tag.
pub fn bilingual(document: &str, to: &str, action: &str) -> Result<String> {
    let mut document = read_document(document)?;
    let action: Action = serde_json::from_str(action).map_err(text_error)?;
    let out = match action {
        Action::Passages { other } => {
            let other = read_document(&other.to_string())?;
            let original: Vec<Value> = bilingual::translatable_blocks(&document)
                .map(|(id, text)| json!({"block": id, "text": text}))
                .collect();
            // keep a translated file's equation source across the plain pairing editor
            let mut other = other;
            for block in &mut other.blocks {
                let mut next = None;
                for run in block.runs_mut().into_iter().rev() {
                    if let Some(latex) = &run.latex {
                        run.text = zacess_core::clip::markdown::written(latex, next);
                    }
                    next = run.text.chars().next();
                }
            }
            let supplied: Vec<String> = bilingual::translatable_blocks(&other)
                .map(|(_, text)| text)
                .collect();
            json!({"original": original, "supplied": supplied})
        }
        Action::Add { from, pairs, now } => {
            // the reader keeps one translation at a time, so an earlier one is replaced
            document.translations.clear();
            bilingual::import_pairs(&mut document, &from, to, pairs, "the reader", now);
            json!(document)
        }
        Action::Remove => {
            document.translations.retain(|t| t.to != to);
            json!(document)
        }
        Action::Pairs => json!(bilingual::pairs(&document, to).map_err(text_error)?),
        Action::Html { profile, beside } => {
            let profile = read_profile(&profile.to_string())?;
            let options = ExportOptions {
                profile: Some(&profile),
                self_contained: true,
                ..ExportOptions::default()
            };
            let body = render_translation(&document, to, beside, &options).map_err(text_error)?;
            json!(inside_the_app(&body))
        }
    };
    serde_json::to_string(&out).map_err(text_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(document: &str, action: Value) -> Value {
        serde_json::from_str(&bilingual(document, "ar", &action.to_string()).unwrap()).unwrap()
    }

    #[test]
    fn an_arabic_translation_is_added_shown_and_removed() {
        let doc = crate::document_from_text("# Circuits\n\nOne volt. Two amps.\n\nLast.", "a.txt")
            .unwrap();
        let other: Value = serde_json::from_str(
            &crate::document_from_text("# الدوائر\n\nفولت واحد. أمبيران.", "b.txt").unwrap(),
        )
        .unwrap();
        let found = call(&doc, json!({"kind": "passages", "other": other}));
        assert_eq!(found["original"].as_array().unwrap().len(), 3);
        assert_eq!(found["supplied"].as_array().unwrap().len(), 2);

        let pairs = json!([[1, found["supplied"][0]], [2, found["supplied"][1]]]);
        let added = call(
            &doc,
            json!({"kind": "add", "from": "en-GB", "pairs": pairs, "now": 5}),
        )
        .to_string();
        let profile: Value = serde_json::from_str(&crate::default_profile()).unwrap();
        let html = |beside: bool| {
            call(
                &added,
                json!({"kind": "html", "profile": profile, "beside": beside}),
            )
            .as_str()
            .unwrap()
            .to_string()
        };
        let one = html(false);
        assert!(one.contains("<div lang=\"ar\" dir=\"rtl\"><h2 id=\"b1\">الدوائر</h2>"));
        // the passage without a translation keeps its own words and says which language they are in
        assert!(one.contains("<div lang=\"en-GB\" dir=\"ltr\"><p id=\"b3\">Last.</p>"));
        let both = html(true);
        assert!(both.contains("<article class=\"zc-doc zc-sides\">"));
        assert!(both.contains("id=\"b2\"") && both.contains("id=\"t-b2\""));

        let pairs = call(&added, json!({"kind": "pairs"}));
        assert_eq!(pairs[1]["translation"], "فولت واحد. أمبيران.");
        assert_eq!(pairs[2]["translation"], Value::Null);
        let whole: Value = serde_json::from_str(&added).unwrap();
        let again = call(&added, json!({"kind": "passages", "other": whole}));
        assert_eq!(again["supplied"].as_array().unwrap().len(), 3);
        let removed = call(&added, json!({"kind": "remove"}));
        assert!(removed.get("translations").is_none());
    }

    /// A translated document as a restored backup could carry it: one image names a remote host
    /// and one names a file the browser does not have.
    fn translated_with_images() -> String {
        use zacess_core::model::{BlockKind, Document, Origin, Rect};
        let text = crate::document_from_text("# Circuits\n\nOne volt.", "a.txt").unwrap();
        let mut doc = Document::from_json(&text).unwrap();
        for asset in ["https://tracker.example/pixel.png", "images/p1-1.png"] {
            doc.push(
                BlockKind::Image {
                    alt_text: Some("A chart".into()),
                    asset: Some(asset.into()),
                },
                Origin::new(1, Rect::default()),
            );
        }
        let pairs = json!([[1, "الدوائر"], [2, "فولت واحد."]]);
        let action = json!({"kind": "add", "from": "en-GB", "pairs": pairs, "now": 5});
        call(&doc.to_json().unwrap(), action).to_string()
    }

    #[test]
    fn translated_downloads_and_the_view_refer_to_no_image_file() {
        let doc = translated_with_images();
        let standard = crate::default_profile();
        let profile: Value = serde_json::from_str(&standard).unwrap();
        // the core's own policy, straight after the charset
        let policy = format!(
            "<meta charset=\"utf-8\"/>\n<meta http-equiv=\"Content-Security-Policy\" content=\"{}\"/>\n",
            zacess_core::export::escape(zacess_core::export::CONTENT_POLICY)
        );
        let holds = |out: &[u8], text: &str| out.windows(text.len()).any(|w| w == text.as_bytes());
        for beside in [false, true] {
            let edition =
                json!({"to": "ar", "beside": beside, "warning": "Check", "locale": "en-GB"});
            let edition = edition.to_string();
            let html = crate::translated_download(&doc, &standard, &edition, None).unwrap();
            assert!(holds(&html, &policy), "{}", String::from_utf8_lossy(&html));
            let epub = crate::translated_download(&doc, &standard, &edition, Some(1)).unwrap();
            let view = call(
                &doc,
                json!({"kind": "html", "profile": profile, "beside": beside}),
            );
            let view = view.as_str().unwrap().as_bytes();
            for out in [&html[..], &epub[..], view] {
                for refers in ["<img", "tracker.example", "p1-1.png"] {
                    assert!(!holds(out, refers), "{refers} with beside {beside}");
                }
                assert!(holds(out, "<figcaption>A chart</figcaption>"));
            }
        }
    }
}
