//! The functions the page calls. Each one only converts errors, so the behaviour lives in
//! `lib.rs` where it is tested natively.

use wasm_bindgen::prelude::*;

fn js(result: crate::Result<String>) -> Result<String, JsError> {
    result.map_err(|e| JsError::new(&e))
}

#[wasm_bindgen(js_name = defaultProfile)]
pub fn default_profile() -> String {
    crate::default_profile()
}

#[wasm_bindgen]
pub fn presets() -> String {
    crate::presets()
}

#[wasm_bindgen(js_name = checkProfile)]
pub fn check_profile(json: &str) -> Result<String, JsError> {
    js(crate::check_profile(json))
}

#[wasm_bindgen(js_name = readingCss)]
pub fn reading_css(profile: &str, scope: &str) -> Result<String, JsError> {
    js(crate::reading_css(profile, scope))
}

#[wasm_bindgen(js_name = documentFromText)]
pub fn document_from_text(text: &str, file_name: &str) -> Result<String, JsError> {
    js(crate::document_from_text(text, file_name))
}

#[wasm_bindgen(js_name = documentFromHtml)]
pub fn document_from_html(
    html: &str,
    file_name: &str,
    format: &str,
    fragment: bool,
) -> Result<String, JsError> {
    js(crate::document_from_html(html, file_name, format, fragment))
}

#[wasm_bindgen(js_name = documentFromPages)]
pub fn document_from_pages(json: &str) -> Result<String, JsError> {
    js(crate::document_from_pages(json))
}

#[wasm_bindgen]
pub fn summary(document: &str) -> Result<String, JsError> {
    js(crate::summary(document))
}

#[wasm_bindgen(js_name = readingHtml)]
pub fn reading_html(document: &str, profile: &str) -> Result<String, JsError> {
    js(crate::reading_html(document, profile))
}

#[wasm_bindgen(js_name = exportHtml)]
pub fn export_html(document: &str, profile: &str, language: &str) -> Result<String, JsError> {
    js(crate::export_html(document, profile, language))
}

#[wasm_bindgen(js_name = exportEpub)]
pub fn export_epub(
    document: &str,
    profile: &str,
    language: &str,
    modified: f64,
) -> Result<Vec<u8>, JsError> {
    // a clock before 1970 or a value that is not a time becomes 0 rather than wrapping
    let seconds = if modified.is_finite() && modified > 0.0 {
        modified as u64
    } else {
        0
    };
    crate::export_epub(document, profile, language, seconds).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn capture(json: &str, page: &str, rtl: bool) -> Result<String, JsError> {
    js(crate::clip::capture(json, page, rtl))
}

#[wasm_bindgen(js_name = captureFragment)]
pub fn capture_fragment(html: &str, at: u32) -> Result<String, JsError> {
    js(crate::clip::fragment(html, at.into()))
}

#[wasm_bindgen]
pub fn study(document: &str, request: &str) -> Result<String, JsError> {
    js(crate::study::study(document, request))
}

#[wasm_bindgen]
pub fn bilingual(document: &str, to: &str, request: &str) -> Result<String, JsError> {
    js(crate::bilingual::bilingual(document, to, request))
}

#[wasm_bindgen]
pub fn equation(source: &str, path: &str, to: &str) -> Result<String, JsError> {
    js(crate::equation::equation(source, path, to))
}

#[wasm_bindgen(js_name = equationMessages)]
pub fn equation_messages(json: &str) -> Result<(), JsError> {
    let messages = serde_json::from_str(json).map_err(|err| JsError::new(&err.to_string()))?;
    zacess_core::maths::speech::set_messages(messages);
    Ok(())
}

#[wasm_bindgen(js_name=translatedDownload)]
pub fn translated_download(
    document: &str,
    profile: &str,
    edition: &str,
    modified: Option<f64>,
) -> Result<Vec<u8>, JsError> {
    crate::translated_download(document, profile, edition, modified.map(|n| n as u64))
        .map_err(|e| JsError::new(&e))
}

/// Slides found from lecture camera frames. Not to be confused with `capture`, which clips a web
/// page.
#[wasm_bindgen(js_name = LectureSlides)]
pub struct LectureSlides(crate::lecture::LectureSlides);

#[wasm_bindgen(js_class = LectureSlides)]
impl LectureSlides {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str) -> Result<LectureSlides, JsError> {
        crate::lecture::LectureSlides::new(config)
            .map(LectureSlides)
            .map_err(|e| JsError::new(&e))
    }

    pub fn restore(config: &str, saved: &str) -> Result<LectureSlides, JsError> {
        crate::lecture::LectureSlides::restore(config, saved)
            .map(LectureSlides)
            .map_err(|e| JsError::new(&e))
    }

    pub fn save(&self) -> Result<String, JsError> {
        js(self.0.save())
    }

    pub fn look(&self, step: u32) -> Vec<u8> {
        self.0.look(step)
    }

    #[wasm_bindgen(js_name = giveLook)]
    pub fn give_look(&mut self, step: u32, look: &[u8]) -> bool {
        self.0.give_look(step, look)
    }

    #[wasm_bindgen(js_name = pushFrame)]
    pub fn push_frame(
        &mut self,
        name: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
        taken_at: f64,
    ) -> Result<String, JsError> {
        js(self.0.push_frame(name, width, height, rgba, taken_at))
    }

    pub fn photo(
        &mut self,
        name: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
        taken_at: f64,
    ) -> Result<String, JsError> {
        js(self.0.photo(name, width, height, rgba, taken_at))
    }

    pub fn finish(&mut self) -> Result<String, JsError> {
        js(self.0.finish())
    }

    pub fn state(&self) -> Result<String, JsError> {
        js(self.0.state())
    }

    pub fn events(&self) -> Result<String, JsError> {
        js(self.0.events())
    }
}
