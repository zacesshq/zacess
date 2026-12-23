# Recording store

The storage core of recording on the device, whether that is a meeting, a talk, a lesson or a
lecture. The microphone, background modes and the screens are the app's. The core takes samples from whatever the app captures and keeps them safe.
The code is in `crates/zacess-core/src/recording`.

## Done when

The core of the issue is done when all of these hold. A real microphone, a phone that is killed in
the background and a battery that dies are the items that cannot be checked here.

1. A recording is written in short chunks. Each chunk is a file that is written whole, synced and
   moved into place, so a chunk is either complete or not there. A crash, a killed app or a dead
   battery loses at most the audio not yet in a chunk, which is the chunk length (10 seconds by
   default, 1 to 60 as set).
2. A journal beside the chunks records the start, every chunk with a checksum, every pause and
   resume and the close. Each line carries its own checksum, so a torn last line or one damaged
   line costs only itself.
3. The next start finds each unfinished recording and closes it cleanly: the journal is read, the
   chunks are checked, a chunk written but not yet journalled is adopted and the recording is
   finished like any other. Nothing is deleted that could still be played.
4. A damaged chunk is handled by where it is. A damaged last chunk is cut back to the whole
   samples that survive or dropped. A damaged or missing chunk in the middle is replaced with
   silence of the same length so everything after it keeps its time. The report says what was lost.
5. A recording can be paused and resumed any number of times. Audio is not kept while paused.
   The time of every pause is kept so the recording knows where each chunk sits on the wall clock.
6. A manifest records, for every chunk, its start in the audio file and its start on the
   recording's clock, which counts the time paused. The [timeline](timeline.md) takes the pauses
   and places the photos and slides taken with it at the right place in the audio, which is
   where the transcript's times are too.
7. The free space is checked before every chunk. When there is not enough the recording stops
   cleanly: the audio waiting for the next chunk, at most one chunk's worth, is let go, the journal
   is closed and the recording is kept and finished. A write that fails because the disk is full does the same. Room to finish
   the recording is kept back, so stopping never leaves audio that cannot be assembled.
8. A finished recording is one WAV file with a manifest beside it and it is stored in the
   [local library](library.md) as an item that points to them and carries the title, the times,
   the length and how the recording ended.
9. The tests cover a crash in the middle of a chunk, a damaged last chunk, a damaged chunk in the
   middle, a full disk, thousands of pauses and resumes and a recording of more than three hours.
