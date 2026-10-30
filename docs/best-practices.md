# Observatory best practices

WORK IN PROGRESS

This document is intended as guidance for producers of Observatory ecosystem components.

This document is neutral to matters related to ownership of Observatory ecosystem components and branding. However, the definitions of these can be used elsewhere for specifying ownership boundaries.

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

Some products related to data are:
* 📦 ***data product* - a collection of data that has been given a single identity, and associated metadata.** Consists of data in data assets and metadata embedded in the data assets or contained in a data catalog. A piece of metadata carries information about the data asset or the whole data product. It may describe what the data is, what its structure and format are, what the rights related to it are, when and how it was produced, among other things.
* 📚 ***data catalog* - a list or a hierarchical arrangement of metadata records** with links to data products or their assets. Typically a public SpatioTemporal Asset Catalog (STAC). External metadata repositories for research datasets, for example Metax, are considered data catalogs.

* 🧩 ***Observatory ecosystem component*  - A component produced for use in the Observatory ecosystem.** Components other than the Observatory technology stack should follow its upcoming standards and best practices. It may be one of:
  * 📊 Observatory dashboard
  * 📜 Observatory technology stack
  * 📦 ***Observatory ecosystem data product*.** Can be original data, derived data, or external data mirrored as-is. Should be freely accessible and published under an open license and included in at least one Observatory ecosystem data catalog. The license should not restrict use of the data to just Observatory dashboards. These license requirements do not take precedence over conflicting original licenses of derived data and mirrors of external data.
  * 📚 ***Observatory ecosystem data catalog*.** Should be a STAC. Typically made available through at least one Observatory dashboard. Observatory ecosystem data catalogs should be freely accessible and published under an open license.
  * 🔀 ***Observatory ecosystem data pipeline* - a system that produces one or more Observatory ecosystem data products and their metadata in one or more Observatory ecosystem data catalogs.** Information about the scientific methodology used to produce the data should be made publicly available, preferably also as a source code release. Input data should preferably come from Observatory ecosystem data products, with the exception of external data mirrored in its original form.

When a product related to data is not an Observatory ecosystem component, it is considered ***external***.

A party may have one or more roles. Roles related to external products or Observatory ecosystem components are:
* 🏭 ***producer***, for example an Observatory ecosystem data catalog producer.
* 🏠 ***host***, for example the party that hosts an Observatory dashboard.

## STAC Harmonization

For inclusion of the contents of a STAC in the Observatory ecosystem, it is the responsibility of the Observatory ecosystem data catalog producer to follow Observatory best practices. If best practices are not followed, STAC metadata may be insufficient or incompatible. In such cases, automatic fixes may be done on-the-fly in any Observatory dashboard, which does not guarantee that the STAC works elsewhere. To motivate Observatory ecosystem data catalog producer to fix such incompatibilities, a clear warning message should be shown to the user. Observatory dashboard producers should not suppress such warnings except temporarily, for example during a "forward-looking" live demonstration.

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

## Thoughts

This section is for -- hopefully temporary -- freeform notes and is not part of the best practices recommendations.

## embedded vs. catalog metadata
  - metadata belongs embedded in files when possible, to support the interpretation and use of data by keeping relevant information close
  - embedded data also supports sharing of data assets as self-contained objects
  - exceptions (fields that perhaps belong in the catalog instead):
    - published data should to be immutable ->
      embeddeded fields shouldn't contain values subject to change, like license information etc.
    - publication- and discovery-related fields like keywords, contacts, DOI, links, etc.
  - observatory ecosystem data product producer's options:
    1. ~~makes asset and embeds all metadata into it only~~ (ruled out by definitions)
       - observatory ecosystem data catalog producer's role is to assimilate the embedded values into their catalog, requires some format-specific script (= observatory ecosystem data pipeline)
       - issues: fields subject to change, limited fields available in the first place (esp. cog)
       - simplest for data producer, except when embedded fields not enough and a second method is required for completeness
    2. provides a separate observatory ecosystem data catalog and and also populates relevant/available embedded fields
       - observatory offers best practices (or a template) for creating the catalog
       - close parity is needed between embedded and catalog metadata
       - to avoid conflicts, best practices should list preferred default vocabularies
       - creates some format-specific behaviour depending on which fields are available
    3. provides a separate observatory ecosystem data catalog and and leaves embedded fields blank
  - stac to embedded metadata conversion script? perhaps belongs with vendored schemas?
  - zarr stac convention
    1. stac can be inside zarr.json
    2. stac.json can be separately inside zarr, referenced in zarr.json
    3. stac.json can be somewhere else externally, referenced in zarr.json
    - href compatibility?
    - central conflict: do we recommend this convention (scalable and simple) or natively zarr-embedded metadata (more mature and supported)
  - TODO: investigate how libraries support various forms of embedded metadata (informs choice between zarr stac convention and native zarr)
  - pipeline roles
    - validate duplicate metadata (catalog vs. embedded)
    - populate missing embedded fields (external data)
  - cog issues
    - changing embedded metadata might break optimization -> rewrites required
    - limited supported fields for embedded metadata

