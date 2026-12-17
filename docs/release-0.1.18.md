# Dashcam Card Scanner 0.1.18

- Model and firmware names stored inside binary support files are now kept. Previously the scanner skipped binary files, so a model name stored that way was lost. Only text anchored on a known manufacturer or model name is retained.
- Support files larger than 64 KB that are not videos or photos now have their first 64 KB checked for model and firmware names. Before, they weren't read at all.
- macOS `._` metadata files are no longer counted as videos or card files.
- Added the Neoline X-COP 9300s. Its `Driving`/`Event`/`Parking` layout and `INF_` filenames suggest Neoline without assuming the exact model, since other X-COP hybrids likely share them.