10. Capturing from a real microphone, keeping going in the background and surviving a real power
    loss are checked by a person with the hardware ([issue 1](https://github.com/zacesshq/zacess/issues/1)).

## Layout on disk

Each recording has a folder in the store named by its id, such as `rec-1760000000`.

| File | What it is |
| --- | --- |
| `journal.log` | One line per event, `checksum`, a space, then JSON. Only ever appended to and synced after each line |
| `chunks/000001.wav` | Chunk 1. A plain 16-bit mono WAV, so any player can open a single chunk. A file ending in `.part` is a chunk that was being written |
| `recording.wav` | The finished recording, the chunks joined |
| `manifest.json` | The finished recording described. It exists only once the recording is finished |
| `damaged/` | Chunks that could not be used, kept as they may still play in part. Made when the recording is finished |

A recording is open while it has no manifest. Finishing joins the chunks into `recording.wav.part`, syncs it and moves
it into place, writes the manifest the same way and only then clears the chunks away: the ones that went into the file
are removed and any damaged one is moved to `damaged`.

A crash at any point leaves the chunks. Finishing can be run again and the next start clears away what a stopped
finish left. A half-joined file from an earlier try is replaced and a whole one counts as room already taken when the
space is checked.

## How a recording is written

Samples are handed over as they come. They wait in memory until a chunk's worth is there, then the
chunk is written, then the journal says so. The order matters: a crash between the two leaves a
chunk the journal does not know, which recovery adopts if it is whole.

Pausing writes what is waiting as a short chunk first, so no chunk ever spans a pause. Resuming
starts a new chunk. A pause is kept as the place in the audio where it happened and how long it
lasted in seconds.

| Setting | Default | Meaning |
| --- | --- | --- |
| `chunk_secs` | 10 | Seconds of audio in each chunk. This is the most a crash can lose |
| `reserve_bytes` | 64 MiB | Free space always left for the rest of the device |
| `keep_room_to_finish` | true | Also keep free as much as has been recorded so far, so the chunks can be joined into the final file |
| `max_bytes` | 2 GiB | The most audio in one recording. A WAV file cannot hold more than 4 GiB |

The free space comes from a probe the app supplies, as the platform decides how to ask. The core
has one that asks `df` where that exists and one with a fixed answer for tests.

## The clock

There are two ways to count time in a recording and the manifest keeps both.

- **Audio time** is seconds from the start of `recording.wav`. Pauses take no time in it. The
  transcript from the [speech module](speech.md) is measured in it.
- **Wall time** is seconds from the moment the recording started, with the pauses counted. A photo
  is taken at a Unix time, which is wall time once the start is taken off.

The timeline works in audio time. Its recording carries the pauses and a photo taken after a pause
is moved back by the pauses before it. A photo taken during a pause is placed at the start of that
pause and marked as moved. `Manifest::timeline_recording` builds the timeline's recording with the
pauses in it.

## When the app starts again

`RecordingStore::unfinished` lists the recordings with no manifest. `RecordingStore::recover` closes
and finishes one and returns a report.

| Found | Done |
| --- | --- |
| The journal has no close | It is closed at the end of the last chunk that could be used, as recovered |
| Paused when it stopped | If the person stopped it, the pause ends at the stop. If the app was killed, the pause is dropped, as nothing more can be known about it |
| A resume line that fails its checksum | That pause is kept with no length. The pauses after it are not affected |
| A journal line that fails its checksum | It is skipped and counted |
| A chunk the journal does not know, whole and next in order | It is adopted |
| A last chunk that fails its checksum or is short | It is cut back to whole samples if the header is readable. Otherwise it is dropped |
| A middle chunk that fails its checksum or is missing | It is replaced with silence of the length the journal gave. If the journal line is gone too the usual chunk length is used |
| Nothing usable at all | A folder with no chunk file is removed, as there is nothing to lose. One with damaged files is kept until the app discards it. Recovery says it holds no audio |

A chunk that fails its checksum is treated as lost even if most of it may still play. This is
deliberate: a recording that says what it lost is more useful than one that quietly holds damaged
audio. The damaged file itself is not thrown away.

## The library

A finished recording is stored in the library as an item of kind recording. The item holds the
title, when it started, its length, how it ended (complete, recovered, out of space or at the size
limit), the audio lost, the file names and the size and fingerprint of the audio. The audio stays
in the store, as a library item is text. The library schema moved to version 2 to allow the new
kind and a version 1 library is carried over when it is opened.

## Limits

- Mono only. The app brings a stereo or multi-channel source to one channel first.
- The wall time of a pause is taken to the second, so a recording with many short pauses can drift
  from the photos by up to a second a pause. The audio time itself is exact, as it is counted in
  samples.
- The core does not know the sample clock of the device drifts against the wall clock. Over three
  hours the two can differ by a second or two.
- Deleting a library item does not delete the audio. That is left to the app, which knows whether
  anything else uses it.

## Left for the interface

The microphone, recording in the background, the screen with its level meter and the pause button,
the prompt to free space when finishing fails for want of room and the list of recordings found on
start. The hardware checks are in [issue 1](https://github.com/zacesshq/zacess/issues/1).

## In the browser

**Recordings** in the browser version suits a lesson, a meeting, a talk or anything else. It uses the browser's own microphone and storage,
because the store above needs a file system. It keeps the same promises where a browser allows them.

- The screen asks the person to check they may record before it starts. Only the browser's own question
  turns the microphone on.
- An audio worklet turns the sound into 16 kHz mono 16-bit samples on the audio thread, so a busy page does
  not leave a hole. An hour takes about 115 MB.
- Every 5 seconds a chunk and the length it adds are written to IndexedDB in one transaction, with a
  request to reach the disk before it counts as saved. A crash leaves either both or neither.
- When the app opens again it finds a recording that never ended and offers to keep it. A lock held by the
  recording tab tells one that was cut off from one still running in another tab.
- Pausing keeps no sound. Recording stops by itself and is kept when the space is nearly gone, the
  microphone is unplugged or the file reaches the largest size a WAV file allows, which is more than 18
  hours.
- A chunk that cannot be saved stops the recording with the reason. A full disk keeps everything saved
  before it. A recording removed in another tab or by clearing site data is gone. The message says so
  instead of blaming the space, also when Stop and save is pressed before the next chunk or during a
  pause. Any other refusal from the browser says the newest part was not saved.
- The level meter, the time and the space left are given in words. They stay at the bottom of every
  page with Pause and Stop and save. When less than ten minutes of room is left, the bar says once that
  space is running low. The warning has no number in it, so it is not repeated as the room shrinks.
  A browser that cannot say how much space is left gets no space line at all rather than a wrong one.
  Nor does one whose answer makes no sense. A browser that takes more than a second to answer still
  starts the recording.
- A device with room for less than ten seconds of sound does not start a recording. Before the microphone
  is asked for, it says there is no space left to record and asks for some to be freed.
- The screen is asked to stay awake. Where the browser cannot keep it on, the bar says so and asks the person
  to turn off auto-lock. A screen reader hears it once. If the device stops the sound anyway, as a phone does
  when it locks or another app takes the microphone, the app says how much was missed.
- A call or another app can hold the microphone without ending it. The browser marks the microphone as muted and
  it gives silence. The bar says so at once and the recording carries on by itself when the microphone is free.
  The silence stays in the recording to keep its length. Its time is counted as missed. The count is said once,
  when the microphone is back.
- The time a device missed is kept with the recording even when the person stops before any sound comes back.
- A recording runs on while the page is out of view, where the device lets it. A screen reader says nothing for
  a hidden page. A recording that stopped there or ran low on space says so when the person comes back.
- A recording can be renamed, played, moved through, exported as a WAV file and deleted. A name holds up to
  120 characters, counted as the browser's text field counts them, so an emoji takes two or more. A
  longer name is cut between whole characters. A name with nothing visible in what is kept leaves the
  old name in place. Deleting it says what is lost and needs a second press. **Delete all recordings** asks first and leaves a
  recording still being made.
- The Library lists recordings in a section of their own, newest first or by name. Its search finds
  them by name, with or without accents. Each finished one with sound can be exported from there as a WAV
  file and any finished one can be deleted. The list is read again when a recording stops and when the tab comes back to the front. A
  recording removed in another tab drops out. Exporting one that has gone says so instead of saving an
  empty file and moves the focus to the section's heading, since its row is about to go. That message
  is cleared once the person leaves the Library.

Nothing is uploaded. There is no transcription and no cloud copy. Recordings are stored apart from the
library's documents and are not part of its export. Clearing site data removes them. Export anything that matters.

Each recording asks the browser to keep the storage when the device runs short of space. A browser can say no.
Safari also clears a site's storage after seven days of browsing without a visit to it, unless the site was
added to the home screen.
Where the browser has not promised to keep it, the message that a recording is saved says so and asks for an
export. A line under the list says it too.

### What was measured

`apps/web/scripts/check-recording.mjs` serves the built app with its real security headers, records, kills
the browser without warning, opens it again and checks what is left. It then plays, exports and removes the
recording. `ZACESS_RECORD_SECONDS` sets the length.

| Engine | Recorded | Kept after the browser was killed | Chunks |
| --- | --- | --- | --- |
| Chromium, a test microphone | 60 minutes (3602.0 s) | 3597.0 s | 720 |
| Chromium, a test microphone | 19.0 s | 17.0 s | 4 |
| WebKit, a test tone in place of the microphone | 19.0 s | 17.0 s | 4 |

The check also stores a two-hour recording, 1,440 chunks as the recorder leaves them, then exports and plays it.
The WAV file is 230,400,044 bytes with every chunk in its place. The export took 0.3 seconds on a laptop in both
engines.

Each run lost no more than the chunk being filled. CI runs the short test in Chromium and WebKit on every change.
WebKit records the test tone there, so its microphone permission is never asked for. The checks for a refused
microphone, a silent one, one held by a call and what the player's controls do run in Chromium only. WebKit still
opens the player and presses them. No test browser takes a real call. The check marks the microphone as muted, as
a browser does during one.

These were not tested: a real microphone in a full room, Safari on an iPhone or iPad, Chrome on Android,
Firefox, a phone that locks part way through and a battery that dies. A browser tab on a phone cannot record
with the screen locked. The apps will have to do that.
