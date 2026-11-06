# Embedded metadata of data assets

STAC describes data from the outside. Most data formats also describe themselves: a Zarr store has `zarr.json`
documents, a netCDF file has dimensions, variables and attributes, a GeoTIFF has tags and GeoKeys. This document calls
that **embedded metadata** (Finnish *upotettu metatieto*, Swedish *inbäddade metadata*): metadata stored in the data
itself rather than in a STAC document. User interfaces name the concrete place ("Embedded metadata of the Zarr store")
rather than relying on the term alone.

## What the Observatory shows

In the STAC Browser's **Assets** tab, an asset whose data can carry embedded metadata (a Zarr store or its `zarr.json`
or `.zmetadata`, a netCDF file, a TIFF or COG) has two clearly separate parts:

1. **STAC asset fields**: the fields of the asset object in the STAC document, documented by STAC core and the
   declared extensions, as before.
2. **Embedded metadata of the … store/file**: read only on request (**Read embedded metadata**), shown in its own
   panel with the format, the URLs read, the conventions that apply and how each applies, and every node of the
   format (Zarr groups and arrays, netCDF groups and variables, the TIFF file and its images). Each node's fields are
   grouped by what documents them: the format, each convention, or nothing (**Undocumented**, with the known
   conventions that would document the field). Validation warnings are shown at their fields.

Where a field has a STAC counterpart, the panel compares the two: **Same in STAC**, **Differs from STAC** (the STAC
value is shown), **Related STAC field** (the same information in another form, for a person to compare) or **Not in
STAC**. The asset is compared with the asset object and the document holding it (an Item's properties and top-level
fields, or a Collection).

## Schemas: formats and conventions

The schemas are maintained in [stac-schema-explorer](https://github.com/hamk-uas/stac-schema-explorer) (see its README,
"Embedded metadata schemas"), which also shows where each field may go, and are copied into
`packages/data/src/schemas/embedded/` and `zarr-conventions/` by `schemas:generate`. They play the parts of STAC core
and extensions:

| STAC | Embedded metadata |
| --- | --- |
| STAC core | **Format schemas**: Zarr v3, Zarr v2, netCDF, TIFF |
| Extensions declared in `stac_extensions` | **Conventions**: Zarr conventions declared in `zarr_conventions` (`proj`, `spatial`, `multiscales`, `nz`, `cs`, `geolocation`, `ref`); CF, ACDD and NZ declared in the global `Conventions` attribute; UNC (uncertainty), GeoTIFF, GDAL, xarray and EOPF recognised from their keys |

Every schema validates one **node**: a Zarr `zarr.json` (or Zarr v2 `.zgroup`/`.zarray` with `.zattrs` as
`attributes`), a netCDF group or variable as `ncdump -h` would show it, or a TIFF file or image with named tags, decoded
GeoKeys and GDAL metadata. The schemas of Zarr core, netCDF, TIFF, CF, ACDD, UNC, GeoTIFF, GDAL, xarray and EOPF are
**unofficial**: those formats and conventions publish no JSON Schema, so stac-schema-explorer authors one and says so.

A convention recognised from its keys is checked against its latest version, unless an older version has keys of its
own in the registry: obsarray's UNC v0.1 files (`unc_comps`, `err_corr_1_form`) are checked against UNC v0.1.

