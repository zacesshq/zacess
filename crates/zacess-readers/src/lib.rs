#[cfg(feature = "codes")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
#[derive(Default)]
pub struct CodeScan {
    values: Vec<String>,
    regions: Vec<f32>,
}

#[cfg(feature = "codes")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
impl CodeScan {
    pub fn values(self) -> Vec<String> {
        self.values
    }

    // coordinates are fractions of the picture so OCR can run at a different scale
    pub fn regions(&self) -> Vec<f32> {
        self.regions.clone()
    }
}

#[cfg(feature = "codes")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn decode(luma: Vec<u8>, width: u32, height: u32) -> Vec<String> {
    scan_codes(luma, width, height).values()
}

#[cfg(feature = "codes")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn scan_codes(luma: Vec<u8>, width: u32, height: u32) -> CodeScan {
    let mut scan = CodeScan::default();
    if width < 8
        || height < 8
        || width.checked_mul(height) != Some(luma.len() as u32)
        || luma.len() > 12_000_000
    {
        return scan;
    }
    for result in rxing::helpers::detect_multiple_in_luma(luma, width, height).unwrap_or_default() {
        let payload = result.getText().trim();
        if payload.is_empty() {
            continue;
        }
        if !scan.values.iter().any(|s| s == payload) {
            scan.values.push(payload.to_owned());
        }
        // the QR detector gives all four corners, while a barcode can give just two points on a line
        let points = result.getPoints();
        if *result.getBarcodeFormat() == rxing::BarcodeFormat::QR_CODE && points.len() == 4 {
            let mut bounds = [1.0_f32, 1.0, 0.0, 0.0];
            for point in points {
                let x = point.x / width as f32;
                let y = point.y / height as f32;
                bounds[0] = bounds[0].min(x);
                bounds[1] = bounds[1].min(y);
                bounds[2] = bounds[2].max(x);
                bounds[3] = bounds[3].max(y);
            }
            scan.regions.extend(bounds);
        }
    }
    scan
}

#[cfg(any(feature = "package", feature = "sheet"))]
mod chart;

#[cfg(all(
    target_arch = "wasm32",
    any(feature = "package", feature = "sheet", feature = "course")
))]
thread_local! {
    static WORDS: std::cell::RefCell<std::collections::HashMap<String,String>> = std::cell::RefCell::default();
}

#[cfg(all(
    target_arch = "wasm32",
    any(feature = "package", feature = "sheet", feature = "course")
))]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn set_reader_words(names: Vec<String>, values: Vec<String>) {
    WORDS.with(|words| *words.borrow_mut() = names.into_iter().zip(values).collect());
}

#[cfg(any(feature = "package", feature = "sheet", feature = "course"))]
fn word(english: &str) -> String {
    #[cfg(target_arch = "wasm32")]
    if let Some(value) = WORDS.with(|words| words.borrow().get(english).cloned()) {
        return value;
    }
    english.into()
}

#[cfg(feature = "course")]
mod course;
#[cfg(feature = "package")]
mod diagram;
#[cfg(feature = "package")]
mod math;
#[cfg(feature = "package")]
mod package;
#[cfg(any(feature = "package", feature = "sheet", feature = "course"))]
mod xml;
#[cfg(feature = "course")]
pub use course::read_course;
#[cfg(feature = "package")]
pub use package::{Package, WordMaths, read_package, word_charts, word_diagrams, word_maths};
#[cfg(feature = "rich")]
mod rich;
#[cfg(feature = "sheet")]
mod sheet;
#[cfg(feature = "sheet")]
pub use sheet::read_sheet;

#[cfg(any(
    feature = "package",
    feature = "rich",
    feature = "sheet",
    feature = "course"
))]
fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(feature = "rich")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn read_rich(bytes: &[u8]) -> Result<String, String> {
    if !bytes.starts_with(br"{\rtf") || bytes.len() > 16 * 1024 * 1024 {
        return Err("invalid RTF".into());
    }
    rich::read(bytes)
}

#[cfg(any(feature = "package", feature = "sheet"))]
fn archive(bytes: &[u8]) -> Result<zip::ZipArchive<std::io::Cursor<&[u8]>>, String> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let mut left = 128 * 1024 * 1024_u64;
    if zip.len() > 10_000 {
        return Err("too many parts".into());
    }
    for i in 0..zip.len() {
        left = left
            .checked_sub(zip.by_index_raw(i).map_err(|e| e.to_string())?.size())
            .ok_or("archive too large")?;
    }
    Ok(zip)
}

#[cfg(all(test, feature = "package", feature = "sheet"))]
mod limits;

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(feature = "rich")]
    fn rich_text_cannot_insert_markup() {
        assert_eq!(
            super::read_rich(br"{\rtf1\ansi <b>\u945?}").unwrap(),
            "<p>&lt;b&gt;α</p>"
        );
    }
    #[test]
    #[cfg(feature = "codes")]
    fn invalid_dimensions_are_ignored() {
        assert!(super::decode(vec![0; 10], u32::MAX, 20).is_empty());
    }
}
