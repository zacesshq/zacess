use crate::{Result, text_error};
use zacess_core::maths::{Move, step};

/// One stop of a walk through an equation, from its source, the path kept from the last stop and the
/// move asked for, if any.
pub fn equation(source: &str, path: &str, to: &str) -> Result<String> {
    let path: Vec<usize> = serde_json::from_str(path).map_err(text_error)?;
    let to: Option<Move> = serde_json::from_str(to).map_err(text_error)?;
    serde_json::to_string(&step(source, &path, to)).map_err(text_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_equation_is_walked_from_its_source() {
        let first = equation("\\frac{a}{b}", "[]", "null").unwrap();
        assert!(first.contains("\"role\":\"fraction\""), "{first}");
        let inside = equation("\\frac{a}{b}", "[0]", "\"enter\"").unwrap();
        assert!(inside.contains("\"place\":\"numerator\""), "{inside}");
        assert!(equation("a", "[]", "\"sideways\"").is_err());
    }
}
