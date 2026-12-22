//! A small ZIP writer for EPUB containers.
//!
//! Entries are stored rather than compressed: an EPUB's `mimetype` entry must be stored anyway,
//! the text inside an EPUB is small and a stored archive needs no compression dependency. The
//! output is deterministic, with a fixed timestamp, so the same document always gives the same
//! bytes.

/// A fixed DOS date, 1 January 2026, so archives do not change with the clock.
const DOS_DATE: u16 = ((2026 - 1980) << 9) | (1 << 5) | 1;
const DOS_TIME: u16 = 0;
/// General purpose flag bit 11: file names are UTF-8.
const UTF8_NAMES: u16 = 0x0800;

struct Entry {
    name: Vec<u8>,
    crc: u32,
    size: u32,
    offset: u32,
}

#[derive(Default)]
pub struct ZipWriter {
    data: Vec<u8>,
    entries: Vec<Entry>,
}

impl ZipWriter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a stored entry. Names use forward slashes and no leading slash.
    pub fn add(&mut self, name: &str, bytes: &[u8]) {
        let name = name.as_bytes().to_vec();
        let crc = crc32(bytes);
        let size = bytes.len() as u32;
        let offset = self.data.len() as u32;
        self.data.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        self.data.extend_from_slice(&20u16.to_le_bytes());
        self.data.extend_from_slice(&UTF8_NAMES.to_le_bytes());
        self.data.extend_from_slice(&0u16.to_le_bytes());
        self.data.extend_from_slice(&DOS_TIME.to_le_bytes());
        self.data.extend_from_slice(&DOS_DATE.to_le_bytes());
        self.data.extend_from_slice(&crc.to_le_bytes());
        self.data.extend_from_slice(&size.to_le_bytes());
        self.data.extend_from_slice(&size.to_le_bytes());
        self.data
            .extend_from_slice(&(name.len() as u16).to_le_bytes());
        self.data.extend_from_slice(&0u16.to_le_bytes());
        self.data.extend_from_slice(&name);
        self.data.extend_from_slice(bytes);
        self.entries.push(Entry {
            name,
            crc,
            size,
            offset,
        });
    }

    pub fn finish(mut self) -> Vec<u8> {
        let central_start = self.data.len() as u32;
        for e in &self.entries {
            self.data.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            self.data.extend_from_slice(&20u16.to_le_bytes());
            self.data.extend_from_slice(&20u16.to_le_bytes());
            self.data.extend_from_slice(&UTF8_NAMES.to_le_bytes());
            self.data.extend_from_slice(&0u16.to_le_bytes());
            self.data.extend_from_slice(&DOS_TIME.to_le_bytes());
            self.data.extend_from_slice(&DOS_DATE.to_le_bytes());
            self.data.extend_from_slice(&e.crc.to_le_bytes());
            self.data.extend_from_slice(&e.size.to_le_bytes());
            self.data.extend_from_slice(&e.size.to_le_bytes());
            self.data
                .extend_from_slice(&(e.name.len() as u16).to_le_bytes());
            self.data.extend_from_slice(&0u16.to_le_bytes());
            self.data.extend_from_slice(&0u16.to_le_bytes());
            self.data.extend_from_slice(&0u16.to_le_bytes());
            self.data.extend_from_slice(&0u16.to_le_bytes());
            self.data.extend_from_slice(&0u32.to_le_bytes());
            self.data.extend_from_slice(&e.offset.to_le_bytes());
            self.data.extend_from_slice(&e.name);
        }
        let central_size = self.data.len() as u32 - central_start;
        let count = self.entries.len() as u16;
        self.data.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        self.data.extend_from_slice(&0u16.to_le_bytes());
        self.data.extend_from_slice(&0u16.to_le_bytes());
        self.data.extend_from_slice(&count.to_le_bytes());
        self.data.extend_from_slice(&count.to_le_bytes());
        self.data.extend_from_slice(&central_size.to_le_bytes());
        self.data.extend_from_slice(&central_start.to_le_bytes());
        self.data.extend_from_slice(&0u16.to_le_bytes());
        self.data
    }
}

