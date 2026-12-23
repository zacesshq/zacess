# Maths and engineering mode

How equations, subscripts, superscripts, circuit symbols and technical tables survive import and
reach the reader as structure, speech and keyboard navigation. The code is in
`crates/zacess-core/src/maths` and the import rules in [import.md](import.md#layout-analysis).

## What is preserved

| Material | Import | In the document model | Export |
| --- | --- | --- | --- |
| Subscripts and superscripts | Smaller text shifted off the baseline | `script` on the run | `<sub>` and `<sup>` in text and MathML scripts inside an equation |
| Equations in a PDF or a scan | A short block with a relation such as `=` and mostly symbols | An `equation` block with its source rebuilt as LaTeX, for example `V_{out} = V_{in} × R_{2} / (R_{1} + R_{2})` | Presentation MathML with the source in an annotation and the natural reading in `alttext` |
| Equations in Word, PowerPoint, OpenDocument, EPUB and web pages | The structure the file itself holds. See [below](#equations-that-arrive-with-their-structure) | An `equation` block when it stands alone or a run with `latex` when it sits in a sentence, a list or a table | The same |
| Technical tables | Consecutive rows of short, aligned cells | A `table` block with header cells | `<table>` with `<th scope>` |
| Circuit and maths symbols | Kept as text with their confidence | Runs | Spoken by name |

## Equations that arrive with their structure

Every one of these formats ends up as MathML inside the HTML that the core reads, so one converter
(`clip/equations.rs`) turns them all into the same equation tree:

| Format | Where its MathML comes from |
| --- | --- |
| Web page or EPUB | The page already holds it. Wikipedia hides its MathML behind a picture, so a hidden element that holds only an equation is kept |
| Word and PowerPoint | `zacess-readers` converts Office maths (`math.rs`): fractions, scripts, roots, sums and integrals with bounds, brackets, matrices, lists of equations, accents and functions |
| OpenDocument text and slides | Each equation is a small MathML document inside the file |

In the browser, Word files go through Mammoth, which leaves equations out. We swap each equation for
a short mark first and put it back afterwards (`word_maths`).

Word stores the letters of `V_out` one by one, so a subscript whose letters spell a name is joined.
Four or more letters typed in a row are read as a word. A part we do not know keeps what it holds.
`tests/fixtures/equations.*` holds the same ten equations in five formats and the tests expect the
same result from each.

Some things are not read yet: equations drawn as pictures, equations made with the old Equation
Editor and MathType objects.

## The equation parser

`maths::parse` turns plain text or simple LaTeX into a tree of numbers, identifiers, operators,
subscripts, superscripts, fractions, roots, accents, matrices and text. It understands Greek
letters, common functions, `\frac`, `\sqrt`, `\bar`, `\angle`, `\parallel`, the `matrix` environment
and the usual relations. Anything else stays as text, so nothing is dropped.

Three functions write the tree out again:

- `maths::to_mathml` gives presentation MathML.
- `maths::to_latex` gives LaTeX that `parse` reads back as the same tree. It is how an imported
  equation is stored.
- `maths::to_plain` gives one line of text such as `x = (a + b)/(2c)` for views that show only text.

## Natural speech

`maths::speech::speak` reads an equation the way a lecturer says it.

| Written | Spoken |
| --- | --- |
| `V_{out} = I R` | V out equals I R |
| `P = I^2 R` | P equals I squared R |
| `\frac{R_2}{R_1 + R_2}` | the fraction R 2 over R 1 plus R 2 end fraction |
| `Z = R \angle 45°` | Z equals R angle 45 degrees |
| `R_1 \parallel R_2` | R 1 in parallel with R 2 |
| `4.7 kΩ` | 4.7 kilo-ohms |
| `12 ± 5%` | 12 plus or minus 5 percent |
| `\sum_{i=1}^{n} x_i` | the sum from i equals 1 to n of x i |
| `\lim_{x \to 0} f(x)` | the limit as x approaches 0 of f open bracket x close bracket |
| `\sqrt{x + 1}` | the square root of x plus 1 end root |
| `x_{i+1}` | x sub i plus 1 end sub |
| `\bar{x}` | x bar |
| `V^*` | V star |
| `\begin{matrix} a & b \\ c & d \end{matrix}` | 2 by 2 matrix, row 1, a, b, row 2, c, d, end matrix |

A simple subscript is read as part of the name, a square and a cube are read as such and any other power
as "to the power". A simple fraction is "a over b"; one with more inside is framed as "the fraction
... end fraction" so the listener knows where it ends. `speak_unit` expands prefixes and units
(`mA`, `µF`, `kHz`) and `speak_quantity` joins a value to its unit.

## Keyboard navigation

`maths::Navigator` steps through an equation one part at a time. `maths::step` does the same from the
source and a path, so an interface only has to keep the path between moves:

| Move | What happens |
| --- | --- |
| Next, previous | The next or previous part at the same level, staying put at either end |
| Enter | Into a part with inner structure, such as a fraction's numerator |
| Leave | Back out to the part that holds the current one |

Every move returns the part's role (number, identifier, fraction, subscript and so on), what it is to the
part around it (a numerator, a base, a cell), its speech, its MathML and its place among its siblings. The
whole equation comes back too with the part inside a row of the class `zc-part`, so the interface can both
announce and highlight it. Spaces and empty groups are passed over. Braces around a single part are not a
step.

### In the browser

**Step through equations** appears above a document that holds any. It starts at the equation nearest to
the reading position. The equation takes the focus and these keys work on it:

| Key | What it does |
| --- | --- |
| Right and left arrows | The next or previous part at this level |
| Down arrow | Into the part, such as the top of a fraction |
| Up arrow | Back out |
| Enter | Says the part aloud |
| Space | Says the whole equation aloud |
| Page Down and Page Up | The next or previous equation |

Every key has a button as well. Each move updates a status line for screen readers with the words for the part, what
it is and where it stands. A move that leads nowhere says so.

**Say each part as I move** speaks in the voice chosen for read aloud. It is off to begin with. That way a screen
reader and the app never talk over each other.

The part is drawn inside a box as well as filled. It never rests on colour alone. The words for an equation are in
English in every document language for now.

The browser check walks every equation of the Word, PowerPoint, OpenDocument, EPUB, web page and PDF
fixtures with the keyboard alone in Chromium and WebKit. It fails if any sign that is drawn cannot be
reached or is met with silence.

### Nesting

A part can sit at most 64 levels inside another. Past that the letters are kept and the structure is not,
because a file written to nest without end would use up the stack and close the app.

## Measuring

The quality suite scores equations by structure. Each sign is compared together with the way down to it,
such as the top of a fraction and then a power. A fraction flattened to one line scores low even when every
letter survives. See [the fixtures](../tests/fixtures/README.md#scores).
