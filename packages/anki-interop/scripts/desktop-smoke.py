"""Exercise the installed Anki Desktop backend with disposable Collections only."""

import sys
from pathlib import Path

from anki import buildinfo
from anki.collection import Collection
from anki.import_export_pb2 import (
    ExportAnkiPackageOptions,
    ExportLimit,
    ImportAnkiPackageOptions,
    ImportAnkiPackageRequest,
)


def round_trip(scratch: Path, extension: str) -> None:
    profile = scratch / extension
    profile.mkdir()
    path = str(profile / "collection.anki2")
    incoming = str(scratch / f"openstudy.{extension}")
    outgoing = str(scratch / f"desktop.{extension}")
    col = Collection(path)
    try:
        if extension == "apkg":
            col.import_anki_package(
                ImportAnkiPackageRequest(
                    package_path=incoming,
                    options=ImportAnkiPackageOptions(with_deck_configs=True),
                )
            )
        else:
            media = col.media.dir()
            col.close()
            col._backend.import_collection_package(
                col_path=path,
                backup_path=incoming,
                media_folder=media,
                media_db=str(profile / "collection.media.db2"),
            )
            col = Collection(path)

        problems = list(col._backend.check_database())
        if problems:
            raise RuntimeError(f"Anki Check Database for .{extension}: {problems}")
        if col.card_count() != 1 or col.note_count() != 1:
            raise RuntimeError(f"Expected one Note and one Card after .{extension} import")

        if extension == "apkg":
            col.export_anki_package(
                out_path=outgoing,
                options=ExportAnkiPackageOptions(with_deck_configs=True, legacy=False),
                limit=ExportLimit(whole_collection={}),
            )
        else:
            col.export_collection_package(outgoing, include_media=False, legacy=False)
        print(f"Anki imported .{extension}, passed Check Database, and re-exported it.")
    finally:
        col.close()


if __name__ == "__main__":
    print(f"Anki Desktop {buildinfo.version} ({buildinfo.buildhash})", flush=True)
    for extension in ("apkg", "colpkg"):
        round_trip(Path(sys.argv[1]), extension)
