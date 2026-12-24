# Demo assets

`examples/` is what the Android and iOS demo apps both list under Examples, packaged into each app as it is:

- `index.json`: the programs in the order they are shown, the saved widgets by what they are for, and the few widgets shown as pictures, each with an English and a Chinese title.
- `thumbnails/<id>.webp`: a 480 × 360 picture for each program and each entry of `picturePresets`. Programs are cropped from a 1080 px wide Android screenshot of the running example; the three widgets use photos from `website/public/samples/images/`.

A new preset exported by `playground/service/scripts/export_widget_presets.py` also needs a group and a Chinese title here, and a new program a title and a thumbnail; `ExampleCatalogTest` (Android) checks both.
