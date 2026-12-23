# Whiteboard and handwriting capture

The core logic and data model for photographing whiteboards and handwritten notes, dropping
repeats, keeping every version and turning each kept capture into searchable notes. It also holds
[slide capture](#slide-capture), which the browser version runs from a live camera
([capture in the browser](#capture-in-the-browser)). The camera and the capture screen for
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
  front of the board, such as the speaker. It is marked hidden, with a margin so its edge is not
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
error rather than a silent failure. OCR runs only for a capture that is kept. A speaker who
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

Two versions can be compared by text: the lines added, removed and kept, with a list or table giving a line per item
or row. Lines are matched with case and spaces dropped and the letters OCR confuses with digits (o, l, i, s, z) read
as those digits. One character in five is forgiven when every digit and symbol otherwise matches.

A changed digit, sign or symbol is never forgiven. That is the change that matters. A long formula the engine reads
differently in two photos of the same board can therefore show as a changed line. That errs towards showing a change a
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
[fixtures README](../tests/fixtures/README.md): a board photographed, photographed again in different light with a
small shift, with a line added, with a line rubbed out and rewritten, then a wiped board with the next topic, plus a
page of notes on lined paper. A sidecar says which board each belongs to and whether it is new, a repeat or a change.

Change detection is tested without an OCR engine, along with blank and obscured photos, bad settings, a reloaded
session and the rule that photos of different kinds never share a board. Smaller tests cover a person standing in
front of the board, writing added beside a line, one new line on a full board, transparent pixels and the line
matching rules.

The test that reads the boards, compares versions by text, searches and asks a question runs where Tesseract is
installed, as the OCR tests do.

## Slide capture

Slide capture watches a projector, a screen or a page through the device's camera. The core turns a
stream of frames into slides. The camera, the frame rate and the screen are the app's: in the browser they
are the Capture page's, described under [capture in the browser](#capture-in-the-browser).
The code is in `slides.rs`, `screen.rs` and `look.rs` under `crates/zacess-core/src/capture`.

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
   is ignored. The last slide is kept even if only one frame of it was taken.
7. Each kept slide is placed on the [session timeline](timeline.md) with its steps, the time it
   first appeared and the time the speaker last came back to it.
8. The tests use real image files: exact repeats, small shake, a change of light, soft focus, a
   slide built in three steps, genuinely new slides, a fade and a lens cap.
9. The browser takes frames from a camera and runs them through the core, checked with a fake camera
   that plays the fixture slides ([capture in the browser](#capture-in-the-browser)).
   Capturing frames from a real camera pointed at a real projector is checked by a person with the
   hardware ([issue 1](https://github.com/zacesshq/zacess/issues/1)).

### How a frame is judged

From the back of a hall the slide is a small, slightly turned part of what the phone sees. Judged
whole, two such frames look alike however different their slides are. The wall is the same in both. We
find the slide first, draw it upright at one size and judge that.

| Step | What happens |
| --- | --- |
| Find | The frame is read and turned the way the phone says. We look for a compact area brighter than the wall with four straight sides. Bright means the brightest colour of a pixel. To the eye a blue title bar can be as dark as the wall. Each side is measured in 16 strips and at least 8 of them must agree. The largest such area is the slide. When there is none the whole frame is judged |
| Straighten | The slide is drawn upright at 640 by 480 pixels however far away it is and however the phone is held. Its sharpness is the variance of its Laplacian and its contrast the spread of its brightness |
| Marks | The slide is averaged into 160 by 120 cells. Each is held against the 5 by 5 cells it sits in the middle of. A cell that is more than 10 grey levels brighter or darker than those is a mark: part of a line of text, a drawing or the edge of a picture. The inside of a title bar holds no marks. A template that every slide shares then counts for little |
| Compare | The two are compared in blocks of 8 by 8 cells, which may be a cell out. Whole frames are first lined up by the shift that matches best, up to 8 cells. From a distance any two lines of text look alike: dark bands at the same height. We therefore compare how a block varies along its lines, where the bands cancel out and the words are left. A block with little to see along its lines, such as a ruled line, goes by its level. Marks may become up to five times as strong or as weak and still be the same ones, as when a lecturer greys out an earlier bullet |
| Judge | We count the earlier slide's marks that are gone and the marks that were added. Fewer than 60 in all is a repeat. When 60 or more are gone it is a different slide. Anything between is a step of the same slide: something was added and what was there stayed |
| Hash | A grid of 17 by 16 area means gives 256 bits, each saying which way brightness falls to the next cell on its row. A bit counts only where the fall is large against the spread of the whole grid. The hash is the bits and which of them count. It is used only when a kept frame's file can no longer be opened |
| Keep | A change is held until two frames in a row agree on it. A frame caught in a fade never agrees with the next and is dropped. When a repeat is sharper than the kept frame by 5% it replaces it |

In a lit room the background of a dark slide is no brighter than the wall, which leaves no sides to
find. We take it to be where the slide before it was. When no slide has been found yet we judge the
whole frame.

The slide on screen is compared first and a repeat of it settles the matter. A slide that stays up
costs the same at the end of a long capture as at the start. Any other frame is compared with every
step of every slide to find a return to one, which is recorded with its time. Only the slide on screen
can gain a step and only on top of its last one.

Only the last step of a slide is shown and saved in the browser. A slide wrongly taken for a step loses
the text of the one before it. A step wrongly taken for a new slide only repeats some text. In doubt we
therefore keep a new slide.

The hash and the marks of a step are those of the first frame to show it, which keeps a run of near
repeats from wandering off. When a session is loaded again the marks are taken again from the files.

### Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `near_duplicate_below` | 0.05 | A kept frame whose file can no longer be opened has only its hash to go by. Up to this distance a frame is a repeat of it and beyond it a new slide |
| `mark_above` | 10 | How much brighter or darker than its surroundings a cell must be to be a mark, in grey levels |
| `same_above` | 0.5 | How well a block must correlate for its marks to be still there, from 0 to 1. Other text on the same lines comes to 0.2 to 0.4 |
| `min_change` | 60 | A change of fewer marks than this is a repeat. It is about a short word and keeps a mouse pointer from being a step |
| `gone_above` | 60 | When this many of the earlier slide's marks are gone it is a different slide |
| `min_contrast` | 4 | A frame flatter than this is a lens cap |
| `max_steps` | 30 | Steps one slide may hold. Past this a new step takes the place of the last one. An animation that never settles then cannot fill the disk and a page written on for an hour ends with what is on it last |
| `confirm_frames` | 2 | Frames in a row that must agree before a change is kept |
| `clearer_by` | 1.05 | How much sharper a frame must be to replace the kept one |

We set these with the fixtures, with 48 drawn slides and with 144 slides of real text, seen by a simulated phone in 33
rooms. The text slides came as six decks with one template each: code, tables, a dark deck, a university template, a
plain LaTeX one and one crowded with words.

The slide took from 95% down to 22% of the picture's width. The phone was tilted, off to one side, held in the hand or
turned on its end part way through. The rooms had a lit hall, a window, lamps, heads and a laptop in the next row,
noise and a soft focus.

| Slides | Times a slide or a step came up | Missed | Missed when we judged the whole frame |
| --- | --- | --- | --- |
| Drawn | 2,805 | 34 | 1,877 |
| Real text | 6,732 | 55 | 5,594 |

Most of those we miss are dark slides in a lit room. In the deck of tables 53 slides were also taken for a
step of the one before, since only their numbers differed. We measured this once, outside the test suite.
The settings are starting points to tune on a real projector.

### What is kept

A session holds slides in the order they first appeared. A slide holds its title, its steps and the times the speaker
returned to it. A step is the clearest frame of one state of the slide, with where the slide is in that frame, the
times it was first and last seen, how many frames showed it, its sharpness and its text once that is read.

Reading the slides runs OCR on each kept frame and titles each slide from its last step. The session serialises to
JSON. In a session stored before we looked for the slide, a step does not say where its slide is and is judged as a
whole frame.

On the timeline each step is a mark of kind slide, the first being version 1 and each build adding
one. Slide and frame ids start at 1,000,000 so they never collide with a board's. A slide is last
seen when the speaker last came back to it. Marks of a slide, version 1, are the signals for a new
chapter. Boards and slides can be placed on the same timeline together.

### Limits

- Tesseract reads dark text on a light ground. Light text on a coloured bar, such as a slide title,
  is not read, so a slide's title falls back to the first line that was.
- Light text on a coloured ground cannot be read by OCR, so such a slide is judged by its look alone.
- A fade frame at the very end of a capture is kept, as there is no later frame to disagree with it.
- Two slides that differ by less than about a word, such as a table with one number changed, are taken for
  the same slide or for steps of one slide.
- A step that moves or takes away what was on the slide is kept as a new slide.
- We do not look for a slide narrower than 15% of the picture's longer side. Its text would be too
  small to read.
- A dark slide in a lit room has no sides to find. Where it is also small or the picture is noisy, a
  change can be missed.
- A person who stands in front of the slide for two frames or more can be taken for a step or, when they
  cover much of it, for a new slide.
- The tests use drawn slides seen by a simulated camera. Real projectors flicker and bands roll across the
  frame, neither of which is simulated. The list of what still needs the hardware is under
  [what needs a real projector and phone](#what-needs-a-real-projector-and-phone).

### Capture in the browser

The **Capture** page of the [browser version](browser-version.md#capture), at `/capture`, runs this core on a live
camera. **Take a photo** keeps the current view once. The core then keeps the picture even when it would judge it a
repeat or too faint. A deleted slide stays known to the core and is skipped when it is seen again.

Everything happens in the page. The pictures and their text stay in the browser and nothing is sent anywhere. The
security headers allow the camera to the app's own origin alone (`camera=(self)`). The code is in
`apps/web/src/components/LecturePage.tsx`, `apps/web/src/lib/lecture.ts` and `apps/web/src/lib/lectures.ts`.

| Step | What happens |
| --- | --- |
| Start | Nothing opens the camera until **Start the camera** is pressed. The page asks for the rear camera of a phone, ideally at 1920 by 1080 pixels, with no sound. The browser asks the person the first time |
| Look | Once a second the page draws the camera's picture twice. One copy is up to 1920 pixels on its long side and becomes a JPEG only when the core keeps the frame or holds it while a change is checked. The other is at most 1280 pixels on its long side and is the one the core judges |
| Say | A line under the controls says in words what each picture was: a new slide, a new step of a slide, the same slide, the same slide seen more clearly, a return to an earlier slide, a change being checked against the next picture or no slide in view. It is not a live region and is read only when someone moves to it. A polite live region says when a slide is new, has a new step or is shown again. It says nothing for a repeat. After five pictures in a row with no slide it says once to point the camera at the screen or the page |
| Keep | The page holds a picture of the last step of each slide and of a change still being checked. Every other picture is let go at once. A clearer picture of the same step takes the kept one's place. A talk of 40 slides holds about 40 pictures however long it runs |
| Read | Each kept step is read once by the same text recognition as a scanned image, one slide at a time, in the document language chosen under **Settings**. A new step is read again. A clearer picture of a step already read is not. The text is shown in the reader's reading profile under the slide's number, above the picture it was read from. Doubtful words are marked as in the reader |
| Save | **Save to library** reads any slide still waiting and tries once more any slide that could not be read. It saves the capture as one document named after the date and time the camera first started, with a page for each slide in the order the slides first appeared. It opens in the reader like any saved document |
| Stop | The camera stops when the person presses **Stop the camera**, goes to another page of the app, hides the tab, locks the screen or closes the page. It also stops when the camera is taken away. Every track is stopped and the camera light goes off. The slides seen so far stay on the page and **Start the camera again** carries on with the same capture. A screen reader says nothing for a page out of view. The reason the camera stopped is therefore said when the person comes back |

The slide is found afresh in every picture. The phone can be turned on its end, moved or taken to another
seat part way through and the capture carries on with the same slides.

A call or another app can hold the camera for a while without ending it. The browser marks the camera
as muted and the video keeps its last picture. The page judges nothing then, says that the camera is
giving no pictures and carries on when it comes back. It says that a slide shown in between is missing.

When the camera cannot start, an alert says what happened and what to do. There is a message for a
browser that cannot use a camera, a camera blocked for the site with where to allow it, no camera at
all and a camera in use by another app or tab. The focus goes back to the button that starts the
camera.

While the camera is on, the page asks the browser to keep the screen on, because the camera stops
when the screen locks. Where the browser cannot, the page says so and asks the person to turn off
auto-lock until they have finished. A screen reader hears it once. The same happens when the device takes the
lock back part way through, as a phone can when it turns on its battery saver.

Every control works from the keyboard and is at least 44 by 44 pixels. The page has no animation.
A document language written right to left sets the slide text right to left.

While the camera runs, its picture is right under the title so a person can aim it on a small phone without
scrolling. The moving picture can be taken off the screen with **Hide the camera picture** while the camera keeps
running. A screen reader then skips the hidden video.

Text recognition loads with the first slide, as it does for the first scan. To capture slides
offline, keep the document language under **Settings**, **Languages and offline** first. Without it
each slide keeps its picture, a message says how to get the language and recognition is tried again
with each new slide and on saving.

A phone may close a tab it has put away. The page therefore writes the capture down each time a slide is new, changes,
comes back, is seen more clearly or has been read. A repeat writes nothing.

The store is an IndexedDB database of its own, `zacess-lectures`, with a row for the capture, one for each slide with
its picture and text and one for what each step looks like to the core. A slide and the state that knows it are
written in one transaction. The core's state is kept as text that the page never reads, as it holds 64-bit numbers
that JavaScript rounds. A change still being checked is not written.

A tab holds a lock on its capture until the capture is saved or the tab is gone. The page lists every stored capture
that no tab holds. **Carry on** gives the core its state and looks back, which lets it know a slide it saw before the
tab was closed.

A capture an older version of the app stored in another way can be saved and not added to. The capture keeps its id
when it goes into the library and is then taken out of the store. When a write fails the page says so once, goes on
with the capture in the tab and tries again with the next slide.

The browser asks before the tab is closed or reloaded with a capture not yet saved. An update of the app waits
rather than reload over it. The saved document holds the text of each slide's last step. The pictures and the
earlier steps are not part of it. The slides are not yet placed on the [timeline](timeline.md).

`apps/web/src/test/lecture.test.tsx` runs the page in jsdom with a mocked camera and slides drawn in the test. It also
tests the session, the slide reader and the camera helpers on their own.

`apps/web/src/test/lecture-phone.test.tsx` checks what a phone needs: the camera plays muted and in line, the camera
picture and each slide's picture keep to 40% and 50% of the screen's height. While **Hide the camera picture** is on,
pictures are still taken, the video is neither paused nor removed from the page, a screen reader skips it and the
screen stays on. **Show the camera picture** brings the picture back and pictures carry on being taken.

`apps/web/scripts/check-lecture.mjs` runs the built app in Chromium with its fake camera playing a video of the
fixture slides. `apps/web/scripts/lecture-video.mjs` writes that video at run time from `tests/fixtures/slides`: slide
one with a shake and a dimmed frame, slide two built in three steps, a fade, the diagram, a covered lens and a return
to slide one, 24 seconds at two frames a second.

The check follows the words for each picture, the announcements, the text read from the slides, saving the capture and
opening it in the reader. It checks that the camera light goes off on Stop, on leaving the page and on hiding it. It
shows the three failure messages and runs the whole flow offline. At 320, 360, 390 and 1280 pixels it runs axe, the 44
pixel target check and the low vision checks.

Last it draws a hall on a canvas in place of the camera, in Chromium and in WebKit. The slide is a third as wide as
the picture beside a lamp, an exit sign and the heads of the row in front. The phone is then turned on its end. Each
new slide, step and return must still be told apart. The camera picture must be fully in view in the room a phone's
browser leaves for the page. In both browsers it also kills the browser part way through a
capture, starts it again and carries on with the slides it kept.

A long capture was measured once, outside the test suite: 90 slides of drawn text, which is a new slide every
80 seconds for two hours. The page's own second was made shorter for it and it ran for about a minute in Chromium
and in WebKit. All 90 slides were found, read and saved.

| Measured | At slide 1 | At slide 90 |
| --- | --- | --- |
| A picture taken and judged, on a laptop | 20 ms in Chromium and 22 ms in WebKit | 21 ms in both |
| The same with the processor slowed six times, in Chromium | 107 ms | 110 ms |
| Memory of the page with its text recogniser, in Chromium | 807 MB | 1,039 MB. It was 1,005 MB by slide 10 |

### What needs a real projector and phone

The fixtures are drawn slides photographed by a simulated camera. The browser check plays them
through a fake camera that gives perfect frames. A person with a real projector and phone checks
these, under [issue 1](https://github.com/zacesshq/zacess/issues/1):

| What | Why the fixtures cannot show it |
| --- | --- |
| Flicker | Room lights pulse with the mains and many projectors drive their light in pulses. A single-chip projector shows its colours one after another. Frames of one slide can then differ in brightness and colour. The hash and the marks are built to ignore exposure. How far real flicker moves them has not been measured |
| Banding | A phone's rolling shutter reads the frame a line at a time, so a light that pulses leaves dark or coloured bands that crawl down the frame. A band can look like a line added or taken away |
| Angle | We straighten a slide seen from below, from one side or with the phone tilted. The simulated camera draws its sides perfectly straight. A real lens bends them a little and a wide one bends them more |
| Thresholds | The [settings](#settings) came from drawn slides in simulated rooms. Real slides, rooms and cameras may need other values for a repeat, a step and a new slide. The number of frames that must agree may need tuning too |
| Which camera | A phone with several rear cameras may give the ultra-wide one, which makes the slide small in the frame. Distance and zoom decide whether the text is large enough to read |
| Battery and heat | The camera, a frame a second, two canvases and the reading of every new step run for an hour or more. How much battery that takes and whether a warm phone slows down or stops the camera is only found on a phone |
| The screen kept on | Whether each phone's browser keeps the screen on and what happens when a call or a notification takes over the screen |

## Left for the interface

For whiteboards and handwritten pages: the camera, taking a photo on a timer or a tap, the capture
screen with its repeat and new version feedback and the version view. For boards and slides alike:
the timeline that lines captures up with the transcript and notes. The [timeline](timeline.md)
already places each capture on a recording's clock. Slide capture has its camera and screen
in the browser, [described above](#capture-in-the-browser).
