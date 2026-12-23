# Whiteboard and handwriting capture

The core logic and data model for photographing whiteboards and handwritten notes, dropping
repeats, keeping every version and turning each kept capture into searchable notes. It also holds
[slide capture](#slide-capture) for lecture mode, which the browser version runs from a live camera
([lecture mode in the browser](#lecture-mode-in-the-browser)). The camera and the capture screen for
whiteboards and handwritten pages come later. The code is in `crates/zacess-core/src/capture`.

## From a photo to the ink

A photo of the same board changes from one moment to the next: the light moves, the hand shakes
and the camera picks a new exposure. Change detection therefore works on the ink alone.

- The photo is decoded from PNG or JPEG. A phone stores a photo the way its sensor saw it with a
  note of how to turn it, so that note is applied. Transparent pixels are laid on white instead of
  being read as black.
- It is read as grey and shrunk by a whole number so its longer side is at most 320 pixels.
- The board's own brightness is estimated as the brightest value within 8 shrunk pixels of each
  point. A pixel is ink when it is at least 20% darker than the board around it. A lighting
  gradient or a shadow changes slowly across the board, so it is divided out; strokes are thin, so
  they are not.
- The board itself is taken as the brightest tenth of the frame, so it is found even when someone
  covers most of it. A region whose background is below half that brightness is something dark in
  front of the board, such as the lecturer. It is marked hidden, with a margin so its edge is not
  read as a stroke. It counts as neither ink nor board.

A board darker than a sixth of full brightness, such as a blackboard, is not handled by this rule
and reads as having no ink.

## What a photo can turn out to be

| Outcome | When |
| --- | --- |
| Blank | No ink could be seen, for instance in a dim or overexposed frame. Nothing is kept, so a bad photo can never become the baseline that every later photo is compared with |
| Obscured | More than half of the frame is hidden behind something, so the photo cannot be judged |
| Repeat | The same writing as a kept capture. It is dropped and counted on the capture it repeats, with the time it was seen |
| New version | Writing was added, rubbed out or rewritten on a board seen before. The outcome names the version before it and how much ink changed. It also lists the lines added and removed, so it can be announced in words |
| New board | A board or page not seen before. Also one with most of its earlier writing gone |

Photos are only compared with boards of the same kind (whiteboard or handwritten page) and the
same size. Turning the phone from landscape to portrait therefore starts a new board.

## Repeats, versions and new boards

Comparing ink pixel by pixel fails twice over: a slightly different photo of the same writing
moves every stroke a little while a rewritten line sits exactly where the old one was. So the
comparison works on bands of writing.

| Step | What happens |
| --- | --- |
| Hide | Pixels hidden in either photo are removed from both, so a person standing in front of part of the board is not a change |
| Line up | The photo is compared with the latest version of every board of its kind, so turning back to an earlier board is recognised. The two are lined up by the shift of up to 15 shrunk pixels, about 5% of the frame, that best matches their row and column totals |
| Band | Rows with ink are grouped into bands, a line of text or a row of a drawing, with gaps of under two rows kept inside a band. Bands of fewer than six pixels or under one part in a thousand of the ink are dropped as specks |
| Match | Each band is reduced to its column profile, how much ink stands in each column, smoothed over three columns. When about as much ink stands in the other photo (between three quarters and four thirds) the bands are the same writing if the profiles correlate at least 0.8 over the columns that hold ink. When one side has much more ink, the smaller side's writing may sit inside the larger one: writing added or rubbed out beside a line is counted as just the extra ink, not the whole line |
| Measure | Ink in bands that match nothing is added. The same bands in the old photo count as removed. Each is a share of the new or the old capture's ink. Bands with at least 40 pixels of change are counted |
| Decide | Under 3% added and under 3% removed with no counted band is a repeat. A counted band is a change however full the board is, so one new line on a full board is still a new version. More than 60% of the earlier ink gone is a wiped or different board |

Restricting the correlation to inked columns matters: two different lines of the same length would
otherwise agree on their empty margins. The thresholds are settings and are checked when a photo
arrives, so a setting that would make every photo a repeat, such as an ink threshold of zero, is an
error rather than a silent failure. OCR runs only for a capture that is kept, so a lecturer who
keeps talking in front of the same board costs nothing.

## What is kept

A session holds boards, oldest first, with a schema version. A board holds its captures, each a
version numbered from 1 with:

- the time it was taken and the time the writing was last seen, both in Unix seconds
- the file and a hash of its bytes, so a moved photo can still be matched to its capture
- how it differs from the version before, as ink added and removed, the bands that changed and the
  shift that lined them up
- how many later photos repeated it
- the document OCR read from it, named after the board's first heading, else its first line cut to
  eight words, else its number
- a legibility score, the mean confidence of its words, with bullets and lone symbols left out
- the share of the ink that lies inside recognised words

Legibility alone can mislead: an engine that picks out only a neat heading from a page of joined
handwriting scores well on the words it read. The share of ink read is the other half. A
capture is readable only when both are high. A session lists the captures that are not, so a page
the engine could not read is marked rather than silently wrong.

Two versions can be compared by text: the lines added, removed and kept, with a list or table
giving a line per item or row. Lines are matched with case and spaces dropped, the letters OCR
confuses with digits (o, l, i, s, z) read as those digits and one character in five forgiven, but
only when every digit and symbol otherwise matches. A changed digit, sign or symbol is never
forgiven, because that is the change that matters, so a long formula the engine reads differently in
two photos of the same board can show as a changed line. That errs towards showing a change a
person can check against the photo.

| Need | How |
| --- | --- |
| Search | Lines holding every word of a query as a whole word or its start, ignoring case, with the board, capture and time to open |
| Ask | Every kept capture goes into the same [index](ask.md) as the rest of the library, cited by capture |
| Check | Words the engine was unsure of, by the same [thresholds](ocr.md#confidence-thresholds) as a scanned page |
| Keep | The session serialises to JSON. Ink masks are not stored; a reloaded session rebuilds them from the files when the next photo arrives. A file that cannot be read is skipped once rather than on every photo |

## Handwriting

A page of handwritten notes goes through the same OCR engine, which reads neat print and little
else. A model for joined handwriting is left for later; the readability check above is what stops
a page it could not read from passing as notes.

## Tests

The tests use sample images in `tests/fixtures/whiteboard`, described in the
[fixtures README](../tests/fixtures/README.md): a board photographed, photographed again in
different light with a small shift, with a line added, with a line rubbed out and rewritten, then
a wiped board with the next topic, plus a page of notes on lined paper. A sidecar says which
board each belongs to and whether it is new, a repeat or a change. Change detection is tested
without an OCR engine, along with blank and obscured photos, bad settings, a reloaded session and
the rule that photos of different kinds never share a board. Smaller tests cover a person standing
in front of the board, writing added beside a line, one new line on a full board, transparent
pixels and the line matching rules. The test that reads the boards, compares versions by text,
searches and asks a question runs where Tesseract is installed, as the OCR tests do.

## Slide capture

Lecture mode watches a projector through the phone's camera. The core turns a stream of frames into
the slides of a lecture. The camera, the frame rate and the screen are the app's: in the browser they
are the Lecture page's, described under [lecture mode in the browser](#lecture-mode-in-the-browser).
The code is in `crates/zacess-core/src/capture/slides.rs`.

### Done when

The core of the issue is done when all of these hold. A real phone and projector are the one item
that cannot be checked here.

1. Every frame gets a perceptual hash, which is the same for the same photograph and survives a
   change of exposure, a few pixels of camera shake and a soft focus.
2. A frame is judged the same slide, a step of the same slide or a different slide, with
   thresholds that can be tuned. Settings that would make every frame a repeat or every frame new
   are refused.
3. Of a run of repeats the clearest frame is the one kept. A long run cannot drift away from
   the slide it started as.
4. A slide that is only partly changed, a bullet appearing or an animation step, is a new step of
   the same slide and not a new slide. The slide keeps every step and the last is the one to read.
5. A different slide is a new slide. Going back to an earlier slide is a return to it and not a new
   slide.
6. A frame caught half way through a transition is not kept as a slide. A lens cap or a blank wall
   is ignored. The last slide of a lecture is kept even if only one frame of it was taken.
7. Each kept slide is placed on the [lecture timeline](timeline.md) with its steps, the time it
   first appeared and the time the lecturer last came back to it.
8. The tests use real image files: exact repeats, small shake, a change of light, soft focus, a
   slide built in three steps, genuinely new slides, a fade and a lens cap.
9. The browser takes frames from a camera and runs them through the core, checked with a fake camera
   that plays the fixture slides ([lecture mode in the browser](#lecture-mode-in-the-browser)).
   Capturing frames from a real camera pointed at a real projector is checked by a person with the
   hardware ([issue 2](https://github.com/zacesshq/zacess/issues/2)).

### How a frame is judged

| Step | What happens |
| --- | --- |
| Measure | The frame is read, turned the way the phone says and shrunk to 640 pixels on its long side. Its sharpness is the variance of its Laplacian and its contrast the spread of its brightness |
| Hash | A grid of 17 by 16 area means gives 256 bits, each saying which way brightness falls to the next cell on its row. A bit counts only where the fall is large against the spread of the whole grid, so a change of exposure leaves the same bits in play. The hash is the bits and which of them count |
| Compare | The distance is the share of counted bits on which two hashes disagree. At or below 0.01 the frames are the same state, once the hash has enough structure to say so. At or above 0.30 they are different slides. Between the two the frames are compared by content |
| Content | Where the frame has structure whatever its colours: pixels at an edge after a light blur. Tall straight lines, such as the edge of the projection, are left out so they do not join every line of text into one band. The mask is four times smaller than the frame, so a line of text becomes a solid band |
| Bands | The bands of content are compared as for [boards](#repeats-versions-and-new-boards): the frames are lined up by the shift that matches best, up to 8 cells. Each band is then matched by its column profile. A change of up to 15% of the content with no whole line added or taken away is a repeat. More than 60% of the earlier content gone is a different slide. Anything between is a step of the same slide |
| Keep | A change is held until two frames in a row agree on it. A frame caught in a fade never agrees with the next and is dropped. When a repeat is sharper than the kept frame by 5% it replaces it |

A frame is compared with the latest step of every slide and every step of the slide on screen. The
closest wins. A frame that matches another slide or an earlier step of the slide on screen is a return and is recorded with its time. The
slide's hash and content are those of the first frame to show that state, so a run of near repeats
cannot wander off. When a session is loaded again the content is rebuilt from the files.

### Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `duplicate_below` | 0.01 | Hash distance at or below which frames are the same state |
| `new_above` | 0.30 | Hash distance at or above which frames are different slides |
| `near_duplicate_below` | 0.05 | When the content cannot be compared, closer than this is a repeat |
| `edge_floor` | 12 | Grey levels of edge that count as content |
| `mask_pool` | 4 | How much coarser than the frame the content is looked at |
| `change` | see text | Band comparison: repeat under 15%, new slide over 60% gone, shift up to 8 cells, a band of 200 cells that appears or goes is a change |
| `min_contrast` | 4 | A frame flatter than this is a lens cap |
| `max_steps` | 30 | Steps one slide may hold. Past this a build is taken as a repeat of the last step, so an animation that never settles cannot fill the disk |
| `confirm_frames` | 2 | Frames in a row that must agree before a change is kept |
| `clearer_by` | 1.05 | How much sharper a frame must be to replace the kept one |

These came from a sweep over the fixtures: every build and every different slide was told apart and
10 of 11 same-state pairs were right. The one miss compares a shaken and turned frame with a dimmed
frame that has a gradient when neither is the first frame of its state. Against the first frame the
hash settles it. They are starting points to tune on a real projector.

### What is kept

A session holds slides in the order they first appeared. A slide holds its title, its steps and the
times the lecturer returned to it. A step is the clearest frame of one state of the slide, with the
times it was first and last seen, how many frames showed it, its sharpness and, once read, its text.
Reading the slides runs OCR on each kept frame and titles each slide from its last step. The session
serialises to JSON.

On the timeline each step is a mark of kind slide, the first being version 1 and each build adding
one. Slide and frame ids start at 1,000,000 so they never collide with a board's. A slide is last
seen when the lecturer last came back to it. Marks of a slide, version 1, are the signals for a new
chapter. Boards and slides can be placed on the same timeline together.

### Limits

- Tesseract reads dark text on a light ground. Light text on a coloured bar, such as a slide title,
  is not read, so a slide's title falls back to the first line that was.
- Light text on a coloured ground cannot be read by OCR, so such a slide is judged by its look alone.
- A fade frame at the very end of a lecture is kept, as there is no later frame to disagree with it.
- Two slides with the same layout and lines of the same length, differing only in the words, can be
  taken for steps of one slide. Different line lengths separate them.
- An animation that moves content without adding or removing any, such as a slide that fades from
  one image to another, may look like a repeat.
- The tests use drawn slides photographed by a simulated camera. Real projectors flicker, bands
  roll across the frame and the keystone effect skews the slide, none of which is simulated. The
  list of what still needs the hardware is under
  [what needs a real projector and phone](#what-needs-a-real-projector-and-phone).

### Lecture mode in the browser

The **Lecture** page of the [browser version](browser-version.md#lecture-mode), at `#lecture`, runs
this core on a live camera. It is in the menu on a wide screen (from 56rem, 896 pixels at the default
text size). On a narrow screen the bottom menu has no room for it. There **Home** links to it with
**Read the slides in a lecture** and it opens at its address.
Everything happens in the page. The pictures and their text stay in the browser and nothing is sent
anywhere. The security headers allow the camera to the app's own origin
alone (`camera=(self)`). The code is in `apps/web/src/components/LecturePage.tsx` and
`apps/web/src/lib/lecture.ts`.

| Step | What happens |
| --- | --- |
| Start | Nothing opens the camera until **Start the camera** is pressed. The page asks for the rear camera of a phone, ideally at 1920 by 1080 pixels, with no sound. The browser asks the person the first time |
| Look | Once a second the page draws the camera's picture twice. One copy is up to 1920 pixels on its long side and becomes a JPEG only when the core keeps the frame or holds it while a change is checked. The other is shrunk by a whole number to at most 640 pixels for the core to judge |
| Say | A line under the controls says in words what each picture was: a new slide, a new step of a slide, the same slide, the same slide seen more clearly, a return to an earlier slide, a change being checked against the next picture or no slide in view. It is not a live region, so it is read only when someone moves to it. A polite live region says when a slide is new, has a new step or is shown again. It says nothing for a repeat. After five pictures in a row with no slide it says once to point the camera at the projector |
| Keep | The page holds a picture of the last step of each slide and of a change still being checked. Every other picture is let go at once. A clearer picture of the same step takes the kept one's place, so a lecture of 40 slides holds about 40 pictures however long it runs |
| Read | Each kept step is read once by the same text recognition as a scanned image, one slide at a time, in the document language chosen under **Settings**. A new step is read again. A clearer picture of a step already read is not. The text is shown in the reader's reading profile under the slide's number, above the picture it was read from. Doubtful words are marked as in the reader |
| Save | **Save to library** reads any slide still waiting and tries once more any slide that could not be read. It saves the lecture as one document named after the date and time the camera first started, with a page for each slide in the order the slides first appeared. It opens in the reader like any saved document |
| Stop | The camera stops when the person presses **Stop the camera**, goes to another page of the app, hides the tab, locks the screen or closes the page. It also stops when the camera is taken away. Every track is stopped, so the camera light goes off. The slides seen so far stay on the page and **Start the camera again** carries on with the same lecture |

When the camera cannot start, an alert says what happened and what to do. There is a message for a
browser that cannot use a camera, a camera blocked for the site with where to allow it, no camera at
all and a camera in use by another app or tab. The focus goes back to the button that starts the
camera.

While the camera is on, the page asks the browser to keep the screen on, because the camera stops
when the screen locks. Where the browser cannot, the page says so and asks the person to turn off
auto-lock for the lecture.

Every control works from the keyboard and is at least 44 by 44 pixels. The page has no animation.
The camera's moving picture can be taken off the screen with **Hide the camera picture** while the
camera keeps running. A screen reader then skips the hidden video. A document language written right to left sets the slide text right to left.

Text recognition loads with the first slide, as it does for the first scan. To use lecture mode
offline, keep the document language under **Settings**, **Languages and offline** first. Without it
each slide keeps its picture, a message says how to get the language and recognition is tried again
with each new slide and on saving.

A lecture lives only in the open tab until it is saved. The browser asks before the tab is closed
or reloaded. An update of the app waits rather than reload over it. The saved document holds the
text of each slide's last step. The pictures and the earlier steps are not saved. The slides are
not yet placed on the [timeline](timeline.md).

`apps/web/src/test/lecture.test.tsx` runs the page in jsdom with a mocked camera and slides drawn in
the test. It also tests the session, the slide reader and the camera helpers on their own.
`apps/web/src/test/lecture-phone.test.tsx` checks what a phone needs: the camera plays muted and in
line, the camera picture and each slide's picture keep to 40% and 50% of the screen's height. While
**Hide the camera picture** is on, pictures are still taken, the video is neither paused nor removed
from the page, a screen reader skips it and the screen stays on. **Show the camera picture** brings
the picture back and pictures carry on being taken.
`apps/web/scripts/check-lecture.mjs` runs the built app in Chromium with its fake camera playing a
video of the fixture slides. `apps/web/scripts/lecture-video.mjs` writes that video at run time from
`tests/fixtures/slides`: slide one with a shake and a dimmed frame, slide two built in three steps, a
fade, the diagram, a covered lens and a return to slide one, 24 seconds at two frames a second. The
check follows the words for each picture, the announcements, the text read from the slides, saving
the lecture and opening it in the reader. It checks that the camera light goes off on Stop, on
leaving the page and on hiding it. It shows the three failure messages and runs the whole flow
offline. At 320, 360, 390 and 1280 pixels it runs axe, the 44 pixel target check and the low vision
checks.

### What needs a real projector and phone

The fixtures are drawn slides photographed by a simulated camera. The browser check plays them
through a fake camera that gives perfect frames. A person with a real projector and phone checks
these, under [issue 2](https://github.com/zacesshq/zacess/issues/2):

| What | Why the fixtures cannot show it |
| --- | --- |
| Flicker | Room lights pulse with the mains and many projectors drive their light in pulses. A single-chip projector shows its colours one after another. Frames of one slide can then differ in brightness and colour. The hash is built to ignore exposure, but how far real flicker moves it has not been measured |
| Banding | A phone's rolling shutter reads the frame a line at a time, so a light that pulses leaves dark or coloured bands that crawl down the frame. A band can look like a line added or taken away |
| Keystone | A phone held below and to one side of the screen sees the slide as a skewed shape. The angle shifts as the person moves. Lining up only shifts a frame and never undoes a skew |
| Thresholds | The [settings](#settings) came from a sweep over the fixtures. Real slides, rooms and cameras may need other values for a repeat, a step and a new slide. The number of frames that must agree may need tuning too |
| Which camera | A phone with several rear cameras may give the ultra-wide one, which makes the slide small in the frame. Distance and zoom decide whether the text is large enough to read |
| Battery and heat | The camera, a frame a second, two canvases and the reading of every new step run for an hour or more. How much battery that takes and whether a warm phone slows down or stops the camera is only found on a phone |
| The screen kept on | Whether each phone's browser keeps the screen on and what happens when a call or a notification takes over the screen |

## Left for the interface

For whiteboards and handwritten pages: the camera, taking a photo on a timer or a tap, the capture
screen with its repeat and new version feedback and the version view. For boards and slides alike:
the timeline that lines captures up with the transcript and notes. The [timeline](timeline.md)
already places each capture on a lecture recording's clock. Lecture mode has its camera and screen
in the browser, [described above](#lecture-mode-in-the-browser).
