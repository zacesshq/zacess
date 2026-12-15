use serde::{Deserialize, Serialize};

pub const PROSE: f32 = 0.80;
pub const NUMERIC: f32 = 0.95;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Word {
    pub text: String,
    pub confidence: f32,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
}

type Result<T> = std::result::Result<T, &'static str>;

impl Word {
    // native and browser engines both give percentages, including negative sentinels
    pub fn tesseract(text: String, percent: f32, bounds: [f32; 4]) -> Self {
        let [left, top, width, height] = bounds;
        Self {
            text,
            confidence: if percent.is_nan() {
                0.
            } else {
                (percent / 100.).clamp(0., 1.)
            },
            left,
            top,
            width,
            height,
        }
    }

    fn validate(self) -> Result<Self> {
        if self.text.trim().is_empty()
            || !(0.0..=1.0).contains(&self.confidence)
            || [self.left, self.top, self.width, self.height]
                .iter()
                .any(|v| !v.is_finite() || *v < 0.)
        {
            return Err("invalid text, confidence or bounds");
        }
        Ok(self)
    }
}

fn num(value: Option<&str>) -> Result<f32> {
    value
        .and_then(|v| v.parse::<f32>().ok())
        .filter(|n| n.is_finite())
        .ok_or("missing or invalid number")
}

pub fn from_json(input: &str) -> Result<Vec<Word>> {
    serde_json::from_str::<Vec<Word>>(input)
        .map_err(|_| "invalid word list")?
        .into_iter()
        .map(Word::validate)
        .collect()
}

pub fn from_tsv(input: &str) -> Result<Vec<Word>> {
    let mut result = Vec::new();
    for (i, line) in input.lines().enumerate() {
        if (i == 0 && line.starts_with("level\t")) || line.is_empty() {
            continue;
        }
        let cols: Vec<_> = line.splitn(12, '\t').collect();
        if cols.len() < 11 {
            return Err("incomplete TSV row");
        }
        if cols[0] != "5" {
            continue;
        }
        let text = cols.get(11).ok_or("missing TSV word")?.trim();
        if text.is_empty() {
            continue;
        }
        let field = |i: usize| num(Some(cols[i]));
        result.push(
            Word::tesseract(
                text.into(),
                field(10)?,
                [field(6)?, field(7)?, field(8)?, field(9)?],
            )
            .validate()?,
        );
    }
    Ok(result)
}

pub fn from_alto(input: &str) -> Result<Vec<Word>> {
    let doc = roxmltree::Document::parse(input).map_err(|_| "invalid ALTO XML")?;
    doc.descendants()
        .filter(|n| n.tag_name().name() == "String")
        .map(|n| {
            let value = |key: &str| num(n.attribute(key));
            Word {
                text: n.attribute("CONTENT").ok_or("missing ALTO word")?.into(),
                confidence: value("WC")?,
                left: value("HPOS")?,
                top: value("VPOS")?,
                width: value("WIDTH")?,
                height: value("HEIGHT")?,
            }
            .validate()
        })
        .collect()
}

pub fn from_hocr(input: &str) -> Result<Vec<Word>> {
    let doc = roxmltree::Document::parse(input).map_err(|_| "expected hOCR XHTML")?;
    doc.descendants()
        .filter(|n| {
            n.attribute("class").is_some_and(|c| {
                c.split_whitespace()
                    .any(|name| matches!(name, "ocrx_word" | "ocr_word"))
            })
        })
        .map(|n| {
            let title = n.attribute("title").ok_or("missing hOCR title")?;
            let mut bounds = None;
            let mut score = None;
            for entry in title.split(';') {
                let mut values = entry.split_whitespace();
                match values.next() {
                    Some("bbox") => {
                        let x = num(values.next())?;
                        let y = num(values.next())?;
                        bounds = Some([x, y, num(values.next())? - x, num(values.next())? - y]);
                    }
                    Some("x_wconf") => score = Some(num(values.next())?),
                    _ => {}
                }
            }
            let text = n
                .descendants()
                .filter(|c| c.is_text())
                .filter_map(|c| c.text())
                .collect::<String>();
            Word::tesseract(
                text.trim().into(),
                score.ok_or("missing hOCR confidence")?,
                bounds.ok_or("missing hOCR bounds")?,
            )
            .validate()
        })
        .collect()
}