/// CRC-32 as ZIP uses it, polynomial 0xEDB88320.
pub fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_matches_the_reference_value() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"application/epub+zip"), 0x2cab_616f);
    }

    #[test]
    fn the_first_entry_starts_at_byte_zero_and_is_stored() {
        let mut zip = ZipWriter::new();
        zip.add("mimetype", b"application/epub+zip");
        zip.add("META-INF/container.xml", b"<container/>");
        let bytes = zip.finish();
        assert_eq!(&bytes[0..4], &[0x50, 0x4b, 0x03, 0x04]);
        // method is stored and the name follows the 30-byte header, as EPUB requires
        assert_eq!(&bytes[8..10], &[0, 0]);
        assert_eq!(&bytes[30..38], b"mimetype");
        assert_eq!(&bytes[38..58], b"application/epub+zip");
        // the archive ends with an end-of-central-directory record naming two entries
        let eocd = bytes.len() - 22;
        assert_eq!(&bytes[eocd..eocd + 4], &[0x50, 0x4b, 0x05, 0x06]);
        assert_eq!(u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]), 2);
    }

    fn u16_at(b: &[u8], at: usize) -> usize {
        u16::from_le_bytes([b[at], b[at + 1]]) as usize
    }

    fn u32_at(b: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
    }

    /// Reads the archive back through its central directory, as an unzip tool does: every name
    /// with its contents, checked against the stored CRC and size.
    fn read_back(b: &[u8]) -> Vec<(String, Vec<u8>)> {
        let eocd = b.len() - 22;
        assert_eq!(u32_at(b, eocd), 0x0605_4b50);
        let count = u16_at(b, eocd + 10);
        assert_eq!(count, u16_at(b, eocd + 8));
        // one disk only and no archive comment, since the record must sit in the last 22 bytes
        assert_eq!((u16_at(b, eocd + 4), u16_at(b, eocd + 6)), (0, 0));
        assert_eq!(u16_at(b, eocd + 20), 0);
        let mut at = u32_at(b, eocd + 16) as usize;
        assert_eq!(u32_at(b, eocd + 12) as usize, eocd - at);
        let mut out = Vec::new();
        for _ in 0..count {
            assert_eq!(u32_at(b, at), 0x0201_4b50);
            // made by and needed: 2.0, the lowest version that knows stored entries and
            // folders, since a higher "needed" makes older unzip tools skip every entry
            assert_eq!((u16_at(b, at + 4), u16_at(b, at + 6)), (20, 20));
            assert_eq!(u16_at(b, at + 8), UTF8_NAMES as usize);
            // stored, never deflated: an EPUB's mimetype entry must be stored
            assert_eq!(u16_at(b, at + 10), 0);
            assert_eq!(
                (u16_at(b, at + 12), u16_at(b, at + 14)),
                (0, DOS_DATE as usize)
            );
            let (crc, size) = (u32_at(b, at + 16), u32_at(b, at + 20) as usize);
            // a stored entry's uncompressed size is its compressed size
            assert_eq!(u32_at(b, at + 24) as usize, size);
            let name_len = u16_at(b, at + 28);
            // the writer adds no extra field or comment, so a length here would point past
            // bytes that were never written and real unzip tools would lose their place
            let (extra_len, comment_len) = (u16_at(b, at + 30), u16_at(b, at + 32));
            assert_eq!((extra_len, comment_len), (0, 0));
            assert_eq!((u16_at(b, at + 34), u16_at(b, at + 36)), (0, 0));
            assert_eq!(u32_at(b, at + 38), 0);
            let local = u32_at(b, at + 42) as usize;
            let name = b[at + 46..at + 46 + name_len].to_vec();
            assert_eq!(u32_at(b, local), 0x0403_4b50);
            assert_eq!(u16_at(b, local + 4), 20);
            // without the UTF-8 flag here a reader decodes the local name as code page 437 and
            // finds that it no longer matches the directory's name
            assert_eq!(u16_at(b, local + 6), UTF8_NAMES as usize);
            assert_eq!(u16_at(b, local + 8), 0);
            assert_eq!(
                (u16_at(b, local + 10), u16_at(b, local + 12)),
                (0, DOS_DATE as usize)
            );
            // streaming readers trust the local header alone, so it must agree with the directory
            assert_eq!(u32_at(b, local + 14), crc);
            assert_eq!(u32_at(b, local + 18) as usize, size);
            assert_eq!(u32_at(b, local + 22) as usize, size);
            assert_eq!(u16_at(b, local + 26), name_len);
            let local_extra = u16_at(b, local + 28);
            assert_eq!(local_extra, 0);
            assert_eq!(&b[local + 30..local + 30 + name_len], &name[..]);
            let start = local + 30 + name_len + local_extra;
            let data = b[start..start + size].to_vec();
            assert_eq!(crc32(&data), crc);
            out.push((String::from_utf8(name).unwrap(), data));
            at += 46 + name_len + extra_len + comment_len;
        }
        assert_eq!(at, eocd);
        out
    }

    #[test]
    fn many_entries_read_back_whole_and_in_order() {
        let mut zip = ZipWriter::new();
        let entries: Vec<(String, Vec<u8>)> = (0..300)
            .map(|i| (format!("EPUB/images/p{i}.png"), vec![i as u8; i % 7 * 100]))
            .collect();
        for (name, bytes) in &entries {
            zip.add(name, bytes);
        }
        assert_eq!(read_back(&zip.finish()), entries);
    }

    #[test]
    fn an_empty_entry_and_a_non_ascii_name_are_kept() {
        let mut zip = ZipWriter::new();
        zip.add("empty.txt", b"");
        zip.add(
            "EPUB/\u{9ad8}\u{9891}-\u{00e9}t\u{00e9}.xhtml",
            "\u{03a9}".as_bytes(),
        );
        let bytes = zip.finish();
        let back = read_back(&bytes);
        assert_eq!(back[0], ("empty.txt".to_string(), Vec::new()));
        assert_eq!(back[1].0, "EPUB/\u{9ad8}\u{9891}-\u{00e9}t\u{00e9}.xhtml");
        assert_eq!(back[1].1, "\u{03a9}".as_bytes());
        // the name length is counted in bytes, not characters
        assert_eq!(u16_at(&bytes, 26 + 30 + 9), back[1].0.len());
    }

    #[test]
    fn the_same_entries_always_give_the_same_bytes() {
        let build = || {
            let mut zip = ZipWriter::new();
            zip.add("a", b"one");
            zip.add("b", b"two");
            zip.finish()
        };
        assert_eq!(build(), build());
        assert_eq!(ZipWriter::new().finish().len(), 22);
    }
}
