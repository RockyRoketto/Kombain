<div align="center">

<img src="winres/icon.png" width="96" alt="">

# Kombain

**Converter, player, video editor, color tools, reference board, utilities and an image generator in one Windows app**

[![Version](https://img.shields.io/github/v/release/RockyRoketto/Kombain?label=version&color=e9b872)](https://github.com/RockyRoketto/Kombain/releases/latest)
![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-4a4a52)

### [⬇ Download Konvertor.exe](https://github.com/RockyRoketto/Kombain/releases/latest/download/Konvertor.exe)

**English** · [Русский](README.ru.md) · [What's new](CHANGELOG.en.md)

</div>

<img src="docs/screens/en/editor-main.jpg" width="100%" alt="The Kombain editor: files, preview with a title, inspector and tracks">

Drop files or a folder into the window, pick a format and press "Convert". When that is not enough, there is a multitrack editor, a player, tools for color and images, a board for references, and a generator that draws on your own GPU. All of it is a single exe built on ffmpeg, with the interface in English and Russian.

[Getting started](#getting-started) · [Converter](#converter) · [Player](#player) · [Editor](#editor) · [Color](#color) · [Board](#board) · [Utilities](#utilities) · [Image generator](#image-generator)

## Getting started

1. Download `Konvertor.exe` and run it (Windows 10 or 11). If Windows says "Unknown publisher" (the exe is not code-signed), click "More info" → "Run anyway".
2. The app offers to install itself (Start menu, "Send to"). You can also work without installing.
3. The app downloads ffmpeg by itself (about 100 MB, once).
4. For the image generator it checks your hardware and downloads a model (about 10 GB, once).

Theme, language and settings are behind the gear icon in the top right.

**Learning.** Every tab has a short tour that highlights the right spots and explains them step by step; it starts by itself on your first visit. New features carry an orange "New" badge, and less obvious ones a green "!" with a hint. You can replay every tour in the settings, under "Learning", and the "Show new" button in the "What's new" window walks through just the fresh features.

## Features

### Converter

90+ output formats: MP4 (H.264, H.265, AV1), WebM, MOV, MKV, editing formats (ProRes, DNxHR), photos (JPG, PNG, WEBP, AVIF and more), GIF and animated WEBP, audio (MP3, AAC, Opus, FLAC, WAV and more).

- Compress to a target size in MB (for email, say); quality is picked automatically.
- Frame-accurate trimming, ready-made and custom presets, up to 4 files at once.
- The original is never changed: by default the result is saved next to it.
- Video to PNG sequence and back, fine control of codec, CRF, FPS and bitrate.
- H.264 and H.265 can be encoded by an NVIDIA, Intel or AMD graphics card, in the Editor too. In Auto mode an NVIDIA card takes over when it is clearly faster, for example with 4K; if it fails, the processor finishes the file.

<img src="docs/screens/en/converter.jpg" width="100%" alt="Converter: file list on the left, format picker on the right">

### Player

Watch and listen right in the app: one file or a whole folder, with the queue on the right.

- Drag to reorder the queue.
- Save a frame as PNG in one click.
- Send the open file to the converter, trimming or the editor.
- Formats the window cannot play itself (ProRes, for example) are prepared for viewing.

<img src="docs/screens/en/player.jpg" width="100%" alt="Player: video, file details and the queue">

### Editor

A timeline desk: files on the left, preview in the center, inspector on the right, tracks below.

- Clips sit freely: move, cut, copy, up to 100 undo steps; only the properties of a copied clip can be pasted onto others (Ctrl+Alt+V), Ctrl+Shift+K makes a freeze frame, J K L play back, stop and forward. Video with sound is placed as a linked pair. A track can be locked and given a name, Y slips the footage inside a clip, and an empty space closes with a click. Video, photos, text, shapes, subtitles and audio each have their own color on the tracks, and any clip can be given its own. Badges on a clip show speed, color correction, chroma key, blur, blend mode and sound processing; a click opens the setting.
- Text and shapes (rectangle, ellipse, line, arrow, Bézier pen), transitions between clips: name, length and drag handles right on the track.
- An adjustment layer changes everything below it at once: color, LUT, blur, pixelate and opacity, over the whole frame or a rectangle or oval area with a soft edge that can be moved and animated with keyframes, for example to hide a face or a plate.
- Compositions: several clips become one clip with its own tracks inside (Ctrl+G) and break apart again (Ctrl+Shift+G). A composition opens in a tab, and its copies are linked: an edit inside shows everywhere it is used, while “Make separate” unlinks one. It can be moved, sped up, animated and color-corrected like any clip, and nested in another one, up to three levels. If making or breaking one apart would change the result, the program says why and offers a way out. If a heavy one plays with stutters, “Prepare for preview” renders a copy for smooth playback; the finished video is still made from the originals.
- Keyframes with easing curves (put on one clip or on several selected at once), ready-made animations shown as a strip on the clip, picture and sound fades set by dragging a dot on the clip, speed 0.25–8×, reverse. “Live photo” gives a whole batch of pictures zooms and pans in one click.
- The inspector has labeled tabs (clip, frame, color, effects, animation, sound, transitions, subtitles, output); sections have their own switches and ↺ resets just one section.
- Color correction, a LUT from a `.cube` file with a strength slider and chroma key, blur, shadow, blend modes, audio with a level meter. “Remove noise” takes out hiss and hum in three strengths, “Even out loudness” makes different recordings equally loud; you hear both in the preview. “Duck under voice” finds where people speak and lowers the music there with ordinary volume keys you can edit. “Cut pauses” finds silence by a threshold, shows it on the clip and removes it in one step: from the audio only or with the picture too, leaving gaps or closing them; you can listen to the result beforehand. “Edit by text” recognizes the speech and shows it as text: cross out words, fine-tune the edge on the waveform, listen to the joint, and those places are cut from the audio and video, along with the words in the subtitles. “Split into voice and music” separates a voice-over from the music it was mixed with and puts them on two tracks (a neural network, works offline; the model is downloaded once).
- Subtitles from speech (whisper.cpp, works offline), line editing, effects such as Karaoke, Typewriter, Glitch, Letter fade, From blur, ready-made styles and color emoji above the lines, set by hand or matched to words with one button.
- Sizes for Full HD, 4K, 9:16, square, 4:5, safe zones for Reels and Stories (Instagram, Facebook), Shorts and TikTok. A horizontal video turns into a 9:16 one over its own blurred copy in one click. Projects are saved as `.kb`; after a crash the app offers to restore it.

<img src="docs/screens/en/transitions.jpg" width="100%" alt="Editor: transition samples in the inspector and a dissolve in the preview">

### Color

Gradients, palettes and everything you need to pick and check a color.

- Linear, radial and conic gradients with OKLCH blending, plus mesh gradients.
- Palettes built on color-wheel rules, a 50–950 shade scale.
- An on-screen eyedropper and colors from a photo.
- WCAG contrast check.
- Export to PNG, SVG, CSS, JSON and ASE (Photoshop, Illustrator, InDesign).

<img src="docs/screens/en/color.jpg" width="100%" alt="Color: a mesh gradient with its grid of points">

### Board

An endless canvas where you gather references, screenshots and ideas in one place. The first visit opens an example board that shows the way around. Hundreds of large photos stay smooth, also on slower PCs.

- Drop pictures and folders from Explorer or straight from the browser, paste screenshots and text with Ctrl+V.
- Sticky notes, text in any Windows font, arrows, sections and shapes. Items snap to each other like in Figma, align by edges or centers, and "Tidy up" lines them up in even rows. Text, notes, pictures and shapes rotate by the dot above their frame.
- Pencil, marker, tape (with a ready-made print or your own picture) and eraser work over pictures too. Stamps come from a round wheel: a like, a heart, a check mark and other badges, or an emoji, each landing slightly tilted.
- The bottom bar switches between Add and Edit: select a picture and crop, rotate, black and white and opacity open by themselves. The picture file stays untouched.
- Present the board: every section is a slide, slides show full screen and turn one after another. Set the order in a list next to the play button, or just press F5.
- An eyedropper copies color codes and drops swatches, search finds notes and sections, and the whole board switches to black and white to check the tone.
- "Send to…" passes pictures to the other tabs, "To board" brings in generated pictures, video frames, palettes and QR codes. The board or any part of it exports to PNG or PDF.
- A board saves itself into a `.kboard` file with its pictures inside, so you can hand it to a colleague, and a double-click opens it. Copy items from board to board in full quality, pin the boards you need in the list and delete the rest.

<img src="docs/screens/en/board.jpg" width="100%" alt="Board: a poster collage with Kombain tape, stamps, a marker, a pencil and sticky notes">

### Utilities

Image, QR code and PDF tools you would otherwise hunt for across different websites.

- **Remove background** and **Upscale ×2 / ×4** with neural networks, transparency is kept.
- **Cutout editor** in the spirit of Photoshop: marquee, magic wand, pen, eraser and restore brush, feathering and fringe removal. The original stays as it was.
- **Banners** and **Banner builder:** one picture is placed on all 14 templates inside its safe zone, with a background element, shadow and glow.
- **Favicons:** a full website set from one icon, with `site.webmanifest` and a ready `head.html`.
- **QR codes:** a link, text, Wi-Fi, contact, email, call, SMS, place or event. Colors and gradients, dot and eye shapes, a logo, a frame with a caption; the app checks that the code reads. Batches from a list or CSV, PNG, SVG, JPG and WebP.
- **QR over a picture:** the code as dots over your own picture (from disk or the generator gallery), and the picture shows between them.
- **Batch images:** size, format, metadata removal and a watermark for a whole pile.
- **PDF:** images to PDF, compress to a target size, merge and split, repair, watermark, page numbers, AES-256 password.

<img src="docs/screens/en/bgremove.jpg" width="100%" alt="Remove background: a hummingbird before and after, with the compare slider in the middle">

<img src="docs/screens/en/qr.jpg" width="100%" alt="QR codes: a styled code with a logo and a caption, checked for readability">

<img src="docs/screens/en/favicons.jpg" width="100%" alt="Favicons: how the icon looks in a tab, in search and on a phone">

<img src="docs/screens/en/pdf.jpg" width="100%" alt="PDF: compression with a size estimate and a before and after view">

### Image generator

Text-to-image on your own computer: offline, no subscriptions and no limits.

- Models: FLUX.2 klein (default), Z-Image Turbo, SDXL, Qwen-Image, ERNIE-Image, Chroma1-HD. Downloads resume and files are verified.
- Write your request in Russian or English: the assistant rewrites it into a detailed English prompt that you can edit. Flags and countries are drawn in their real colors.
- 39 styles with sample pictures, including "Sports banner" and "Sports 3D", and up to 8 references with roles "Base", "Style", "Character".
- Gallery with search and favorites, variations, "Repaint a part", "Outpaint", "Remove background", "Upscale".
- Settings are stored inside the PNG: drop the picture back and the fields fill in.

The generator needs an NVIDIA, AMD or Intel GPU with 4 GB+ of video memory (8 GB is comfortable); all other tabs run on any PC.

<img src="docs/screens/en/generator.jpg" width="100%" alt="Generator: prompt and style on the left, the finished picture in the center, hardware monitor below">

<img src="docs/screens/en/gallery.jpg" width="100%" alt="Generator gallery with search and favorites">

## For developers

A single Go exe: a local server and a WebView2 window with the UI from `web/`. Code map: [docs/MAP.md](docs/MAP.md).

```powershell
$env:GOOS='windows'; $env:CGO_ENABLED='0'; go build -trimpath -ldflags "-s -w -H=windowsgui" -o Konvertor.exe .
```

Checks: `gofmt -l .` is empty, `go test ./...`. Release: `release.cmd X.Y`, then GitHub Actions builds it.

Emoji: [Noto Color Emoji](https://github.com/googlefonts/noto-emoji) by Google, SIL Open Font License 1.1 ([text](web/fonts/emoji-OFL.txt)).

---

<div align="center">

© Rocky Roketto

</div>
