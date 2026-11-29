# HazelFlix release notes

## HazelFlix 2482 (28 November 2026)

### Subtitles
- **Subtitles inside a video are used:** a video that carries its subtitles itself (as many `.mkv` files do) now has them on TVs and in HazelFlix's players, in your subtitle languages, when there are none beside it. HazelFlix copies out a text one (not one for the hard of hearing, when there's a choice) just before the video plays on a TV or when you open its page, so there's nothing to fetch from OpenSubtitles for that language. In the browser, the first time a video plays they may not be ready yet: play it again and they're there.
- **Subtitles in time on a film made as it plays:** in the browser, a film HazelFlix converts as it plays (and so starts where you left off, or where you skip to) showed its subtitles late by however far in it started. They now keep time with the picture, and skipping no longer leaves the old ones on screen as well.

### Everything else
- **A library looked up locally stays offline:** a library set to look films up from IMDb's files, or not at all, no longer fetches subtitles from OpenSubtitles (its films' Edit pages say why), and people credited only in such libraries aren't looked up at TMDB or Wikipedia.
- **Fetch again from TMDB** for a film's poster and backdrop on its Edit page: TMDB's picture fetched anew, replacing one you chose by hand.
- **Fixed:** on the Edit page, the picture picker's shading darkened the whole page rather than just around the picture.

## HazelFlix 2416 (25 November 2026)

**Before you update:** back up your data folder. This version adds columns to the database the first time it starts.

### Subtitles
- **Subtitles from OpenSubtitles:** add a free OpenSubtitles key in Settings, *Subtitles*, and your languages, and each film's subtitles are fetched when you open its page or play it (an episode's, and the next one's, when it plays), then kept. Your OpenSubtitles login, if you add it, gives your account's downloads a day. Subtitles HazelFlix finds are matched to your file where they can be.
- **How subtitles look:** their font, size, colour, background, corners (rounded puts them in one box) and position (inside the title-safe area at first, or higher, or on the bottom edge) in Settings, *Subtitles*, with a preview that follows your choices; and whether they show as a film starts.
- **A film's subtitles on its Edit page:** each language and where it's from (beside the file, inside it, or OpenSubtitles, with where that's got to). *Turn off* any one you don't want; *Use OpenSubtitles' only* sets aside the ones beside the file; *Fetch a different one* replaces a badly timed download.
- **Subtitles on TVs:** a film's subtitles (your first language's) go with it to a TV, whether it's browsed from the TV or sent to it, in the ways Samsung and most other TVs look for them; the TV's own menu turns them on and off.
- **Subtitles in the picture, for whoever likes them:** *Your profile*, *On TVs*, *Subtitles in the picture*: films play on a TV with their subtitles drawn into the picture, for TVs (an Xbox) that don't show them themselves. It needs an ffmpeg that can draw subtitles: on a Mac, `brew install ffmpeg-full` (it's kept beside ffmpeg, and HazelFlix finds it).
- **Subtitles beside a film are labelled by language** (`Film.fr.srt` shows as French), and **only a film's own are offered:** in a folder of many films, one starting *The* had been offered every *The* film's subtitles. A subtitle is a film's when it's named as the film is, with a language at most after (`Film.srt`, `Film.en.srt`), or when the film is alone in its folder.
- **Fixed:** on *Ready to play*, a film with no subtitles could still show the last film's.

### Everything else
- **The home page shows one collection** rather than all of them, a different one every ten minutes (as the film at the top changes). Its name opens it; *All collections* beside it opens the Collections page.
- **Pages update themselves:** a page left open when HazelFlix is updated loads again by itself (not while it's playing something), so it never runs the old version. A *Ready to play* screen asks for its tap again after.

## HazelFlix 2391 (24 November 2026)

**Before you update:** back up your data folder. This version adds a table to the database the first time it starts.

- **Play history:** turn on Keep play history in Settings (it's off at first), and each time anyone plays a film or an episode is kept: who, on which screen, when, and how far they got. View history shows a week at a time, with the week before and after, and filters for who and which library. Clear history forgets it all.
- **The remote opens on the screen that's playing,** rather than the first one, unless you choose another.
- **Pages are lighter and quicker:** the look every page shares is now one small file your browser keeps, rather than sent again with each page; pages and the app's script are compressed on the way to your browser (the home page about a sixth of its size); and pages are put together several times faster.
- **Videos and songs that couldn't be read are tried again** on the next scan (or *Scan now* in Settings). Useful if ffprobe wasn't installed when HazelFlix first found them.
- **Add to Home Screen** gets HazelFlix's own name, icon and colour again: the browser had been refusing them.
- **`--timing`** (for `start.sh`) prints each request and how long HazelFlix took to answer it.
- **A series' episodes as a list or a grid:** List and Grid beside the season tabs. Your choice is remembered in this browser for every series.

## HazelFlix 2168 (18 November 2026)

**Before you update:** back up your data folder (on a Mac, `~/Library/Application Support/HazelFlix`). This version changes the database the first time it starts, and an older version can't read it afterwards.

### Libraries
- **Libraries of your own:** name them, give each its kind (films and TV, films, TV, music or photos) and its folders, and make as many as you like. Your existing folders become libraries automatically.
- **How each is indexed:** scanned hourly, daily or only when asked; found by the network engines, by IMDb's datasets kept locally, or simply named from the file names; converted for browsers or not.
- **Sharing:** a library belongs to whoever made it, who chooses which profiles can see it. Everyone can hide a library from their own home page and search.
- **A folder as one series:** "Treat as one series" on a folder makes every video in it an episode, with its folders as seasons. Good for home videos and lectures.
- **Each library's own Recently added** row on the home page. Search lists films, then TV, then music.

### Profiles
- **Who's watching:** each person has a profile, with a picture, a code if they want one (typed on a dial pad), and their own Continue watching, queues and playlists.
- **Hidden profiles** don't appear on Who's watching. They're for giving to a TV.
- **TVs and screens have profiles too,** and only ever play what that profile can see, whoever sends the film. Set them in Settings, TVs' profiles, including the default for new TVs.
- What isn't in your libraries is shown as *Not available* rather than played.

### Playing
- **Play where?** lists only the screens that can play what you chose.
- On a series, an episode's picture plays it.
- What a screen plays is remembered as the progress of whoever sent it.

### Editing
- **One Edit page** for each file, in place of Fix match and the audio page: its title and details, which film it is, and its sound track.
- **Pictures from the film itself:** play it frame by frame, place a box shaped like the poster or backdrop, and Set. Or upload a picture.
- **People:** change a part or its order, remove someone, or add someone new with a photo.
- **Genres and collections,** and an episode's and series' own title, description and pictures.
- **Your own collections:** make one by name, give it a description, poster and backdrop, and put films in or take them out. Collections are everyone's, but each person only sees the films they have access to.
- **Delete** takes a file out of HazelFlix without touching the file itself. It's shown only to the library's maker and the owner.

### Photos
- **Photo libraries:** your folders of photos, as well as uploads. Each screen's screen saver can show its own choice of them.

### Help
- **Help pages** in HazelFlix (Help in Settings), also at hazelflix.com/docs: getting started, libraries, profiles, TVs (including setting up a kids' TV), playing, editing, and putting HazelFlix on your phone.
- **A QR code of HazelFlix's address** on the phone page, to open it on your phone with its camera.

### Fixes
- A film watched on one profile no longer turns up in another's Continue watching.
- The code's dial pad works on a Mac (the intro no longer covers it).
- Rows of buttons are one height throughout, and pages no longer sit under the search box on a phone.

## HazelFlix 1937 (16 November 2026)

The first release.
