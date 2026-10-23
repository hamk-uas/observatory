# Observatory best practices

WORK IN PROGRESS

This document is intended as guidance for producers of Observatory ecosystem components.

This document is neutral to matters related to ownership of Observatory ecosystem components, and branding. However, the definitions of these service and technology components can be used when specifying ownership boundaries.

## Definitions

* 🔭 ***Observatory* - the individual brand under which an Observatory ecosystem component is published.** For example an Observatory dashboard may be published under the "Field Observatory" brand. For communication with the general audience, the Observatory name may also be used to refer to the dashboard.
* 📊 ***Observatory dashboard* - a free and openly available data visualization, analysis, and dissemination platform that utilizes the Observatory technology stack and aims to follow its standards and best practices.** The configuration of an Observatory dashboard defines which Observatory ecosystem data catalogs and data products are included or can be included by the user, and which analysis methods are available. A dashboard may also contain general informative content as well as customized views to the data.
* 📜 ***Observatory technology stack* - the open-source technical implementations, standards, and documentation maintained in the following source code reposistories:**
   * [observatory](https://github.com/hamk-uas/observatory) - includes the reference "Observatory lab" implementation of an Observatory dashboard, TypeScript packages for data catalog loading and browsing, data loading and computation, and data visualization (see [API docs](https://hamk-uas.github.io/observatory/api/)). Also the home of this best-practices document.
   * [observatory-stac-extension](https://github.com/sklvarjo/observatory-stac-extension) - a custom STAC extension for metadata needs specific to Observatories.
   * [stac-semantics](https://github.com/hamk-uas/stac-semantics) - a draft proposal STAC extension for communicating the meaning of data variables.
   * [stac-schema-explorer](https://github.com/hamk-uas/stac-schema-explorer) - a design aid for planning STAC extensions which also provides STAC schemas with human-readable titles and descriptions.
* 🌿 ***Observatory ecosystem* - an open ecosystem of parties that produce Observatory ecosystem components using the Observatory technology stack** and may participate in its co-development.

* 🔢 ***Data* - either numerical or descriptive information.** It may be observations, classification, modeling results, quality information, event data, data derived from other data, or any valid combination of those.
* 🔗 ***data asset* is an individually addressible unit of stored data**, for example a Zarr store addressible via a `https://` URL.
* 📦 ***Data product* - a collection of data that has been give a single identity**. Consists of data assets.
* 🏷️ ***Metadata* carries information about the data asset or a data product it is associated with**. It may describe what the data is, what its structure and format are, what the rights related to it are, when and how it was produced, among other things. Metadata may be part of a data catalog, or it may be embedded in data assets.
* 📚 ***Data catalog* - a list or an hierarchial arrangement of metadata records** with links to assets of data products. Typically a public SpatioTemporal Asset Catalog (STAC). Metadata repositories for research datasets, for example Metax, are considered data catalogs.

* 🧩 ***Observatory ecosystem component*  - A component produced for its utilization by the Observatory ecosystem**. It may be one of:
  * Observatory dashboard
  * 📦 ***Observatory ecosystem data product* - a data product produced for its utilization by the Observatory ecosystem.** All other data products are considered *external*. Observatory ecosystem data products should be published under an open license. The license should permit free non-commercial use of the data, and should not restrict use of the data to just Observatory dashboards, but may limit commercial use.
  * 📚 ***Observatory ecosystem data catalog* - a data catalog produced for its utilization by the Observatory ecosystem.** All other data catalogs are considered *external*. Observatory ecosystem data catalogs should be published under a free and open license.
  * ***Observatory data pipeline* - the system used in production of Observatory data products and Observatory data catalogs.**

* 🏭 Producer roles:
  * ***Observatory dashboard producer* - a party that produces an Observatory dashboard.**
  * ***Data product producer* - a party that produces some data product, derived or original.**
  * ***Metadata producer* - a party that produces metadata for some data product**, possibly at the level of data assets. Metadata is contained in a data catalog or a data asset, and therefore does not require a separate host.
  * ***Data catalog producer* - a party that produces a data catalog.**
  
* 🏠 Host roles:
  * ***Data product host* - a party that hosts some data product.**
  * ***Data catalog host* - a party that hosts metadata for some data product.**

A party that has committed to fulfil its host/producer role for one or more Observatories has that role as an *Observatory* role. A party whose content is used without such a commitment is *external*. Commitment may be based on an agreement with other parties in the Observatories ecosystem.

## STAC Harmonization

For inclusion of the contents of a STAC in the Observatories ecosystem, it is the responsibility of the STAC producer to follow Observatory best practices. If best practices are not followed, STAC metadata may be insufficient or incompatible. In such cases, automatic fixes may be done on-the-fly in any individual Observatory, which does not guarantee that the STAC works in other Observatories. To motivate STAC producers to fix such incompatibilities, a clear warning message should be shown to the user. Observatory producers should not suppress such warnings except temporarily, for example during a "forward-looking" live demonstration.

## Development of best practices

## Cataloging data from external sources

If an external data provider party has made their data assets publicly accessible via hrefs, then it is the catalog producer's responsibility to keep the catalog up to date with the external data and to ensure that the catalog metadata is sufficient and conforms to Observatory best practices. If the external party also provides metadata, it should be used as far as it is valid and converted to conform to Observatory best practices. When the external data produ, it is recommended that the catalog producer communicates with the external party to improve the metadata practices of each party.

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

