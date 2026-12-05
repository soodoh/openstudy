# Anki Desktop fixture

`desktop-26.09.5.apkg` is an unmodified V3 package from Anki Desktop 26.09.5 (`c2d0ab09`, macOS arm64), exported from a disposable Collection with one synthetic Basic Note, scheduling on, media off, and legacy compatibility off. It contains no account data or Media Assets.

The embedded `collection.anki21b` is a standalone SQLite database with read/write version bytes `02 02` (WAL) and a `config.KEY` column whose declared spelling is uppercase. Keep both properties when updating the fixture; archives made by OpenStudy's test writer do not reproduce them by default. See [#69](https://github.com/soodoh/openstudy/issues/69).
