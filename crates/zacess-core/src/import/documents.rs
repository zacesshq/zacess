use super::{ImportError, Imported, Tools, add_codes};
use crate::clip::html::{ClipOptions, html_to_document};
use crate::model::{Document, Source, SourceFormat};
use std::path::Path;

pub(super) fn codes(bytes: &[u8]) -> Vec<String> {
    scan(bytes).values()
}

fn scan(bytes: &[u8]) -> zacess_readers::CodeScan {
    let Ok(reader) = ::image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()
    else {
        return Default::default();
    };
    let Ok((width, height)) = reader.into_dimensions() else {
        return Default::default();
    };
    if width.saturating_mul(height) > 12_000_000 {
        return Default::default();
    }
    let Ok(bitmap) = ::image::load_from_memory(bytes) else {
        return Default::default();
    };
    zacess_readers::scan_codes(bitmap.into_luma8().into_raw(), width, height)
}

fn imported(document: Document) -> Imported {
    Imported {
        document,
        pages_needing_ocr: vec![],
        pages_recognised: vec![],
    }
}

pub(super) fn picture(path: &Path, tools: &Tools<'_>) -> Result<Imported, ImportError> {
    let scan = scan(&std::fs::read(path)?);
    let regions = scan.regions();
    let values = scan.values();
    let mut result = match tools.ocr {
        Some(engine) => super::image::read_with_regions(path, engine, &regions)?,
        None if values.is_empty() => return Err(ImportError::NoOcrEngine),
        None => imported(Document::new(
            path.file_stem().unwrap_or_default().to_string_lossy(),
            Source {
                file_name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                format: SourceFormat::Image,
            },
        )),
    };
    add_codes(&mut result, 1, values);
    Ok(result)
}

pub(super) fn read(path: &Path, ext: &str) -> Result<Imported, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let mut values = Vec::new();
    let html = match ext {
        "rtf" => zacess_readers::read_rich(&bytes)?,
        "mbz" | "imscc" => zacess_readers::read_course(&bytes, ext)?,
        "docx" | "pptx" | "odt" | "odp" | "epub" => {
            let mut doc = zacess_readers::read_package(&bytes, ext)?;
            while let Some(image) = doc.image() {
                values.extend(codes(&image))
            }
            doc.html()
        }
        _ => zacess_readers::read_sheet(&bytes, ext, &name)?,
    };
    let mut document = html_to_document(
        &html,
        &ClipOptions {
            url: None,
            title: None,
            selection_only: true,
        },
    )
    .map_err(|e| e.to_string())?
    .or_else(|| {
        (!values.is_empty()).then(|| {
            Document::new(
                name.as_ref(),
                Source {
                    file_name: name.to_string(),
                    format: SourceFormat::Other,
                },
            )
        })
    })
    .ok_or("empty document")?;
    // navigation needs a title even when the file has no headings
    if document.title.trim().is_empty() {
        document.title = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
    }
    document.source = Source {
        file_name: name.into_owned(),
        format: if ext == "docx" {
            SourceFormat::Docx
        } else if ext == "pptx" {
            SourceFormat::Pptx
        } else {
            SourceFormat::Other
        },
    };
    let mut result = imported(document);
    add_codes(&mut result, 1, values);
    Ok(result)
}
