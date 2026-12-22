import { t } from "@/i18n";
import english from "@/i18n/en-GB.json";

const keys = [
  "readerChart",
  "readerCategory",
  "readerSeries",
  "readerPoint",
  "readerGeneral",
  "readerSection",
  "readerPdf",
  "readerDocument",
  "readerSlides",
  "readerSpreadsheet",
  "readerBook",
  "readerWeb",
  "readerText",
  "readerImage",
  "readerVideo",
  "readerAudio",
  "readerArchive",
  "readerFile",
  "readerLink",
] as const;

// readers use these only for labels they supply. A title from the file stays in its own language
export function readerWords(reader: { set_reader_words: (names: string[], words: string[]) => void }) {
  reader.set_reader_words(keys.map(key => english[key]), keys.map(key => t(key, {number:"{number}"})));
}