Zarr conventions are identified by the UUID of their `zarr_conventions` entry, not by name or schema URL: the same
convention may be declared at a release tag or a commit, and with `spatial:` or `spatial` as its name. A declared
schema is validated as declared (fetched when the data context's schema hosts allow it); its fields are documented
by the bundled copy of the same convention. A declaration that does not match the constants of the schema it names
is reported as a validation warning.

`registry.json` lists formats and conventions and how each is declared or recognised; `crosswalk.json` lists the
correspondences with STAC fields (`same`, `converted` with a named conversion, or `related`).

## Readers

The netCDF and TIFF readers are stac-schema-explorer's, beside the format schemas that define the nodes they produce:
the module `stac-schema-explorer/readers` (TypeScript source) of the same submodule, which is a pnpm workspace package
of this repository. `@observatory/data` compiles it into `dist`; its `h5wasm`, `netcdfjs` and `geotiff` imports resolve
to the data package's copies, whose version ranges must stay aligned with the explorer's. The netCDF data loaders
(`loadNetCDF`, `openNetCDF`) decode attributes with the same `decodeAttributes`, so an empty attribute (netCDF-4 stores
it with an HDF5 null dataspace) is `[]`, or `""` for text, in both. Change the readers in stac-schema-explorer and take
them with a submodule pointer update; changes to their exported functions or node shapes are coordinated like changes
to `registry.json` and `crosswalk.json`. The Zarr reader (`embedded/zarr.ts`) is still Observatory's own.

## Reading cost

Only metadata is read, never data values:

- **Zarr**: the `zarr.json` of the asset (v3), or `.zmetadata` and the `.zgroup`/`.zarray`/`.zattrs` documents (v2).
  A group inside a store (EOPF assets point into their product) is read from the consolidated metadata at the
  enclosing `….zarr` store. Without consolidated metadata only the asset's own node is listed.
- **netCDF**: in the browser, a worker reads netCDF-4 files by HTTP range requests, fetching only the HDF5 metadata
  blocks; without range support, or for classic and gzip-compressed files (recognised by a `.gz` name or their first
  bytes), the file is downloaded up to 64 MiB.
- **TIFF**: the header and the image directories by range requests; long arrays such as tile offsets are summarised
  by their length and never fetched.

The format and convention schemas, the registry and the crosswalk load as separate chunks on first use, not with the
STAC Browser.

## API

```ts
import { embeddedReaderKind } from '@observatory/data';
import { compareWithSTAC, describeEmbeddedField, readEmbeddedMetadata } from '@observatory/data/embedded';
import { readNetCDFMetadataInWorker } from '@observatory/map-viewer/viewer/embedded-metadata';

if (embeddedReaderKind(asset)) {
  const metadata = await readEmbeddedMetadata(asset, { context, signal, readNetCDF: readNetCDFMetadataInWorker });
  for (const node of metadata.nodes) {
    const info = describeEmbeddedField(metadata, node, ['attributes', 'proj:code'], { schemas: context.schemas, locale });
    const matches = compareWithSTAC(metadata, node, { asset, document });
  }
}
```

`readEmbeddedMetadata` resolves the href with the data context, loads the schemas into `context.schemas` and returns
plain data: the format, the nodes, the conventions (`declaration`: `zarr_conventions`, `Conventions` or `detected`;
`known`; declared `version`; `schemaUri` validated against; `documentationUri` documented by), notes with
translatable codes and untranslated parameters, and validation warnings. `readNetCDFMetadata` in
`@observatory/data/ndarray` reads netCDF metadata on its own.

`describeEmbeddedField` attributes a field to the convention that owns it. As with STAC extensions, a convention whose
entries have a prefix (`proj:`, `spatial:`) owns only prefixed keys; its other keys are objects of other conventions
it adds to. The spatial schema documents `multiscales` only for its `spatial:shape` and `spatial:transform` in the
`layout` items, so `attributes.multiscales` is the multiscales convention's, and `spatial:shape` inside it spatial's,
whatever order the store declares them in.

## Dividing metadata between STAC and the data

Neither copy replaces the other: STAC is what search, browsing and dashboards read without opening data, embedded
metadata is what travels with the data and what data libraries (xarray, GDAL, netCDF tools) read. Recommendations:

- **Make the data self-describing.** Coordinates, CRS, units, fill values, standard names and dimension names belong
  in the data (CF and the Zarr `proj`/`spatial` conventions), because readers of the data depend on them.
- **Make STAC discoverable and complete for the uses it serves.** Titles, descriptions, licences, providers, extents
  and the variables of a datacube belong in STAC, including what an application needs before opening the data (the
  Projection and Datacube fields of the assets).
- **Duplicate deliberately, and keep the copies equal.** Information needed in both places (CRS, grid shape and
  transform, units, nodata, titles, licence statements) may be duplicated; derive one from the other when publishing,
  then check with the browser's comparison that the **same** fields agree. For **related** fields (an ACDD `summary`
  and a STAC description, CF UDUNITS units and STAC units) review that they do not contradict each other.
- **Declare conventions.** List CF and ACDD in `Conventions` and Zarr conventions in `zarr_conventions` with their
  UUIDs, so readers know which definitions apply; undeclared attributes are shown as undocumented.
- **Do not hide STAC-only information in the data** (or the reverse) when the other side has a field for it: what is
  only embedded is invisible to catalog search, and what is only in STAC is lost when the data are copied.
