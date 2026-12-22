# Third-party notices

## pptx-react-viewer

pptx-viewer
Copyright (c) 2025-present pptx-viewer contributors

This package is licensed under the Apache License 2.0. See the package LICENSE file for
details. Under Section 4(d) of that license, please preserve this NOTICE (or the
attribution it contains) in any derivative works you distribute.

This package bundles the following component under a different license:

  mtx-decompressor - MicroType Express (MTX) font decompressor
  License: Mozilla Public License 2.0 (MPL-2.0)
  Source:  https://github.com/ChristopherVR/pptx-viewer/tree/main/packages/mtx-decompressor
  Origin:  Ported from libeot (https://github.com/nicowilliams/libeot)
           by Brennan T. Vincent, licensed under MPL-2.0.

Under MPL-2.0, the source code of the mtx-decompressor component remains
available under the terms of the Mozilla Public License 2.0. The full text
of the MPL-2.0 can be found at: https://mozilla.org/MPL/2.0/

## @christophervr/xlsx-react-viewer and @e965/xlsx

`@christophervr/xlsx-react-viewer` and the SheetJS Community Edition package
`@e965/xlsx` are distributed under Apache-2.0. The xlsx React viewer includes
Apache-licensed OLE2 codec code used to read legacy `.xls` files; its shipped
NOTICE is reproduced below. License text is in
`THIRD_PARTY_LICENSES/xlsx-react-viewer-LICENSE.txt` and
`THIRD_PARTY_LICENSES/sheetjs-LICENSE.txt`.

The XLSB conversion path uses `@e965/xlsx` to read `.xlsb` and write `.xlsx`.
It converts to an editable sibling `.xlsx` and keeps the original file intact.

> The legacy Excel 97-2003 (.xls) reader reached through this package
> (ooxml-core/xlsx/load) inlines the shared OLE2 codecs adapted from
> ChristopherVR/pptx-viewer, Copyright ChristopherVR, licensed under the
> Apache License, Version 2.0. The Apache License text is included in LICENSE.

## @docx-editor.dev/fonts

The Word editor loads open licensed font assets from `@docx-editor.dev/fonts`.
The package's distributed font and asset licenses are copied into
`THIRD_PARTY_LICENSES/` so they remain available with this application. They
cover Apache-2.0, SIL Open Font License 1.1, GUST Font License, and LPPL 1.3c
assets as identified by the original package. No emoji font assets are loaded
by the workspace editor.

## @p10node/office-engine

`@p10node/office-engine` is distributed under the MIT License; its license text
is reproduced in `THIRD_PARTY_LICENSES/office-engine-LICENSE.txt`. The lazily
loaded adapter covers additional legacy Office and OpenDocument variants. It
keeps unsupported or view-only formats in the viewer's explicit read-only path
and saves editable converted documents alongside their originals.
