#[cfg(feature = "codes")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn decode(luma: Vec<u8>, width: u32, height: u32) -> Vec<String> {
    if width < 8
        || height < 8
        || width.checked_mul(height) != Some(luma.len() as u32)
        || luma.len() > 12_000_000
    {
        return Vec::new();
    }
    let mut codes = Vec::new();
    for result in rxing::helpers::detect_multiple_in_luma(luma, width, height).unwrap_or_default() {
        let payload = result.getText().trim();
        if !payload.is_empty() && !codes.iter().any(|s| s == payload) {
            codes.push(payload.to_owned());
        }
    }
    codes
}

#[cfg(any(feature = "package", feature = "sheet"))]
mod chart;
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
