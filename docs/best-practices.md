# Observatory best practices

WORK IN PROGRESS

This document provides guidance for producers of Observatory ecosystem components.

It is neutral to matters related to ownership of Observatory ecosystem components and branding. However, the definitions of these can be used elsewhere for specifying ownership boundaries.

### Authorship and AI usage
**Note:** Written by humans, with minor human-reviewed and approved AI edits. AI agents should consult humans before editing.

### A note on standards and conventions used to define the Observatory best practices
**Note:** Wherever this document mentions the Climate and Forecast (CF) conventions, it refers to [CF conventions version 1.13](https://cfconventions.org/cf-conventions/release/v1.13.0/cf-conventions.html). Please note that if the CF conventions are updated, there will be discrepancies between the CF conventions and the Observatory best practices. The Observatory best practices may also be updated independently of the CF conventions, for example to reflect new best practices in the Observatory ecosystem.
Written by humans, with minor human-reviewed and approved AI edits. AI agents should consult humans before editing.

## Definitions

* 🔭 ***Observatory* - an individual brand under which one or more Observatory ecosystem components are published.** For example "Carbon Earth Observatory" is an Observatory brand under which an Observatory dashboard and a number of Observatory ecosystem data catalogs and Observatory ecosystem data products that they catalog are published. An Observatory dashboard can share the name with the Observatory (brand).
* 📊 ***Observatory dashboard* - a free and openly available data visualization, analysis, and dissemination platform that utilizes the Observatory technology stack.** The configuration of an Observatory dashboard defines which Observatory ecosystem and compatible external data catalogs and data products are included or can be included by the user, and which analysis methods are available. A dashboard may also contain general informative content as well as preset views to data.
* 📜 ***Observatory technology stack* - the open-source technical implementations, upcoming standards, best practices and other documentation maintained in the following source code repositories:**
   * [observatory](https://github.com/hamk-uas/observatory) - includes the reference ⚗️ Observatory lab implementation of an Observatory dashboard, TypeScript packages for STAC loading and browsing, data loading and analysis and other computation with them, and data visualization (see [API docs](https://hamk-uas.github.io/observatory/api/)). Also the home of this best practices document.
   * [observatory-stac-extension](https://github.com/sklvarjo/observatory-stac-extension) - Observatory STAC extension, a custom STAC extension for use in Observatory ecosystem data catalogs.
   * [stac-semantics](https://github.com/hamk-uas/stac-semantics) - Semantics STAC extension, a draft proposal STAC extension for communicating the meaning of data variables, in Observatory ecosystem data catalogs and other STACs.
   * [stac-schema-explorer](https://github.com/hamk-uas/stac-schema-explorer) - a design aid for planning the Observatory STAC extension, Semantics STAC extension, and other STAC extensions. Also provides standard STAC schemas with human-readable titles and descriptions for Observatory dashboards.
* 🌿 ***Observatory ecosystem* - an open ecosystem of parties that produce Observatory ecosystem components using the Observatory technology stack.** The parties may participate in co-development of the Observatory technology stack.

* 🔢 ***data* - either numerical or descriptive information.** It may be for example observations, classification, modeling results, quality information, event data, data derived from other data, or any combination of those.
* 🔗 ***data asset* - an individually addressable unit of stored data**, for example a Zarr store addressable via a `https://` URL.
* 📦 ***data product* - a collection of data that has been given a single identity, and associated metadata.** Consists of data in data assets and metadata embedded in the data assets or contained in a data catalog. A piece of metadata carries information about the data asset or the whole data product. It may describe what the data is, what its structure and format are, what the rights related to it are, when and how it was produced, among other things.
* 📚 ***data catalog* - a list or a hierarchical arrangement of metadata records** with links to data products or their assets. Typically a public SpatioTemporal Asset Catalog (STAC). External metadata repositories for research datasets, for example Metax, are considered data catalogs.

🧩 ***Observatory ecosystem component*  - A component produced for use in the Observatory ecosystem.** Components other than the Observatory technology stack should follow its upcoming standards and best practices. It may be one of:
  * 📊 Observatory dashboard. (Possible roles, see below: 🏭🏠)
  * 📜 Observatory technology stack. (Possible roles, see below: 🏭🏠)
  * 📦 ***Observatory ecosystem data product*.** Can be original data, derived data, or external data mirrored as-is. Should be freely accessible and published under an open license and included in at least one Observatory ecosystem data catalog. The license should not restrict use of the data to just Observatory dashboards. These license requirements do not take precedence over conflicting original licenses of derived data and mirrors of external data. (Possible roles, see below: 🏭⏳🏠)
  * 📚 ***Observatory ecosystem data catalog*.** Should be a STAC. Typically made available through at least one Observatory dashboard. Observatory ecosystem data catalogs should be freely accessible and published under an open license. (Possible roles, see below: 🏭⏳🏠)
  * 🔀 ***Observatory ecosystem data pipeline* - a system that creates one or more Observatory ecosystem data products and their metadata in one or more Observatory ecosystem data catalogs, by producing it or by processing input data.** Information about the scientific methodology used should be made publicly available, preferably also as a source code release. Input data may be Observatory ecosystem data products or external data. Mirroring extenal data in original or modified form both count as its processing. (Possible roles, see below: 🏭🏠)

When a component is not an Observatory ecosystem component, it is considered ***external***.

A party (for example an organization, a research group or a role within an organization, or an individual person) may have one or more roles related to Observatory ecosystem or external components:

* 🏭 ***producer***, for example an Observatory ecosystem data catalog producer.
* ⏳ ***processor***, for example an Observatory ecosystem data product and data catalog processor. A processor may change a data related component or combine multiple such components trivially, which does not warrant the title of a producer for that component.
* 🏠 ***host***, for example Observatory dashboard host.

## Observatory ecosystem data catalog

This section gives recommendations on the structure, format, and contents of data catalogs, concentrating on generic metadata including:
* Titles
* Descriptions
* Date and time
* Roles
* Literature references
* Contact information

An Observatory ecosystem data catalog should be a STAC containing links to assets.

TODO: add recommendations on STAC and its generic metadata.

### Assets in object storage

Amazon S3, Azure Blob storage, and Google Cloud Storage (GCS) are object storage services that have the capability to serve objects (files) directly and without authentication over plain HTTPS. However, from the perspective of storing multi-file assets such as Zarrs, there is the problem that the object storage services do not provide a single standardized mechanism for listing objects using HTTPS. The client must know which kind of object storage it is, so a plain HTTPS address is not enough information. There is the Storage Extension for STAC which together with Alternate Assets Extension for STAC support storing metadata for object storage access alongside the main plain HTTPS access. This hybrid approach is the recommended approach. For the plain HTTPS access, it has to be indicated in the STAC metadata which asset files exist, or alternatively an asset file linked to from the STAC must contain metadata with references to the other associated asset files, for example using Zarr consolidated metadata.

Example STAC Item (For brevity, only some other fields outside Storage and Alternate Assets related fields are included):

```json
{
  "stac_extensions": [  // STAC core field. Used STAC extensions
    "https://stac-extensions.github.io/zarr/v1.1.0/schema.json",  // Zarr Extension
    "https://stac-extensions.github.io/alternate-assets/v1.1.0/schema.json",  // Alternate Assets Extension
    "https://stac-extensions.github.io/storage/v2.0.0/schema.json" // Storage Extension 
  ],
  "properties": {
    "storage:schemes": {  // Storage Extension field. Storage schemes used by assets (and links not included in this example)
      "FMI-S3": {  // The storage name from which the data can be obtained
        "type": "custom-s3",  // Platforme. "aws-s3", "custom-s3", and "ms-azure" have best practices defined by Storage Extension
        "platform": "https://{bucket}.lake.fmi.fi",  // URL template. Resolves to for example https://arctic-tropomi-ch4-l3.lake.fmi.fi/arctic_tropomi_ch4_l3_2020.zarr/zarr.json
        "bucket": "arctic-tropomi-ch4-l3"  // Bucket name, as needed by the "platform" URL template
      }
    }
  },
  "assets": {
    "data": {
      "href": "https://arctic-tropomi-ch4-l3.lake.fmi.fi/arctic_tropomi_ch4_l3_2020.zarr/",  // STAC core field. Plain HTTPS URL to data (Zarr specific: does not include "zarr.json" at the end)
      "type": "application/vnd.zarr; version=3",  // STAC core field. Indicates a Zarr v3 asset
      "zarr:consolidated": true,  // Zarr Extension field. Indicates that the root group contains consolidated metadata. Enables array discovery from Zarr root group without relying on non-standard plain HTTPS file index listing mechanisms.
      "storage:refs": ["FMI-S3"],  // Storage Extension field. Identifies the 
      "alternate": {
        "s3": {
          "href": "s3://my-allas-bucket/arctic_tropomi_ch4_l3_2021.zarr/",
          "storage:refs": ["FMI-S3"]
        }
      }
    }
  }
}
```

## Observatory ecosystem data products and related metadata

This section gives exampels of various data and gives for each recommendations on:
* Data numerical type and layout
* Data asset packaging, format and format parameters
* STAC and asset-embedded metadata

Observatory ecosystem data catalogs should be STACs harmonized for interoperability within the ecosystem and to benefit direct use by data users. This section gives guidance and examples on how to accomplish the harmonization for different types of data.

If best practices are not followed, STAC metadata may be insufficient or incompatible. In such cases, automatic fixes may be done on-the-fly in any Observatory dashboard, which does not guarantee that the STAC works elsewhere. To motivate Observatory ecosystem data catalog producer to fix such incompatibilities, a clear warning message should be shown to the user. Observatory dashboard producers should not suppress such warnings except temporarily, for example during a "forward-looking" live demonstration.

**Asset-embedded or STAC metadata or both?** - At this phase of writing this best practices, we are unsure how to ensure that metadata embedded in a data asset matches the STAC metadata associated with the asset, to prevent the situation that a data user sees conflicting metadata and is unsure which one to believe. This could be resolved by there being a standard single source of truth, one of: metadata embedded in the data asset (when the format supports extensive metadata), explicit STAC metadata embedded in the data asset, or metadata in a STAC provided with the data asset. Or there could be a standard on how a data pipeline must update both the STAC and the embedded metadata, whenever updating metadata. Or, we could eliminate duplicate metadata either in the data asset or in the STAC. We postpone the decision until we have investigated what metadata is needed where for interoperability with existing implementations and standards. We must also weigh other possible reasons such as keeping embedded metadata in data assets so that the two are less likely to be separated.

### Units

This section gives overall guidance on the choice of units (a primary concern), which together with additional numerical scale and offset metadata (a secondary concern) also affects the scale of numerical values in the data. To see how to define the unit in metadata, see the [CF conventions subsection](#cf) below.

Prefer units that support scientific reuse.

Any data variable that can be converted to a CF *standard name* should be converted (TODO: clarify, converting quantities, units or renaming only, include discussion on roles and responsibilities. producer has authority to make decisions, processor might need to avoid making undue changes due to lossy processes or licensing), and the resulting unit should be constructed (as advised in the [CF conventions subsection](#cf) below) and should only differ by a scale factor or SI prefix from the canonical unit of the CF standard name, with the exception of the affine temperature unit degrees Celsius. (TODO: consider cell_methods altering dimensionality, e.g. variance being squared, or just alternate units e.g. litre vs. m3) This way, the resulting variable will have a unit that can be converted to the CF canonical unit by automated "unit arithmetic", guaranteeing that further automated conversions to canonical or other units are possible.

If a data variable cannot be converted to a CF standard name, a matching term definition should be identified in another shared vocabulary. If no matching term exists, publish a shared vocabulary with the definition. Define also the canonical unit. The metadata conventions (see the [CF conventions subsection](#cf)) impose some restrictions on which units can be used. See the [semantics subsection](#semantics) on how to cite the definition and how to create and publish the shared terminology. (TODO: missing subsection.)

Data visualizations may use arbitrary units with custom conversions from data product units. TODO: clarify how semantic metadata associated with the variable may be used by a data visualization to choose the unit.

### Numeric type (dtype)

For data mirrored by an Observatory data product processor, it is recommended to keep the original data type if it is one of: bool, int8, int16, int32, int64, uint8, uint16, uint32, uint64, float16, float32, float64. Support for complex data types Complex64 and Complex128 can be implemented if there is demand.

For very large data we recommend to use a data type that has quantization error of similar level to the native error in the data. This 
* float16 whenever the native error in the data is larger than the maximum quantization error of 0.05% valid for float16 values with absolute value between $2^{-14}$ and $2^{16}$. The CF conventions further allow to specify `scale_factor` and `add_offset` in metadata embedded in data assets or their arrays (explained in detail later). These should be used with float16 when the unit or bias of the data is such that float16 degrades accuracy. 

### Gridded rasters

We follow EOPF's example and recommend Zarr v3 as the primary data asset format for satellite rasters. It offers better performance than Zarr v2, including offering sharding that we (might) use. Our recommendations follow the following standards or proposals:

* GeoZarr (core and additional) conventions

The following sections detail our general and convention-specific Zarr v3 recommendations for gridded rasters.

#### Chunk size and sharding

Data in each Zarr array is stored in *chunks* that contain compressed data over a rectangular slice. The slices are multi-dimensional for multi-dimensional data. Chunks may further be collected in *shards* containing multiple chunks each. With sharding enabled, the files stored are the shards. Otherwise the files stored are the chunks. Chunks in a shard can be read individually using range read requests. The chunk locations within a shard can be read from the *shard index*, the location of which should be configured to be the start of each shard to enable reading the shard index with a single byte range read request even from storages that do not support negative values in the byte ranges for reading from the end of the file. This saves an extra request otherwise needed to obtain the file length for such storages, for example for Azure blob storage. If a chunk/shard file doesn't exist in the storage, this should usually be configured (fill value) to imply nodata for the whole chunk/shard, which is useful for sparse yet clustered data and for incremental writing of data.

We recommend use-case specific performance testing to inform the choice of the chunk and shard shapes. The main use cases are:

* **Viewing spatial rasters as individual time snapshots** benefits from a time chunk size of `1` and spatial chunk sizes that correspond to the users screen size when viewing the data.

** **In-browser spatial aggregation computation** of region-of-interest (ROI) specific time series with singleton spatial dimensions squeezed -- Unlike time snapshot viewing, for which a time chunk size of 1 is the most efficient one, the ROI spatial aggregation time series computation will likely benefit from a large time chunk or shard size. Increasing the time shard size can reduce the number of individual read requests as long as the Zarr library used is able to combine range requests to read chunks that are stored consecutively in the shard. With combined chunk reads available, increasing the chunk size is only useful for this use case if the data is better compressible as a time series rather than as individual time snapshots. Data sparsity and clustering may have an effect on what the optimal chunking and sharding choice is for this use case. Each empty chunk will consume 16 bytes in the shard index.

TODO: this section is not finished.

Ready-made time or spatially aggregated versions of the data can be provided using the multiscales convention (see later). The use case of in-browser computation of region-of-interest spatially aggregated time series can benefit from this if the multiscales resampling method matches the spatial aggregation method or provides usable intermediate results (for example, sums for calculating averages by dividing by the number of samples).

TODO: Add ready-to-use benchmarking scripts / functionality to observatory repo and/or Observatory Lab.

#### Zarr v3 core specification

The [Zarr v3 core specification](https://github.com/zarr-developers/zarr-specs/blob/main/docs/v3/core/index.rst) should be followed.

Some of the metadata is optional in the core specification but is always needed for spatial rasters. Example use of the "optional but necessary" array metadata:

TODO: Finish this JSON.
```json
{
  "zarr_format": 3,
  "node_type": "array",
  "shape": [365, 71, 800, 7200],
  "data_type": "float16",
  "chunk_grid": {
    "name": "regular",
    "configuration": {
      "chunk_shape": [
        1,
        71,
        512,
        512
      ]
    }
  },
  "chunk_key_encoding": {
    "name": "default",
    "configuration": {
      "separator": "/"
    }
  },
  "fill_value": "NaN",
  "codecs": [
    {
      "name": "bytes",
      "configuration": {
        "endian": "little"
      }
    },
    {
      "name": "blosc",
      "configuration": {
        "cname": "zstd",
        "clevel": 3,
        "shuffle": "noshuffle",
        "typesize": 1,
        "blocksize": 0
      }
    }
  ]
  "dimension_names": [
    "time",
    "altitude",
    "latitude",
    "longitude"
  ],
}
```

Many of these fields are automatically generated by the library that creates the Zarr, but depend on the option choices.

We recommend `"BLOSC"` with options `cname="zstd"` and `clevel=3`, because based on literature it would give (with `shuffle="shuffle"`) a good compression ratio, moderately fast compression, and fast decompression ([Walker et al. 2023](https://pmc.ncbi.nlm.nih.gov/articles/PMC9900847/)). However, based on our own testing we recommend Blosc option `shuffle="noshuffle"`. Blosc with zstd is in the [Zarr v3 specification](https://zarr-specs.readthedocs.io/en/latest/v3/codecs/blosc/index.html) and is widely available but might not be the optimal method for natural spatial and time series data. Currently (2026-11-09) there is no perfect choice for data that may contain NaNs, for example TROPOMI data. Zarr's `"Delta"` filter, which acts as simple fixed linear prediction, is not reversible with NaNs. The linear prediction based [`"PCodec"`](https://arxiv.org/abs/2502.06112) is not optimized for multi-dimensional data. The discrete-cosine-like block transform based ([`"ZPFY"`](https://zfp.readthedocs.io/en/develop/algorithm.html#algorithm)) is able to handle NaNs in reversible (that is, lossless) mode. However, in our benchmarking with NaN-rich data (we don't know how the situation is with other data), ZFPY reversible compressed size was very large, ruling out its use here. For benchmarking results refer to [hamk-uas/cards-zarr-optim](https://github.com/hamk-uas/cards-zarr-optim).

We have benchmarked with year 2024 TROPOMI CH4 data some of the considered formats. Of general-purpose codecs and their settings, We benchmarked the codec with different `"shuffle"` options in combination with different chunk sizes, `[1, 512, 512]` and `[16, 128, 128]` with (time, y, x) dimensions.

```Python
codec = BloscCodec(cname='zstd', clevel=3, shuffle='shuffle')
```

`"dimension_names"` lists the axis names in the native order in the array data. Some of these names will be referred to by "spatial:dimensions" (see later). TODO: Add here other uses as encountered.

`"fill_value"` is what a Zarr reader will fill a missing chunk with. For float data you can use NaNs with `"fill_value": "NaN"`. Notice that then in the STAC you should correspondingly use `"nodata": "nan"` to indicate that NaNs in the data are understood as missing data. For integer data types only numeric values are available, but a value such as -9999 can be used.


#### Climate and Forecast (CF) conventions

[CF](https://github.com/zarr-conventions/CF) is a set of conventions for Zarr that aim to align with the same-name [Climate and Forecast Metadata conventions](https://cfconventions.org/) (CF), and expands on the conventions originally developed for NetCDF files to ensure compatibility and interoperability of climate and forecast data in Zarr format. 

The [CF community](https://cfconventions.org/governance.html) has active discussions on how to make the conventions more compatible with different data formats and use cases, and also organizes workshops. The following slidesets from the [latest CF Conventions Community Workshop in September 2026](https://cfconventions.org/Meetings/2026-Workshop.html) have informed and provided examples for the best practices presented in this document:
* Lars Bärring: [Units of measure in CF and elsewhere](https://drive.google.com/file/d/1ILaYk1GgUg5bGVFJsn_IswHDKRHMA1Lz/view?usp=sharing)
* Patrick Van Laake: [CF‐on‐Zarr: from principles to zarr.json](https://drive.google.com/file/d/1GlgLpqW6xHJOP1a9i3SDF_R_RRgGriOk/view?usp=sharing)
* Sam Hunt, Pieter de Vis, Owen Embury, and David Hassell: [Uncertainty metadata in CF](https://drive.google.com/file/d/14zo79oCV7hamEnDoVZQK0TDIwwU79c21/view?usp=sharing)

We recommend adopting the following naming and unit conventions to ensure compatibility with the CF conventions:

Units may be paired with SI prefixes. The prefixes must be attached to the unit symbol without a space. Multiple prefixes may appear in a compound unit but unless denoting ratios such as `mg kg-1` or due to some other specific semantic reason, prefixes should not be used redundantly.
* The only unit of time that can be prefixed is `s`.
* The prefix micro should be denoted with `u` like in `umol`.
* The SI base unit for mass is the prefixed `kg`. It should be used where practical, but the list above contains `g` to explicitly denote support for its use with other prefixes such as `mg`.
* The logarithmic units `dB` and `dBZ` are not treated as having the SI-prefix `d`, but are singular symbols and do not support further prefixing. Computations involving these units also only have limited support.
* Degree-based units cannot be prefixed.

* Use only ASCII characters.
* Use Observatory technology stack supported symbols that are CF-compliant canonical units or a from a subset of what UDUNITS-2 recognizes: (TODO implement support) 
* 
 #### General:
 * `A` -- ampere (current)
 * `Bq` -- becquerel (radioactivity)
 * `cd` -- candela (luminous intensity)
 * `bar` -- bar (pressure)
 * `degree_C` -- degrees Celsius (thermodynamic temperature). Aliases accepted: `celsius`, `degC`, `deg_C`, `degreeC`, `°C`.
 * `Hz` -- hertz (frequency)
 * `J` -- joule (energy)
 * `K` -- kelvin (thermodynamic temperature)
 * `g` -- gram (mass)
 * `mol` -- mole (amount of substance)
 * `N` -- newton (force)
 * `Pa` -- pascal (pressure)
 * `S` -- siemens (electrical conductance)
 * `W` -- watt (power)
 #### Length, area, or volume:
 * `m` -- meter (length)
 * `L` -- litre or liter (volume). Volumes based on `m3` are recommended. Aliases accepted: `l`
 #### Time:
 * `s` -- second
 * `min` -- minute = 60 seconds
 * `h` -- hour = 60 minutes
 * `day` -- day = 24 hours. Aliases accepted: `days`
 * `common_year` -- 365 days (fixed years without leap days) Aliases accepted: `common_years`
 * `Julian_year` -- 365.25 days (fixed years with leap days) Aliases accepted: `Julian_years`
 * `Gregorian_year` -- 365.2425 days (long term average length of the calendar year) Aliases accepted: `Gregorian_years`
 * for treatment of calendar periods (days, months and years), see the below section "Time"
 #### Scales and angles:
 * `degree` -- degree (angle). Aliases accepted: `degrees`, `°`, `angular_degree`, `arc_degree`, `arcdeg`
 * `rad` -- radian (angle)
 * `sr` -- steradian (solid angle)
 #### Latitudes and longitudes:
 *  `degree_east` - degrees for use with longitude. Aliases accepted: `degrees_east`, `degree_E`, `degreeE`, `degreesE`
 *  `degree_north` - degrees for use with latitude. Aliases accepted: `degrees_north`, `degree_N`, `degreeN`, `degreesN`
 #### Logarithmic:
 * `dB` -- decibel (ratio)
 * `dBZ` -- decibel of radar reflectivity factor (ratio)

 #### SI prefixes:
 | Prefix | Symbol | Factor |
|--------|--------|--------|
| quetta  | Q  | 10^30  |
| ronna   | R  | 10^27  |
| yotta   | Y  | 10^24  |
| zetta   | Z  | 10^21  |
| exa     | E  | 10^18  |
| peta    | P  | 10^15  |
| tera    | T  | 10^12  |
| giga    | G  | 10^9   |
| mega    | M  | 10^6   |
| kilo    | k  | 10^3   |
| hecto   | h  | 10^2   |
| deca    | da | 10^1   |
| deci    | d  | 10^-1  |
| centi   | c  | 10^-2  |
| milli   | m  | 10^-3  |
| micro   | u  | 10^-6  |
| nano    | n  | 10^-9  |
| pico    | p  | 10^-12 |
| femto   | f  | 10^-15 |
| atto    | a  | 10^-18 |
| zepto   | z  | 10^-21 |
| yocto   | y  | 10^-24 |
| ronto   | r  | 10^-27 |
| quecto  | q  | 10^-30 |

* Prefixes should not be used with degrees Celsius. Whether temperature fields describe absolute values or differences can be further indicated via the `units_metadata` field.
* Use space (` `) for multiplication. Do not use `*`, `.`, or `·` for multiplication.
* Use bare integer exponents as in `m2 s-2 K-1`. Do not use `/` for division, `^` or `**` for exponentiation, or `+` to indicate positive powers.
* Write scale factors in units as plain numbers (for example `1`, `0.001`, or `1000`) or in scientific notation (`1e-6`), or using special symbols `%`, `ppm` or `ppb` for percentage ($\frac{1}{100}$), parts per million ($\frac{1}{{10}^6}$) or parts per billion ($\frac{1}{{10}^9}$). These can only appear alone and cannot be prefixed.
* `ppmv` or `ppbv` may be used as units for volume ratios only if the quantity does not have a cf:standard_name. These may not be prefixed.
* Parentheses can be used when purposeful. For example, the CF-compliant canonical unit of spectral radiance is `W m-2 sr-1 (m-1)-1`.
* For dimensionless quantities such as ratios of units we recommend to use a lone scale factor such as `1` for which an empty string is accepted as an alias. A pure scale factor can also be written as a ratio of units where the base unit cancels, for example `mg kg-1` for `1e-6`.
* For a categorical variable, leave out the field that would define the unit.

TODO: temperature relative/absolute field, use of scale_factor and add_offset?

TODO: How to handle ancillary data, for example `"standard_name": "cell_area"`.

TODO: CF-compliant coordinate variables.

TODO: examples. 

### Time (unfinished section)

#### Time TODO

* policy and code implementation for leap seconds when aligning standard/proleptic_gregorian with utc or tai
* code implementation for leap days when aligning standard and proleptic_gregorian pre 1582 (unambiguous policy comes from calendar standards)
* code implementation for leap seconds when aligning tai and utc (unambiguous policy comes from leap second introduction schedule), tai is converted to other calendars via utc
* policy and code implementation for leap days when aligning 360/365/366 calendars with standard/proleptic_gregorian
* UTC and TAI are unambiguously and losslessly alignable via a conversion formula. The same goes for all combinations of Julian, proleptic Gregorian and standard, because all of these definitions and sync epochs come from explicit standards. However, the other types of conversions are not because they require either a synchronization epoch to be decided or they contain built-in losses. These cases are:
1. Conversion between UTC and standard/proleptic_gregorian. This comes with two sub-cases:
2. Conversion between 360/365/366 calendars and standard/proleptic_gregorian. These could be treated as fully equivalent algorithmically to case 1, or they could be instead treated more like TAI vs. UTC, where information is preserved but there is a growing alignment discrepancy eminating from some arbitrarily chosen sync epoch. This is probably semantically wrong though unless the producers specifically intended this interpretation, so they should probably just be computed like 1a and 1b.
* Incorporate temporal support (time:mean, time:sum, time:maximum etc.) and cf:cell_methods
* Investigate relevance of RFC 3339: a standard for timestamps based on ISO-8601, https://www.rfc-editor.org/info/rfc3339/
* create a table of fields with clear categories (required, preferred, accepted legacy etc.)
* Do not use calendar year as a unit in e.g. annual bar graphs
* recurring calendar periods (daily, monthly, annual etc.)

#### Terms and definitions

* UTC is the international reference time scale maintained by the BIPM using measurements from atomic clocks around the world. It is derived from International Atomic Time (TAI). TAI provides the baseline physical time scale and progresses at the same rate as UTC between leap-second adjustments. UTC differs from TAI by an integer number of seconds.
* We distinguish four temporal concepts/quantities:
    1. duration -- a fixed amount of elapsed time, measured in ordinary units of time as listed above, such as `s`
    2. instant -- a position on a timeline, represented using a datetime or a numeric time coordinate relative to a reference datetime
    3. interval -- a period delimited by start and end instants
    4. calendar period -- represented by ISO-8601 duration strings (e.g. `P1M`)
* A specific point in time (datetime) needs to be anchored to a calendar. Below is a condensed overview of the most important calendars specified by the CF conventions. For the full definitions, see the [CF metadata conventions for calendar information](https://cfconventions.org/cf-conventions/cf-conventions.html#calendar).
    * `standard` The Gregorian—​Julian calendar as defined by UDUNITS and default calendar when no calendar is specified. Uses a Julian calendar before 1582-10-05 and the Gregorian calendar after 1582-10-15, maintaining equivalence to historical dates. Datetimes after 1972-01-01 are UTC, but leap seconds are ignored in a non-surjective fashion, which causes this calendar to be non-isometric (distance preserving) such that `dt =/= t2 - t1` iff a leap second occured between `t1` and `t2`.
    * `proleptic_gregorian` A calendar with the Gregorian rule for leap years, extended to dates before 1582-10-15. All dates consistent with these rules are allowed, both before and after 1582-10-15. The CF conventions are ambiguous on whether the leap second interval nonlinearity from `standard` applies to this calendar, but in practice many software libraries implement it this way. Due to this, we also define `proleptic_gregorian` as exactly equal to `standard` for datetimes after 1582-10-15.
    * `julian` Follows the Julian rule for leap years. Should not be used for modern data.
    * `utc` follows the international reference time scale. Like standard, but explicitly includes leap seconds by allowing the value of seconds in datetime strings to be `60`. Only allowed for datetimes between 1972-01-01 and current time. Note that leap seconds will stop being added to `utc` in May 2027.
    * `tai` follows the international atomic time. Only allowed for datetimes after 1958-01-01. The difference between the two datetimes (`tai` minus `utc`) for a given instant of time is 10 seconds plus the net number of leap seconds introduced since the instant with the datetime 1972-01-01 00:00:10 in the `tai` calendar, when the current definition of UTC came into force. Time zone offsets are not permitted in this calendar.
    * `noleap` or `365_day` A model calendar with no leap years, i.e., all years are 365 days long.
    * `all_leap` or `366_day` A model calendar in which every year is a leap year, i.e., all years are 366 days long.
    * `360_day` A model calendar in which all years are 360 days, and divided into 30 day months.
* ISO-8601 Durations are expressed using the following format, where (n) is replaced by the value for each of the date and time elements that follow the (n):
    `P(n)Y(n)M(n)DT(n)H(n)M(n)S`
Note that durations including years, months or days in this notation are calendar periods of irregular length that depend on the choice of calendar. To avoid ambiguity stemming from this, expressions using this format are referred to as "calendar periods" while "duration" is reserved for the physical quantity of time, e.g. `1 ms` or `5 gregorian_years`. [ISO 8601 durations](https://docs.digi.com/resources/documentation/digidocs/90001488-13/reference/r_iso_8601_duration_format.htm)
* Note that reference to UTC in this document, e.g. in the context of time zone offsets or lack of offset as specified by `Z` in datetime strings, doesn't mean the use of the CF-specified `utc` calendar. Time zone offsets and ISO-8601 formatting are used with all calendars.

#### Conversions

* `utc` and `tai` can be converted losslessly due to the exact definitions being standardized. The same is true for the family of `standard`, `proleptic_gregorian` and `julian`.
* The non-surjectivity of `standard` leads to two different kinds of leap second discrepancies depending on what kind of conversion is done.
1. If we convert an interval of two timestamps in `standard` to two timestamps in `utc`, alignment is preserved but the intervals durations will disagree by the number of leap seconds that occured in the interval. The same is true for conversions in the other direction, except that conversion from a leap second timestamp with seconds at 60 is an undefined operation. An example of this is below, with `tai` provided for reference. In this example, each row represents the same physical instant. The datetime representation varies by calendar. Timestamps are real and accurate for the introduction of the most recent UTC leap second on 2016-12-31.

| Physical second          | `utc`    | `standard`        | `tai`    |
|-------------------------:|----------|-------------------|----------|
| 0                        | 23:59:58 | 23:59:58          | 00:00:34 |
| 1                        | 23:59:59 | 23:59:59          | 00:00:35 |
| 2                        | 23:59:60 | Not representable | 00:00:36 |
| 3                        | 00:00:00 | 00:00:00          | 00:00:37 |
| 4                        | 00:00:01 | 00:00:01          | 00:00:38 |

2. If we instead convert a time sequence whose first entry is anchored by a reference timestamp, the intervals will be exactly preserved but timestamps will get misaligned at each introduction of a leap second. In this example, each row represents the same numerical offset from a reference datetime that is interpreted to be in the same calendar as each column. The resulting physical instants are not the same.

| s since 2016-12-31 23:59:58 | `utc`    | `standard` | `tai`    |
|---------------:|----------|------------|----------|
| 0              | 23:59:58 | 23:59:58   | 23:59:58 |
| 1              | 23:59:59 | 23:59:59   | 23:59:59 |
| 2              | 23:59:60 | 00:00:00   | 00:00:00 |
| 3              | 00:00:00 | 00:00:01   | 00:00:01 |
| 4              | 00:00:01 | 00:00:02   | 00:00:02 |

* TODO: conversion policy between `365_day`, `366_day`, `360_day` and `standard`. Naive option: map exactly, with extra leap days getting erased in the case of `366_day`

#### Metadata recommendations

* UDUNITS defines a year to be exactly 365.242198781 days (the interval between 2 successive passages of the sun through vernal equinox). It is not a calendar year. UDUNITS defines a month to be exactly year/12, which is not a calendar month. To avoid ambiguity stemming from this, the unit `year` is not supported and metadata must specify between the UDUNITS-specified `common_year`, `Julian_year` and `Gregorian_year`. For the same reason, `month` is also not a supported unit of time. Using any of `common_year`, `Julian_year` and `Gregorian_year` is not permitted in reference time strings.
* Standalone datetimes are written as ISO 8601/RFC 3339 datetime strings, formatted as `YYYY-MM-DDTHH:MM:SSZ`, where `T` and `Z` are literals. Fractional seconds may be written as `YYYY-MM-DDTHH:MM:SS.SSSZ`. Date-only strings formatted as `YYYY-MM-DD` may be used only cases where the applicable field explicitly allows them.
* The validity of a datetime string depends on the calendar in addition to the formatting. For example, `2001-02-30` is valid in the `360_day` calendar but no other. Leap second valued datetimes such as `2016-12-31T23:59:60Z` are valid in the `utc` calendar only. TODO: policy on calendar-incompatible datetimes
* Intervals between two datetimes should be written using the CF fields as shown below. In this example (illustrative), `time` is the midpoint of the interval and `time_bnds` is the start and end of the interval. In this notation `time` may be the start, midpoint or end of the interval by convention and thus be uninformative, but it may also carry information such as the duration of when the maximum occurred when the data represents the maximum value within the bounds. [CF conventions FAQ](https://cfconventions.org/faq.html#if-a-variables-time-is-a-time-range-what-should-be-used-for-its-time-coordinate): "When there is no basis for setting the time to a particular point in the interval, the majority of posters seem to favor the midpoint." The following example listing is conceptual, and may confuse data and metadata. TODO: fix/clarify.
```json
{
  "time": {
    "values": [15.5],
    "attributes": {
      "standard_name": "time",
      "units": "days since 2026-01-01 00:00:00Z",
      "calendar": "standard",
      "bounds": "time_bnds"
    }
  },
  "time_bnds": {
    "values": [[0, 31]]
  },
  "temperature": {
    "attributes": {
      "cell_methods": "time: mean"
    }
  }
}
```
* An alternative way to express the interval of an entire dataset is by using STAC core fields only, as shown in the example below. This is useful for discovery but doesn't specify the interval of individual measurements. 
```json
{
  "datetime": null,
  "start_datetime": "2026-01-01T00:00:00Z",
  "end_datetime": "2026-02-01T00:00:00Z"
}
```
* Durations are naive and calendar-agnostic. Time coordinates require time zone and calendar information to be interpreted, but these can be omitted, in which case no time zone offset and the `standard` calendar are assumed. Recommendations follow [CF metadata conventions](https://cfconventions.org/cf-conventions/release/v1.13.0/cf-conventions.html#calendar)
    * data product producer: use `standard` calendar for observations and `proleptic_gregorian` for model-derived data, except when leap seconds specifically need to be taken into account explicitly, in which `utc` can be used.
    * data product processor: assume unlabelled data uses `standard` calendar unless 60-valued leap second timestamps are present or some other specific reason (such as the prevailing use of a specific calendar in a particular domain) suggests the use of a different calendar.
* Reference time is a string composed of a time unit adhering to the definitions outlined above (e.g. `ms` or `h`), the string literal `since`, and a custom datetime string. The datetime string differs from the standalone ISO-8601 in that the date and time are separated by a space instead of `T`, for example `ms since 2000-01-01 00:00:00Z`. The omission of leading zeros and the trailing `Z` in these custom datetimes, e.g. `1990-1-1 0:0:0`, is also supported for legacy datasets. The time unit may also be one of the natural language aliases `seconds`, `minutes`, `hours` or `days`, e.g. `seconds since 2000-01-01 00:00:00Z` for compatibility reasons, but this is not recommended. For `seconds`, the natural language alias may also include the full form of a prefix, e.g. `milliseconds`.
* Time zone offsets are appended to datetimes by replacing the final `Z` with the signed offset `+HH:MM` or `-HH:MM`, such as `2000-01-01T00:00:00+02:00` for UTC+2. UTC is assumed when this is omitted. Metadata should use datetimes and reference time strings without a time zone offset except where particular grounds call for it. Datetimes expressed in the data assets using a time zone offset does not necessarily constitute such a reason on its own.
* Terms like `daily`, `monthly`, `annual` or `yearly` may be used informally to refer to calendar-based aggregations e.g. in dataset naming or description fields, and does not imply a fixed duration or exact correspondence to any unit.
* By default, the STAC metadata standard assumes the use of a Gregorian calendar while in the CF conventions a calendar can be specified with an argument. Furthermore, STAC ``start_datetime`` and ``end_datetime`` are inclusive instead of half open. Due to these slight differences, STAC core fields should only be used for discovery, and the authoritative exact time information is the CF time information or embedded metadata. TODO: double-check the CF conventions half-open claim
* The `proleptic_gregorian` calendar extends the Gregorian calendar backward beyond its introduction, creating a consistent dating system. The `standard` calendar uses Gregorian until its introduction in 1582-10-15, and Julian calendar for earlier dates, preserving compatibility with historical dates. STAC fields that do not have a calendar parameter state Gregorian calendar, which is equivalent to the `proleptic_gregorian` calendar as defined by the CF conventions. All of these are equivalent from 1582-10-15 onwards and as such for most modern data, the choice does not matter. The CF conventions recommend `standard` for observations and `proleptic_gregorian` for model-derived data. `utc` should only be used for data that requires leap-second accuracy due to its limited software support.
* All of the previously mentioned calendars ignore leap seconds and any datetime with seconds equal to or greater than 60 is considered invalid. Real-world datasets with UTC datetimes that require accuracy down to the second should use the leap-second aware `utc` calendar. This has various implications, see [Appendix M of the CF conventions](https://cfconventions.org/cf-conventions/cf-conventions.html#appendix-leap-seconds) for more detail.
* Recurring calendar periods such as "first of month" are not supported by CF without an exhaustive list of time coordinates, but are supported as a shorthand by the datacube extension. Below is an illustrative example of a dataset with monthly values. The `values` array can be omitted to keep metadata compact, in which case the values can inferred from `step`. In this case, `P1M` means calendar month (irregular length). ISO-8601-compliant durations are supported in this field. In cases of missing steps or an irregular sequence this pattern should not be used, and a complete time coordinate sequence should be provided instead. Note that establishing the temporal support of each value (monthly total, mean, snapshot at interval start etc.) requires further use of `bounds` and `cell_methods`.
* To describe statistics calculated over recurring (non-contiguous) periods of the calendar, such as the average January temperature between 1990 and 2020,  the CF conventions' allow such climatological statistics to be described in the `cell_methods` field. See the illustrative example below.  TODO: expand. 
```json
{
  "datetime": null,
  "start_datetime": "2026-01-01T00:00:00Z",
  "end_datetime": "2026-04-01T00:00:00Z",
  "cube:dimensions": {
    "time": {
      "type": "temporal",
      "extent": [
        "2026-01-01T00:00:00Z",
        "2026-03-01T00:00:00Z"
      ],
      "step": "P1M",
      "count": 3,
      "values": [
        "2026-01-01T00:00:00Z",
        "2026-02-01T00:00:00Z",
        "2026-03-01T00:00:00Z"
      ]
    }
  }
}
```

### UNC

Any available uncertainty metadata and data should be included in Zarrs (and legacy NetCDF4) using UNC v0.1 (pending availability of UNC v0.2-draft refence implementations). Example of uncertainty metadata concerning a variable in a Zarr array:

In `"temperature"` Zarr array:
```json
{
  "attributes": {
    "unc_comps": ["temperature_std"],
    "pdf_shape": "gaussian",
  },
}
```

Here, the array's variable might be `"temperature"` and the ancillary variable `"temperature_std"` in the same Zarr group gives the standard uncertainty, $\sigma$. If there are multiple ancillary uncertainty variables associated with the primary variable, then the value of `"unc_comps"` should be a list of strings. For a single ancillary variable, the value can be equivalently a plain string or a list containing a single string.

The probability density function (PDF) of the error is Gaussian based on `"pdf_shape": "gaussian"`. The other possible UNC v0.1 PDF shape `"rectangular"` is not supported by tooling (obsarray) and should not be used.

Furthermore, it is possible to declare correlations in the error (the standard uncertainty of which the ancillary variable describes), within each dimension (not across them) that must have been declared in `"dimension_names"` of the array (see earlier), for example:

In `"temperature_std"` Zarr array:
```json
{
  "attributes": {
    "err_corr_1_dim": "time",
    "err_corr_1_form": "random",
    "err_corr_2_params": [],
    "err_corr_2_units": [],

    "err_corr_2_dim": "altitude",
    "err_corr_2_form": "err_corr_matrix",
    "err_corr_2_params": ["altitude_corr_matrix"],
    "err_corr_2_units": [],

    "err_corr_2_dim": "latitude",
    "err_corr_2_form": "systematic",
    "err_corr_2_params": [],
    "err_corr_2_units": [],

    "err_corr_2_dim": "longitude",
    "err_corr_2_form": "systematic",
    "err_corr_2_params": [],
    "err_corr_2_units": [],
  }
}
```

Here the error is declared independent across times and fully correlated across latitude and longitude. In the Observatory technology stack computations, reduction using summation would then automatically sum $\sigma^2$ of uncertainties over time and $\sigma$ over latitude and longitude. The fields `"err_corr_*_params"` and `"err_corr_*_units"` should contain empty arrays for random and systematic forms due to tooling (obsarray) requiring them.

For `"altitude"`, the Zarr group should include an array with variable `"altitude_corr_matrix"` that we pass in `"err_corr_2_params"` as the only parameter (`"err_corr_matrix_var"` is not shown as a key here since the parameters are positional, not passed as a dictionary). Correlation is unitless so `"err_corr_2_units"` is kept empty (We do not need to specify the CF unitless unit `"1"` here). For a time dimension of length $N$, we need the correlation matrix as an $N\times N$ 2D array:

In the same group, in a Zarr array corresponding to variable `"altitude_corr_matrix"`:
```json
{
  "dimension_names": [
    "time0",
    "time1",
  ],
}
```

The CF conventions may soon introduce a more advanced way to communicate uncertainty, see [issue #660](https://github.com/cf-convention/cf-conventions/issues/660). This will likely include a way to describe autocorrelation of errors, which has the potential to improve error estimation in spatial averaging.

### Computations (unfinished section)

TODO:
* special support for self-contained conversions between quantities using physical relationships (e.g. moles of CO2 -> grams of CO2, light frequency -> wavelength) -- potentially useful [pint contexts](https://pint.readthedocs.io/en/0.24.3/user/contexts.html)

#### proj

The [proj](https://github.com/zarr-conventions/proj) convention is a GeoZarr core convention that defines the CRS for a group and its arrays, or for a lone array. For example (only proj fields are shown):

```json
{
  "attributes": {
    "zarr_conventions": [
      {
        "schema_url": "https://raw.githubusercontent.com/zarr-conventions/proj/refs/tags/v0.1/schema.json",
        "spec_url": "https://github.com/zarr-conventions/proj/blob/v0.1/README.md",
        "uuid": "f17cb550-5864-4468-aeb7-f3180cfb622f",
        "name": "proj",
        "description": "Coordinate reference system information for geospatial data"
      },
    ],
    "proj:code": "EPSG:4326",
  }
}
```

There are multiple ways to define the CRS. The simplest is to refer to the EPSG code as in the example.

#### spatial

The [spatial](https://github.com/zarr-conventions/spatial) convention is a GeoZarr core convention defines the relationship between array indices and non-vertical spatial coordinates in the CRS defined by proj (see above). The extension can be used in a group or its arrays. Each array `spatial:` attribute overrides the corresponding group-level attribute. For example (only spatial fields are shown):

```json
{
  "attributes": {
    "zarr_conventions": [
      {
        "schema_url": "https://raw.githubusercontent.com/zarr-conventions/spatial/refs/tags/v0.1/schema.json",
        "spec_url": "https://github.com/zarr-conventions/spatial/blob/v0.1/README.md",
        "uuid": "689b58e2-cf7b-45e0-9fff-9cfc0883d6b4",
        "name": "spatial",
        "description": "Spatial coordinate information"
      }
    ],
    "spatial:dimensions": ["latitude", "longitude"],
    "spatial:transform": [0.05, 0, -180, 0, 0.05, 50],
    "spatial:shape": [800, 7200],
    "spatial:bbox": [-180, 50, 180, 90],
    "spatial:registration": "pixel",
  }
}
```

`"spatial:dimensions"` should refer to the names of the axes in the arrays, to pick the spatial axes correctly from multi-dimensional data, for their use in the transform (see below). Must match the names in `"dimension_names"` of each array concerned.

`"spatial:transform"` should be a transformation matrix for transforming from spatial array indices to the CRS. Axis-oriented data with just scale factors (diagonal) and constants (the last column) is preferred.

`"spatial:registration": "pixel"` should be used for data in which each pixel (cell) corresponds to a rectangular area. With the example, the array data at indices `[0, 0]` corresponds to the axis-oriented rectangular cell with opposing (y, x) corners (50°, -180°) and (50.05°, -179.95°) in the WGS84 (EPSG:4326) CRS defined using proj in the previous section. `"spatial:bbox"` flips the axis order to x, y.

#### datacube

datacube allows for regularly spaced temporal or spatial values to be indicated by the `step` field in the dimension objects

#### multiscales

The [multiscales](https://github.com/zarr-conventions/multiscales) convention enables storing multiple versions of the same data, each resampled or aggregated to a different resolution. Typically this need arises for spatial dimensions, to increase the speed by which the data gets drawn on the map. In this use case, the multiscales could be used for example by:

```json
{
  "attributes": {
    "multiscales": {
      "layout": [
        {
          "asset": "0",
          "transform": {
            "scale": [1, 1],
            "translation": [0, 0]
          },
          "spatial:transform": [
            0.004166666666666667, 0, -180,
            0, -0.004166666666666667, 90
          ],
          "spatial:shape": [43200, 86400]
        },
        {
          "asset": "1",
          "derived_from": "0",
          "transform": {
            "scale": [2, 2],
            "translation": [0, 0]
          },
          "spatial:transform": [
            0.008333333333333333, 0, -180,
            0, -0.008333333333333333, 90
          ],
          "spatial:shape": [21600, 43200]
        },
        {
          "asset": "2",
          "derived_from": "1",
          "transform": {
            "scale": [2, 2],
            "translation": [0, 0]
          },
          "spatial:transform": [
            0.016666666666666666, 0, -180,
            0, -0.016666666666666666, 90
          ],
          "spatial:shape": [10800, 21600]
        },
      "resampling_method": "average"
    }
  }
}
```

Here the data comes as an image pyramid, with asset `"0"` being the original high-resolution array. `"1"` and `"2"` assets are lower-resolution arrays that iteratively halve the resolution. Note that the assets in this example are arrays, not groups. Later we will consider cases when groups are more appropriate, in particular when there is associated quality data.

In the above example, `"resampling_method"` is the same for all derived assets so it suffices to have the resampling method as a field of the `"multiscales"` object. However, if there are derived assets with different resampling methods, then layout objects should provide a `"resampling_method"` to override that field in the `"multiscales"` object. We recommend to use "sum" or "average" depending on which one is more natural for the data. In more rare cases "min", "max", and "median" may be appropriate, for example if the asset `"0"` data is maximum temperature, then lower-resolution multiscale levels should not be calculated for example as averages of these maximum temperatures, but as their maximums. These things depend on what is valid and what is useful. A few examples:

TODO: Add the examples. But this requires clarifying the relationship with the CF conventions first. Likely we should recommend multiscale layouts consisting of groups to keep quality data with the data.

When time is one of the array dimensions, for example with hourly satellite images, a need arises to provide the same data at multiple time aggregation levels: hourly, daily, monthly, yearly. Multiscales does not have good support of this but is otherwise agnostic to dimensions being time or spatial dimensions.

TODO: Add a full example on time multiscales.

**Consolidated metadata** (`"consolidated_metadata"` field in a group) is not fully standardized for Zarr v3, and implementations using it are experimental. Using it may cause extra complications with simultaneous array and group metadata updates. However, the multiscales convention documentation says that when using it, metadata should be consolidated and we also recommend consolidating metadata for plain HTTPS discovery of Zarr arrays via Zarr root group metadata. It also reduces the number of read requests as zarr.json files of arrays within a group do not need to be read. Here is an example of consolidated metadata:

```json
{
    "must_understand": false,
    "kind": "inline",
    "metadata": { TODO: add consolidated metadata}
}
```

The `"metadata"` field would contain the metadata of the arrays in the group.

#### CF Conventions

TODO: finish this section

* Recommended coordinate reference systems (CRSs):
  * Metric, UTM-zones
  * Degrees, WGS84
* Keep data axes oriented to CRS axes
* Recommended multiscale levels (TODO)

## Supported coordinate reference systems

A reference ellipsoid describes the mathematical shape of the Earth, while a complete CRS additionally specifies a geodetic reference frame (datum) and a coordinate system. New geodetic reference-frame realizations are regularly published for both static and dynamic CRSs, in order to incorporate better measurements and also sometimes to account for crustal deformations. A common way to express a CRS in metadata is a datum ensemble, which is a is a collection of closely related datums and acts as a convenience substitute for specifying a particular datum. WGS84 refers to both a reference ellipsoid (EPSG:7030) and a CRS datum ensemble (EPSG:6326), which has a stated ensemble accuracy of 2 meters. ITRFyy is a separate dynamic global CRS that is aligned with WGS84 at a centimetre-level precision. The static ETRS89 ensemble (EPSG:6258) CRS was tied to the Eurasian plate in 1989, coinciding with ITRS at epoch 1989.0 (EPSG:9989) and uses the GRS80 reference ellipsoid (EPSG:7019). EUREF-FIN (EPSG:1391) is the Finnish realization of ETRS89, maintained with deformation-aware methods and is described as semi-dynamic. Its metric projection is the TM35-FIN (EPSG:3067). [EUREF-FIN by National Land Survey](https://www.euref.eu/sites/default/files/symposia/2021Online-from-Ljubljana/04-08-Finland.pdf#page=3) [ITRFyy (~WGS84) ja EUREF-FIN-koordinaatistojen väliset muunnokset (Maanmittauslaitos)](https://www.maanmittauslaitos.fi/kartat-ja-paikkatieto/koordinaatit-ja-paikannus/koordinaattimuunnokset/itrfyy-ja-euref-fin)

Dynamic CRSs additionally require a coordinate epoch to be specified for unambiguous georeferencing, but in practice the epoch is usually omitted. This can introduce misalignment which at continental scale is about 0.1 meters per year due to plate tectonics and can locally be more. This means that e.g. a dataset referenced to the WGS84 coordinate epoch 1990.0 but reported in metadata as simply ´WGS84´, the ensemble without datum information, can have 2 meters of ensemble uncertainty and an additional displacement in the order of 3 meters more from the epoch difference, when compared to values stored using the 2020.0 epoch. [IOGP policies and procedures for EPSG dataset data management](https://drive.tiny.cloud/1/4m326iu12oa8re9cjiadxonharclteqb4mumfxj71zsttwkx/736fcb2b-4b6e-4da7-b3ec-a00bc482d190#page=38)

Therefore, we recommend that if it is important to combine your data pixelwise or in some other highly location-sensitive fashion (e.g. LiDAR point clouds) to some other dataset at a higher accuracy than the 2-3 meters these error sources introduce, datums and epochs should be included explicitly in the metadata. For spatial aggregations or slowly changing datasets (atmospheric gas concentrations etc.) this error is insignificant. Epoch-aware temporal coordinate transformations are not currently supported in Observatory but this may be reconsidered if new needs arise.

[TODO: add supported CRSs] are supported in CRS metadata fields in computations and in raster and geometry rendering. Standard CF conventions support arbitrary reference ellipsoids, including spherical, but these metadata are only supported for the purposes of grid cell area calculation.

STAC does not support coordinate epoch information.

Time-dependent coordinate transformations are currently not supported in Observatory. Coordinates are interpreted as supplied without temporal adjustments between observation epochs, which may lead to misalignment when combining coordinates from different epochs. Data producers are responsible for providing coordinates in a supported CRS.

## Polygon geometries

Polygon and multipolygon geometries in data products and as supplied by users should be in unambiguous form, avoiding self-intersections, (exterior and/or interior) ring-ring intersections, and polygons inside each other. More specifically, geometries should follow OGC Simple Feature rules and be encoded as RFC 7946 compliant GeoJSON files.

The Observatory technology stack only provides geometries in this canonicalized form. Freeform polygons drawn in the map viewer are canonicalized to OGC Simple Feature assuming the non-zero winding rule used by OpenLayers to display the polygon as it is being drawn, and non-conformant geometries from other sources are canonicalized upon loading assuming the winding rule specified in the format specification or the even-odd winding rule (to match GDAL/rasterio behavior) if unspecified.

## Grid cell areas (Observatory vs. CF)

When the coordinate reference system is geographic (on WGS 84, GRS 80, or another oblate ellipsoid or sphere), a closed-form ellipsoidal integral should be used to calculate the area of each grid cell. For projected grids, a closed-form or a high-precision iteratively calculated integral on the CRS's reference ellipsoid should be used.

Note, however, that this is an Observatory convention and not unambiguous in CF conventions. CF provides a mechanism to define cell area in an external variable indicated by `"cell_measures": "area: cell_area"` in the array, and the root group (or equivalent) can list these variables as external using CF `external_variables` and the STAC could provide links to these shared external variables, but currently the Observatory technology stack does not support these and simply calculates the cell areas on-the-fly as needed, using the method recommended above.

The recommendations in this section may be revised if evidence accumulates that the current approach is too ambiguous from the perspective of users of CF conventions that do not follow Observatory conventions, or if the Observatory way of calculation of grid cell areas for data following CF conventions is found to be too inaccurate.

## Data product examples

### TROPOMI CH4 Level-3, daily (Zarr v3)

TODO: Finish this section.

Based on https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/index.html?container=arctic-tropomi-ch4-l3&prefix=arctic_tropomi_ch4_l3_2021.zarr%2F.

The STAC metadata should be derived from Zarr metadata in an automated fashion, collecting metadatas of annual Zarrs to a single metadata entry at the STAC Collection level, simplifying the STAC Item metadatas which implicitly inherit the Collection level metadata.

Zarr v3 structure:
```
arctic_tropomi_ch4_l3_2021.zarr/                          Zarr root
├── zarr.json                                               Root group metadata and consolidated array metadata
├── dry_atmosphere_mole_fraction_of_methane/              Primary data array. Naming of the folder has no significance -- metadata contains variable CF standard name.
|   ├── c ...                                               Chunks
│   └── zarr.json                                           Metadata
├── dry_atmosphere_mole_fraction_of_methane_uncertainty/  Uncertainty data array. Naming of the folder has no significance -- metadata contains variable CF standard name.
|   ├── c ...
│   └── zarr.json and chunks                                 
├── latitude/                                             Latitude coordinates array
|   ├── c ...
│   └── zarr.json and chunks                                 
├── longitude/                                            Longitude coordinates array
|   ├── c ...
│   └── zarr.json and chunks
├── spatial_ref/                                          Spatial ref array containing only metadata
|   ├── c ...
│   └── zarr.json and chunks
├── time/                                                 Time array TODO: start or mid?
|   ├── c ...
│   └── zarr.json and chunks
└── time_bnds/                                            Time bounds of each sample
|   ├── c ...
    └── zarr.json and chunks
```

Recommended Zarr root group [`arctic_tropomi_ch4_l3_2021.zarr/zarr.json`](https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/arctic_tropomi_ch4_l3_2021.zarr/zarr.json) listing (with non-JSON-compatible comments added for in-line Best Practices documentation):

```JSON
{
  "zarr_format": 3,  // Zarr core field
  "node_type": "group",  // Zarr core field
  "attributes": {
    "Conventions": "CF-1.13",  // Declares CF v1.13 conventions are in use
    "title": "Arctic TROPOMI CH4 Level 3, 2021",  // A CF attribute
    "comment": "Each frame is labelled by the start of its UTC day and has nominal bounds of that day. It contains every Level 2 orbit file whose sensing starts on that day, so its last orbit ends about an hour after the following midnight (for example 2021-07-01T00:55:03Z to 2021-07-02T01:00:12Z).",  // A CF attribute
    "history": "2023-11-12T17:27:36Z [harp-1.18] harp.import_product('/data/tropomi/S3_ch4-offl/S5P_RPRO_L2__CH4____20210722*.nc',operations='CH4_column_volume_mixing_ratio_dry_air_validity>50;keep(latitude_bounds,longitude_bounds,datetime_start,datetime_length,CH4_column_volume_mixing_ratio_dry_air,CH4_column_volume_mixing_ratio_dry_air_uncertainty);derive(CH4_column_volume_mixing_ratio_dry_air float [ppbv]);derive(CH4_column_volume_mixing_ratio_dry_air_uncertainty float [ppbv]);derive(datetime_stop {time} [days since 2000-01-01]);derive(datetime_start [days since 2000-01-01]);exclude(datetime_length);bin_spatial(3601, -90, 0.05, 7201, -180, 0.05);derive(latitude float {latitude});derive(longitude float {longitude})',reduce_operations='squash(time, (latitude, longitude, latitude_bounds, longitude_bounds));set(\"propagate_uncertainty\", \"correlated\");bin()',post_operations='exclude(longitude_bounds, latitude_bounds)')",  // A CF attribute. TODO: add any further processing to this Sampo metadata.
    "institution": "European Space Agency",  // A CF attribute. It is recommended to use the name registered in [ROR](https://ror.org/)
    "references": "TODO",  // A CF attribute
    "source": "Copernicus Sentinel-5P/TROPOMI",  // A CF attribute
  },
  "consolidated_metadata": {
    TODO: indicate what goes here
  }
}
```

TODO: add anything what's left from here:

  "global_attributes": {
    "Conventions": "HARP-1.0",
    "datetime_start": 7873.041487152777,
    "datetime_stop": 7874.044835138889,
    "data_provider": "Finnish Meteorological Institute",
    "data_origin": "Copernicus Sentinel-5P/TROPOMI",
    "legal_notice": "Contains modified Copernicus Sentinel data processed by Finnish Meteorological Institute.",
    "processor_version": "2.4.0"




The consolidated metadata should exactly replicate the array metadatas.

Primary variable metadata [`arctic_tropomi_ch4_l3_2021.zarr/dry_atmosphere_mole_fraction_of_methane/zarr.json`](https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/arctic_tropomi_ch4_l3_2021.zarr/CH4_column_volume_mixing_ratio_dry_air/zarr.json): (TODO: update link after rebuilding Zarr with CF standard names as folder names or with suffix `_uncertainty`):

```JSON
{
  "shape": [365, 800, 7200],  // Zarr core field. Data shape: 365 days, a grid of 800x7200 cells (latitude x longitude)
  "data_type": "float16",  // Zarr core field. Typically float16 is sufficient for mesurement data.
  "chunk_grid": {  // Zarr core field. Definition of the chunk grid
    "name": "regular",  // Regular chunk grid.
    "configuration": {
      "chunk_shape": [1, 800, 900]  // No time chunking. All latitudes in the same chunk. Longitude in chunks of 900 latitude columns.
    }
  },
  "chunk_key_encoding": {  // Zarr core field. How chunk grid coordinates become storage keys.
    "name": "default",  // Use defaults
    "configuration": {
      "separator": "/"  // Use slash resulting in separation into folders (for regular file systems)
    }
  },
  "fill_value": "NaN",  // Zarr core field. Defines what should be interpreted as a missing value. "NaN" works for float data.
  "codecs": [  // Zarr core field. Chain of codecs that encode each chunk, applied in order when writing.
    {
      "name": "bytes",  // First the bytes codec converts float16 data to bytes
      "configuration": {
        "endian": "little"
      }
    },
    {
      "name": "zstd",  // Then the compression of the bytes is done using zstd.
      "configuration": {
        "level": 9,  // This gives a good balance between compression speed and compression ratio
        "checksum": true  // Checksum enabled to catch errors in local copies. (Not needed for cloud services and HTTPS transfers that have their own integrity management.)
      }
    }
  ],
  "attributes": {
    "long_name": "column-averaged dry-air mole fraction of methane (XCH4)",  // CF field. A descriptive name that indicates a variable's content. This name is not standardized.
    "standard_name": "dry_atmosphere_mole_fraction_of_methane",  // CF field. See: [CF Standard Name Table](https://cfconventions.org/Data/cf-standard-names/current/build/cf-standard-name-table.html)
    "ancillary_variables": "dry_atmosphere_mole_fraction_of_methane_uncertainty",  // CF field. Identifies a variable that contains closely associated data, e.g., the measurement uncertainties.
    "units": "ppb",  // CF field. Variables with a standard name should not have unit `"ppbv"` or `"ppmv"`, so the volume (`v`) part is dropped. We don't recommend to use it in any case.
    "grid_mapping": "spatial_ref",  // CF field. Identifies a variable that defines a (spatial) grid mapping. `"spatial_ref"` is an empty Zarr array only containing metadata in zarr.json.
    "cell_methods": "area: mean (comment: area-weighted mean of the valid Level 2 ground pixels that overlap the cell, HARP bin_spatial) time: mean (comment: all Level 2 orbit files whose sensing starts on the UTC day)"  // CF field. The notation here is machine-readable and indicates that per-cell values of the variable are averaged over the cell area and over the time interval defined using the time bounds. See: CF v1.13 [Cell Methods](https://cfconventions.org/Data/cf-conventions/cf-conventions-1.13/cf-conventions.html#cell-methods) and [Appendix E: Cell Methods](https://cfconventions.org/Data/cf-conventions/cf-conventions-1.13/cf-conventions.html#appendix-cell-methods). When a name such as "time" here match both a CF standard name and a dimension name in `dimension_names` below, it is understood to refer to the dimension name. "area" has a special meaning and refers to all spatial dimensions as defined in the "spatial_ref" metadata.
  },
  "dimension_names": [  // Zarr core field. Name of each dimension, or null for an unnamed one. The naming can be arbitrary.
    "time",  // The time dimension.
    "latitude",  // 
    "longitude"
  ],
  "zarr_format": 3,
  "node_type": "array",
  "storage_transformers": []
  
}
```

The `zstd` codec is recommended due to its low library bundle size and fast decompression in web apps, and because other codecs do not offer meaningfully better compression ratios. As of writing there are no lossless codecs suitable for floating-point scientific data that take advantage of data autocorrelation. When such codecs become available, the choice of recommended codec may be revisited. (More information: While Zarr supports the `numcodecs.delta` which gives the residual of a fixed linear predictor, it is not lossless for float data. Pcodec and ZFPY were tested in lossless modes. Data compressed with Pcodec with internal delta were ~4 % smaller than using zstd level=3 which was not enough reason for its adoption given the wide availability of zstd. ZFPY reversible mode had a very poor compression ratio.)

[arctic_tropomi_ch4_l3_2021.zarr/spatial_ref/zarr.json](https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/arctic_tropomi_ch4_l3_2021.zarr/spatial_ref/zarr.json):

```json
{
  "shape": [],  // Zarr core field. Empty data shape (there is no data)
  "data_type": "int32",  // Zarr core field. Dummy data type (there is no data)
  "chunk_grid": {  // Zarr core field. Dummy chunk grid (there is no data)
    "name": "regular",
    "configuration": {
      "chunk_shape": []
    }
  },
  "chunk_key_encoding": {  // Zarr core field. Dummy chunk key encoding (there is no data)
    "name": "default",
    "configuration": {
      "separator": "/"
    }
  },
  "fill_value": 0,
  "codecs": [
    {
      "name": "bytes",
      "configuration": {
        "endian": "little"
      }
    },
    {
      "name": "zstd",
      "configuration": {
        "level": 0,
        "checksum": false
      }
    }
  ],
  "attributes": {
    "crs_wkt": "GEOGCRS[\"WGS 84\",ENSEMBLE[\"World Geodetic System 1984 ensemble\",MEMBER[\"World Geodetic System 1984 (Transit)\"],MEMBER[\"World Geodetic System 1984 (G730)\"],MEMBER[\"World Geodetic System 1984 (G873)\"],MEMBER[\"World Geodetic System 1984 (G1150)\"],MEMBER[\"World Geodetic System 1984 (G1674)\"],MEMBER[\"World Geodetic System 1984 (G1762)\"],MEMBER[\"World Geodetic System 1984 (G2139)\"],MEMBER[\"World Geodetic System 1984 (G2296)\"],ELLIPSOID[\"WGS 84\",6378137,298.257223563,LENGTHUNIT[\"metre\",1]],ENSEMBLEACCURACY[2.0]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],CS[ellipsoidal,2],AXIS[\"geodetic latitude (Lat)\",north,ORDER[1],ANGLEUNIT[\"degree\",0.0174532925199433]],AXIS[\"geodetic longitude (Lon)\",east,ORDER[2],ANGLEUNIT[\"degree\",0.0174532925199433]],USAGE[SCOPE[\"Horizontal component of 3D system.\"],AREA[\"World.\"],BBOX[-90,-180,90,180]],ID[\"EPSG\",4326]]",
    "semi_major_axis": 6378137,
    "semi_minor_axis": 6356752.314245179,
    "inverse_flattening": 298.257223563,
    "reference_ellipsoid_name": "WGS 84",
    "longitude_of_prime_meridian": 0,
    "prime_meridian_name": "Greenwich",
    "geographic_crs_name": "WGS 84",
    "horizontal_datum_name": "World Geodetic System 1984 ensemble",
    "grid_mapping_name": "latitude_longitude",
    "spatial_ref": "GEOGCRS[\"WGS 84\",ENSEMBLE[\"World Geodetic System 1984 ensemble\",MEMBER[\"World Geodetic System 1984 (Transit)\"],MEMBER[\"World Geodetic System 1984 (G730)\"],MEMBER[\"World Geodetic System 1984 (G873)\"],MEMBER[\"World Geodetic System 1984 (G1150)\"],MEMBER[\"World Geodetic System 1984 (G1674)\"],MEMBER[\"World Geodetic System 1984 (G1762)\"],MEMBER[\"World Geodetic System 1984 (G2139)\"],MEMBER[\"World Geodetic System 1984 (G2296)\"],ELLIPSOID[\"WGS 84\",6378137,298.257223563,LENGTHUNIT[\"metre\",1]],ENSEMBLEACCURACY[2.0]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],CS[ellipsoidal,2],AXIS[\"geodetic latitude (Lat)\",north,ORDER[1],ANGLEUNIT[\"degree\",0.0174532925199433]],AXIS[\"geodetic longitude (Lon)\",east,ORDER[2],ANGLEUNIT[\"degree\",0.0174532925199433]],USAGE[SCOPE[\"Horizontal component of 3D system.\"],AREA[\"World.\"],BBOX[-90,-180,90,180]],ID[\"EPSG\",4326]]",
    "GeoTransform": "-180.0 0.05 0.0 50.0 0.0 0.05"
  },
  "zarr_format": 3,
  "node_type": "array",
  "storage_transformers": []
}
```

# Thoughts and sketches

This section is for -- hopefully temporary -- sketches and freeform notes. Anything here may be unfinished without a specific mention.

## Formatting of numerical values and uncertainties in UI

* The ± symbol is discouraged for standard uncertainty (k=1) because it is often associated with the high-confidence 95 % (k=2) interval. Options:
  1. switch to the form ´1.23(12) ppb´ for k=1 uncertainties
  2. continue using ± but move to k=2 uncertainties, e.g. ´(1.23 ± 0.24) ppb´
  3. continue using ± with k=1 and with the explicit (±1σ) qualifier strictly shown everywhere alongside
* When ± is used with a unit, the unit must unambiguously apply to both terms -- ´(1.23 ± 0.12) ppb´ or ´1.23 ppb ± 0.12 ppb´, never ´1.23 ± 0.12 ppb´
* Narrow no-break space should be used as thousand separator, but standalone 4-digit numbers are customarily left ungrouped except when written in aligned columns or tables
* SI brochure: "A solidus must not be used more than once in a given expression without parentheses to remove ambiguities." Compliant forms are negative exponents (mol m⁻² s⁻¹, preferred in scientific/CF practice) or parenthesized denominator (mol / (m² · s))
* scientific notation should use SI-standard x10^n instead of the computer e-notation

## Observatory ecosystem data catalogs and Observatory ecosystem data product embedded metadata

## Level 3 

## Development of best practices

## Cataloging data from external sources

If an external data provider has made their data assets publicly accessible via hrefs, then it is the Observatory ecosystem data catalog producer's responsibility to keep the Observatory data catalog up to date with the external data and to ensure that the catalog metadata is sufficient and conforms to Observatory best practices. If the external party also provides metadata, it should be used as far as it is valid and converted to conform to Observatory best practices. Observatory data catalog producers are encouraged to communicate with external metadata producers to improve metadata practices in both the Observatory ecosystem and for the external data.

## Data and catalog building and updates

Data producer and catalog producer roles may be separate. A separate process is needed for 1) building and 2) updating the catalog. The data producer should inform the catalog producer what the publicly accessible href of the asset is.

## Scenario analysis based design decisions

Template:

### [Scenario title]

[Scenario description.]

Assumptions:
* [Assumption 1]

**[First design decision question]?**

- **1. [First design decision candidate]**\
   🟢[pros]\
   🔴[cons]\
   ⚪️[?]

### Data and data catalogs from multiple producers

Multiple data producers produce the data viewed in an Observatory.

Assumptions:
* The primary STAC or STACs are static STACs rather than STAC APIs. There may be secondary STACs or STAC APIs derived from primary STACs.

***How are the catalogs and their production organized?***

- 1. All data is contained in a single catalog.\
   🟢 Catalog hierarchy can be arranged in the most convenient way.\
   🔴 Unclear catalog ownership, difficult producer-producer catalog update coordination.
- **2. Each producer produces their own catalog.**\
   🟢 Clear catalog ownership and no dependencies between catalogs from different producers.
   - 2.1. Catalogs are listed in a root catalog.\
      🟢 Producer-neutral catalog arrangement.\
      🔴 When a user browsers the catalog, they must first choose the producer at the root of the combined catalog. This may not be the most natural hierarchical arrangement for the data.
   - **2.2. Catalogs are listed in a root catalog and a separate navigation catalog is created by an automated process that is a part of the Observatory service. (Recommended)**\
      🟢 The navigation catalog hierarchy can be arranged in the most convenient way for the user while keeping the primary catalog's producer organization that can also be valuable.\
      🔴 A navigation catalog producer role and maintenance task is created.
   - 2.3. Catalogs are converted to an Observatory-specific catalog, rearranging the data to a more convenient hierarchy.\
      🟢 Catalog hierarchy can be arranged in the most convenient way for the user.\
      🔴 An Observatory catalog producer role is created.\
      ⚪️ Catalog producers have less control on the Observatory-specific catalog.

## Browsing the data catalog containing data from multiple producers

**Scenario: The users browses the hierarchy of the data catalog to locate data**

**How should the catalog be organized?**

- **1. By producer sub-catalogs **\
   🟢Convenient when trying to locate data from a certain producer\
   🔴Inconvenient when the producer is unknown\
   ⚪️
- **1. By producer sub-catalogs **\
   🟢\
   🔴\
   ⚪️

## Searching the data catalog

Scenario: The user wants to find data matching a search criterion.

Candidate solutions:
* The Observatory instructs the user's browser to browse Static STAC catalog 

Searching a static STAC catalog is not possible to do efficiently from a static web app. However, a 

## Viewing data

## Downloading data

## Using data directly

### From web apps (browser-based)

### From Python (local)

## Communicating informative thematic data to the user

# Data best practices

# Satellite observations

## Level 3 gridded data (rasters)

## Level 2

# Metadata best practices

## TODO

This section is for listing what work should still be done for this best practices documentation or related things.

Observatory ecosystem data pipelines:
- TODO: For pipeline recommendations, study Apache Airflow
- TODO: For metadata on pipelines, study and mention
   - STACD: STAC Extension with DAGs for Geospatial Data and Algorithm Management (Laud, Joshi, Mangla, Jindal, Seth; IIT Delhi; PROPL '25), also https://github.com/SaharshLaud/STACD_framework
   - Common Workflow Language (CWL) 

How to express computational graphs:
- OpenEO, see example at https://github.com/Open-EO/openeo-community-examples/blob/main/python/60_geospatial-embeddings/tessera/tessera-embedding.ipynb