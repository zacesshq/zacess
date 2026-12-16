use super::*;
use zacess_core::clip::{
    self, CaptureContent, CaptureRequest, CaptureVia, ClipContent, ClipSource,
};
use zacess_core::import::Tools;

// browser OCR supplies the page because a WebAssembly module cannot open a temporary file
pub fn capture(json: &str, recognised: &str, rtl: bool) -> Result<String> {
    let request = CaptureRequest::from_json(json).map_err(text_error)?;
    match (&request.via, &request.content) {
        (
            CaptureVia::Clipboard,
            CaptureContent::Image {
                path: None,
                data_base64: Some(data),
                name,
            },
        ) => {
            clip::image_data(data).map_err(text_error)?;
            let name = name
                .as_deref()
                .filter(|s| !s.is_empty() && s.len() <= clip::MAX_TITLE_BYTES)
                .ok_or("name")?;
            let page: PageInput = serde_json::from_str(recognised).map_err(text_error)?;
            let mut document = build_pages(PagesInput {
                format: "image".into(),
                file_name: name.into(),
                title: stem(name).into(),
                pages: vec![page],
                rtl,
            })?
            .document;
            document.clip = Some(ClipSource {
                via: request.via,
                captured_at: request.captured_at,
                url: None,
                page_title: None,
                file_name: Some(name.into()),
                selection_only: false,
            });
            write_document(&document)
        }
        (CaptureVia::Clipboard, CaptureContent::Text { .. })
        | (CaptureVia::Extension, CaptureContent::WebClip { .. }) => {
            let entry = clip::convert(&request, &Tools::default()).map_err(text_error)?;
            let mut document = match entry.content {
                ClipContent::Document { document } => *document,
                ClipContent::Link { url } => {
                    let mut document =
                        zacess_core::clip::text::text_to_document(&url).ok_or("empty")?;
                    document.clip = Some(entry.source);
                    document
                }
            };
            links::link_bare_addresses(&mut document);
            write_document(&document)
        }
        _ => Err("unsupported".into()),
    }
}

// the clipboard has no reliable page address so a pasted fragment must not invent one
pub fn fragment(html: &str, at: i64) -> Result<String> {
    if html.len() > clip::MAX_HTML_BYTES {
        return Err("size".into());
    }
    let mut document = html_to_document(
        html,
        &ClipOptions {
            selection_only: true,
            title: None,
            url: None,
        },
    )
    .map_err(text_error)?
    .ok_or("empty")?;
    document.clip = Some(ClipSource {
        via: CaptureVia::Clipboard,
        captured_at: at,
        url: None,
        page_title: None,
        file_name: None,
        selection_only: true,
    });
    write_document(&document)
}
