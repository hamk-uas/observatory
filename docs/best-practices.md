# Observatory technical best practices for 

WORK IN PROGRESS

These best practices are based on design decisions which in turn are based on analysis of use cases and other scenarios. 

## Definitions

*Observatory service* - a service that disseminates data products and offers a data visualization dashboard for viewing these and possibly other data products.
*Observatory ecosystem* - the ecosystem of Observatory services.

*Data* is either numerical or descriptive information. It may be observations, predictions, quality information, or event data, or any combination of those.
*Metadata* carries information about the data it is associated with. It may describe what the data is, what its structure and format are, what the rights related to it are, when and how it was produced, among other things. Metadata may be part of a data catalog, or it may be embedded in data assets.

*Observatory data products* - Data that is produced by an Observatory data product producer. 
*External data* - Any other data.

*Data product producer* - a party that produces some data product, derived or original.
*Data product host* - a party that hosts some data product.
*Metadata producer* - a party that produces metadata for some data product, possibly at the level of data assets. 
*Metadata host* - a party that hosts metadata for some data product.

When any of these roles concern a responsibility in any Observatory service, it gets the prefix *Observatory*. For example, an *Observatory data product host* has the responsibility to host a data product for its inclusion in at least one Observatory service.

###


Metadata producer - The party responsible for producing metadata for some data assets.
Metadata host - The party responsible for hosting metadata for some data assets.

## STAC Harmonization

For inclusion of the contents of a STAC in the Observatories ecosystem, it is the responsibility of the STAC producer to follow Observatory best practices. If best practices are not followed, STAC metadata may be insufficient or incompatible. In such cases, automatic fixes may be done on-the-fly in any individual Observatory, which does not guarantee that the STAC works in other observatories. To motivate STAC producers to fix such incompatibilities, a clear warning message should be shown to the user. Observatory producers should not suppress such warnings except temporarily, for example during a "forward-looking" live demonstration.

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

