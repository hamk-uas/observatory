# Plan: a STAC extension for variable concepts

Status: draft plan, 2026-10-15. Owner: HAMK (Observatory). Field and prefix names are
proposals to be confirmed in [Phase 1](#phase-1-community-check). [Phase 2](#phase-2-extension-repository-v010-maturity-proposal)
is done: v0.1.0 of [hamk-uas/stac-semantics](https://github.com/hamk-uas/stac-semantics) was released on 2026-10-15.

## Goal

Let STAC documents say **what a variable, band or table column measures** by referring to concepts in published
vocabularies and ontologies (CF standard names, QUDT, ChEBI, ENVO, I-ADOPT variables, domain vocabularies), so that
clients can recognise the same quantity across catalogs without parsing names or descriptions.

The Observatory needs this to match variables to shared defaults (colour scales, unit conversions, computation checks)
without putting viewer configuration into STAC ([display presets](../packages/map-viewer/README.md#variable-display-presets)
currently match only `cf:standard_name` plus `unit`). The need is not specific to the Observatory, so the result should
be an independent, generally usable STAC extension, not fields of the
[Observatory extension](../schemas/observatory/README.md).

## Why a new extension

| Existing option | What it covers | Why it is not enough |
| --- | --- | --- |
| [CF extension](https://github.com/stac-extensions/cf) v1.0.0 | `cf:standard_name`, `cf:cell_methods` on bands, `cube:variables`, assets | One vocabulary (CF), climate and forecast quantities only. No concept URIs, no other vocabularies, no decomposition of a variable into its parts. |
| [Themes extension](https://github.com/stac-extensions/themes) v1.0.0 | `themes`: concepts from any vocabulary (`scheme` + concepts with `id`, `url`) | Allowed only on Catalogs, Collections and Item properties, not on assets, bands, `cube:variables` or `table:columns`. Its meaning is "this resource is about", not "this variable measures". Its open issues (5, checked 2026-10-15) do not discuss variables. |
| `keywords` (core) | free-text tags | Uncontrolled; cannot be matched reliably. |
| [Classification extension](https://github.com/stac-extensions/classification) | codes of categorical values (`classification:classes`) | Describes the meaning of individual values, not the quantity. Complementary. |
| `description`, `eo:common_name` | human-readable text, a small fixed list of band names | Not a controlled vocabulary for arbitrary quantities. |

A search of issues in the `stac-extensions` and `radiantearth` GitHub organisations (2026-10-15) found no proposal for
annotating variables with vocabulary concepts.

## Proposal summary

One field, an array of concept references, allowed wherever a single variable is described:

```json
"sem:concepts": [
  { "uri": "http://vocab.nerc.ac.uk/standard_name/air_temperature/", "role": "variable" },
  { "uri": "http://qudt.org/vocab/quantitykind/Temperature", "role": "property" },
  { "uri": "http://purl.obolibrary.org/obo/ENVO_00002005", "role": "object_of_interest", "title": "air" }
]
```

| Field | Type | Description |
| --- | --- | --- |
| `sem:concepts` | [Concept Reference] | Concepts that describe the variable, band, column or asset. |

**Concept Reference**

| Field | Type | Description |
| --- | --- | --- |
| `uri` | string (IRI) | **REQUIRED.** Identifier of the concept, as published by its vocabulary. Compared as an exact string. |
| `role` | string | What part of the variable the concept describes (see [roles](#d5-roles-from-i-adopt)). Default `variable`. |
| `match` | string | How closely the concept fits: `exact` (default), `close`, `broad`, `narrow`, `related` (see [D6](#d6-match-strength-from-skos)). |
| `scheme` | string (IRI) | The vocabulary (concept scheme) the concept belongs to, when known. |
| `id` | string | The concept's notation or code within `scheme`, for example a CF standard name. |
| `title` | string | Human-readable label. |
| `description` | string | Human-readable explanation. |

Concepts describe the kind of quantity, never a particular place, object, time or method; those keep their existing
STAC and CF fields (see [scope](#scope-what-a-concept-can-and-cannot-say) and [D11](#d11-concepts-are-types-never-particular-things)).

Working names: extension **Semantics**, prefix **`sem`**, field **`sem:concepts`**, identifier
`https://hamk-uas.github.io/stac-semantics/v0.1.0/schema.json` until the repository is transferred (then
`https://stac-extensions.github.io/semantics/v0.1.0/schema.json`). See [D2](#d2-name-and-prefix) for alternatives.

## Examples

### 1. A Zarr data variable (`cube:variables`): the Arctic TROPOMI CH4 store

From the [CH4 Item](https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/stac/arctic-tropomi-ch4-l3-2021/arctic-tropomi-ch4-l3-2021.json),
with the concepts added. The CF standard name stays as it is; its concept URI makes it one vocabulary among others.

```json
"cube:variables": {
  "CH4_column_volume_mixing_ratio_dry_air": {
    "type": "data",
    "dimensions": ["time", "latitude", "longitude"],
    "description": "Column-averaged dry-air mole fraction of methane (XCH4)",
    "unit": "ppbv",
    "cf:standard_name": "dry_atmosphere_mole_fraction_of_methane",
    "cf:cell_methods": ["mean", "mean", "mean"],
    "sem:concepts": [
      {
        "uri": "http://vocab.nerc.ac.uk/standard_name/dry_atmosphere_mole_fraction_of_methane/",
        "scheme": "http://vocab.nerc.ac.uk/collection/P07/current/",
        "id": "dry_atmosphere_mole_fraction_of_methane",
        "role": "variable"
      },
      { "uri": "http://qudt.org/vocab/quantitykind/MoleFraction", "role": "property", "title": "Mole fraction" },
      { "uri": "http://purl.obolibrary.org/obo/CHEBI_16183", "role": "object_of_interest", "title": "methane" },
      { "uri": "http://purl.obolibrary.org/obo/ENVO_00002005", "role": "matrix", "match": "broad", "title": "air" },
      { "uri": "http://qudt.org/vocab/unit/PPB", "role": "unit", "title": "parts per billion" }
    ]
  }
}
```

Notes:

- The `matrix` is dry air in the atmospheric column; ENVO's "air" is broader, hence `match: "broad"`. A client that
  needs exact meaning ignores it; a search for "anything measured in air" finds it.
- The uncertainty variable keeps `cf:standard_name` `dry_atmosphere_mole_fraction_of_methane standard_error`. CF
  modifiers have no concept URIs, and the closest statistics concept found ("standard error of the mean",
  `STATO_0000037`) is not the same thing as a propagated 1σ uncertainty, so no concept is given rather than a wrong one.
  Relations between variables stay in CF (`ancillary_variables` in the store) and in the Observatory extension
  (`obs:related`).

### 2. A table column (`table:columns`): in-situ air temperature

```json
{
  "name": "TA",
  "type": "number",
  "description": "Air temperature",
  "unit": "Cel",
  "cf:standard_name": "air_temperature",
  "sem:concepts": [
    { "uri": "http://vocab.nerc.ac.uk/standard_name/air_temperature/", "role": "variable" },
    { "uri": "http://qudt.org/vocab/quantitykind/Temperature", "role": "property" },
    { "uri": "http://purl.obolibrary.org/obo/ENVO_00002005", "role": "object_of_interest", "title": "air" },
    { "uri": "http://qudt.org/vocab/unit/DEG_C", "role": "unit" }
  ]
}
```

`unit` (UCUM `Cel`) remains the authoritative unit of the values; the QUDT unit concept names the same unit for
clients that work with QUDT (see [D8](#d8-units)).

### 3. A spectral band (`bands`): surface reflectance

```json
"bands": [
  {
    "name": "b04",
    "eo:common_name": "red",
    "eo:center_wavelength": 0.665,
    "sem:concepts": [
      { "uri": "http://vocab.nerc.ac.uk/standard_name/surface_bidirectional_reflectance/", "role": "variable", "match": "close" },
      { "uri": "http://qudt.org/vocab/quantitykind/Reflectance", "role": "property" }
    ]
  }
]
```

`match: "close"`: Level-2A surface reflectance is close to, but not formally defined as, CF's bidirectional
reflectance. `eo:common_name` keeps describing the spectral position; the concepts describe the quantity.

### 4. How a client uses it: Observatory display presets

Today a preset matches `cf:standard_name` and `unit`. With the extension it can match a concept URI, so the same preset
covers any vocabulary a provider chooses, while catalogs that only have `cf:standard_name` keep working (a CF name
without a modifier maps deterministically to `http://vocab.nerc.ac.uk/standard_name/<name>/`):

```ts
createViewerContext({ displayPresets: [{
  id: 'xch4-ppbv',
  concept: 'http://vocab.nerc.ac.uk/standard_name/dry_atmosphere_mole_fraction_of_methane/',
  unit: 'ppbv',
  colorScale: 'sequential',
  colorRange: [1500, 2100],
}] });
```

Only `exact` concepts with role `variable` select presets; `broad`, `close` and component concepts serve search and
discovery. The colour scale itself stays out of STAC.

## Scope: what a concept can and cannot say

A concept describes the **kind of quantity**: in [W3C SOSA/SSN](https://www.w3.org/TR/vocab-ssn/) terms the
*observed property*, which I-ADOPT decomposes further. It can name types ("methane", "air", "mole fraction"), but a
measurement also has a particular thing it is about, a method, a sampling scheme, a time and often a statistic
over the data's own axes. Those vary from dataset to dataset and are not types, so a vocabulary of quantities cannot
enumerate them meaningfully: "XCH4 mean over Finland, NLS 2025 boundaries, area-weighted, retrievals with validity
above 50" is not a concept anyone should mint. SOSA keeps them apart (`observedProperty`, `hasFeatureOfInterest`,
`usedProcedure`, `phenomenonTime`, sampling), and so does this plan: `sem:concepts` carries only the observed
property; the rest has its own place in STAC and in the data.

| Information | Example | Where it belongs | Status |
| --- | --- | --- | --- |
| Kind of quantity | XCH4; air temperature | `sem:concepts` (and `cf:standard_name`) | this extension |
| Unit | ppbv; Cel | `unit` (+ optional `unit` concept) | covered |
| Statistic over the data's axes | daily mean; area mean; maximum | `cf:cell_methods` (CF `cell_methods` in the store), `obs:integration` intervals | covered |
| Region the data cover | 50–90°N; a station footprint | `geometry`, `bbox`, `proj:*`, spatial `cube:dimensions` | covered |
| Region a value is aggregated over | "Finland mean" | Datacube vector dimension (`type: "geometry"`, `values` = WKT or identifiers, e.g. a gazetteer IRI), `bbox`; the boundary dataset and version via a link | partly: no field states "aggregated over this feature" |
| Particular object or site | Hyytiälä station; Lake Pyhäjärvi | `geometry`, `in_situ:*`, `rel: "about"` links to station or gazetteer pages | covered, as links |
| Vertical or positional qualifier | 2 m height; soil 0–10 cm | vertical `cube:dimensions` (`values`, `unit`); CF scalar coordinates in the store | covered |
| Instrument, platform, algorithm, model | TROPOMI; eddy covariance; JSBACH | `platform`, `instruments`, `processing:*`, `sci:doi`, `providers` | covered as text and links, not as concepts |
| Sample selection | retrievals with validity > 50; daytime only | `processing:lineage`; CF `cell_methods` comments | gap: free text only |
| Reference period of an anomaly | relative to 1991–2020 | `description`; CF climatology bounds in the store | gap |
| Meaning of categorical values | land-cover class 3 = coniferous forest | Classification extension, `obs:categories` | gap: no concept per class |
| Relation to companion variables | uncertainty, quality flag | CF `ancillary_variables`, `obs:related` | covered |

### Edge cases

1. **A region as part of the meaning.** The computed series "TROPOMI CH4 Finland mean" is still XCH4; "Finland" is
   the aggregation domain. CF can say `area: mean`, and its `where` clause takes only
   [area types](https://cfconventions.org/Data/area-type-table/current/build/area-type-table.html) (`land`, `sea_ice`,
   ...); its [standardized region list](https://cfconventions.org/Data/standardized-region-list/standardized-region-list.current.html)
   covers ocean basins and passages (`baltic_sea`, `arctic_ocean`, `global_land`), not countries. Which Finland
   matters too: administrative or mainland, NLS 2025 or an older boundary. Mitigation: model regional series as a
   vector data cube whose geometry dimension names the region (an IRI such as Wikidata's Finland, or a NUTS or
   Statistics Finland code) and link the boundary dataset; a field that says "aggregated over feature X" is a
   candidate for later work, not a concept.
2. **Same concept, different statistic.** Daily mean and daily maximum air temperature share the CF name
   `air_temperature`. A client that compares or converts by concept alone conflates them. Mitigation (D12): concept
   equality is not comparability; actions compare concept, unit and cell methods (and integration intervals).
3. **Sampling and selection.** Means of retrievals that passed a quality filter, daytime-only values, cloud-free
   composites: the population behind a statistic changes its meaning, yet CF has no structured place for it.
   Mitigation: `processing:lineage` and CF `cell_methods` comments now; structured sampling metadata is out of scope
   here and noted as a gap.
4. **Positional qualifiers.** "Air temperature at 2 m" or "soil moisture 0–10 cm" would need a concept per height or
   depth. Mitigation: numbers stay in coordinates (a single-valued vertical dimension in STAC, a scalar coordinate in
   CF). I-ADOPT `constraint` concepts are for type-level qualifiers ("in the canopy"), not values.
5. **Instances versus types.** "Water temperature of Lake Pyhäjärvi" mixes a type and a particular lake. Putting the
   lake's IRI among the concepts would make the variable description unusable at any other site. Mitigation (D11):
   concepts are types; particular features go to `geometry`, `in_situ:*` fields and links. A SOSA-style
   `feature_of_interest` role is an open question.
6. **Method and provenance.** Modelled and observed XCH4, or chamber and eddy-covariance fluxes, share concepts.
   Mitigation: clients must check `processing:*`, `instruments` and `providers` before treating datasets as
   interchangeable; a `procedure` role is an open question.
7. **Derived variables.** The Observatory's compute layers transform data: a mask keeps the quantity, an area mean
   keeps it but adds `area: mean`, an area sum turns a flux density (mol m⁻² s⁻¹) into a flux (mol s⁻¹), a ratio
   or difference makes a new quantity. Mitigation (D13): concepts are kept only by operations known to preserve them,
   and dropped otherwise; units already follow the unit algebra.
8. **Ratios and systems.** XCH4 relates methane to dry air. A flat list of components (methane, air) does not say
   which is the numerator. Mitigation: prefer a `variable` concept naming the whole quantity; components are search
   aids. Structured systems are deferred ([D5](#d5-roles-from-i-adopt)).
9. **No suitable concept.** A model diagnostic or a new index may have none. Mitigation: a `broad` concept plus
   `description`, or a concept minted in an own persistent vocabulary (w3id.org) or registered as an I-ADOPT
   variable; never an `exact` claim that is not true.
10. **Vocabulary drift and equivalence.** CF standard names get aliases, NERC concepts are deprecated and redirected,
    and two vocabularies can name the same quantity. Exact IRI comparison misses these. Mitigation: providers may list
    several `exact` concepts from different schemes; clients may load SKOS mappings published by vocabularies; the
    extension does not define equivalence itself.
11. **Categorical values.** For land cover, the meaning lies in each class value, not in the variable ("land cover
    class"). The Classification extension's class objects have no concept URI. Mitigation: out of scope for v0.1;
    allowing `sem:concepts` on class objects is a candidate follow-up.
12. **Values without a physical quantity.** Blue Marble's 8-bit RGB are display values. Inventing a concept would
    mislead; the asset role `visual` already says what they are. Mitigation: omit concepts.
13. **Uncertainty and quality companions.** CF modifiers such as `standard_error` have no concept IRIs (example 1).
    Mitigation: keep them in `cf:standard_name` and relations in `obs:related`.

## Design decisions

### D1. A separate extension, not Observatory fields

**Decision.** Publish a standalone extension; do not add `obs:concepts`.

**Why.** The need is general (EO, climate, in-situ, ML features), and fields under a project prefix are unlikely to be
adopted by others. The Observatory extension bundles time-axis semantics, relations, categories and in-situ metadata
that change at a different pace; concept annotation should be versioned on its own. Shipping `obs:concepts` first
would mean migrating every catalog later.

### D2. Name and prefix

**Decision (tentative).** Extension "Semantics", prefix `sem`, single field `sem:concepts`.

**Why.** Short, describes semantic annotation, and does not collide with Themes' unprefixed `themes`. One array field
keeps documents compact and lets clients read all annotations in one place.

**Alternatives.** `concepts:` prefix with field `concepts:list` (awkward); `vocab:` (describes the source, not the
purpose); `sosa:`/`iadopt:` (ties the extension to one ontology). To be settled with the community in Phase 1.

### D3. Where the field is allowed

| Location | Allowed | Reason |
| --- | --- | --- |
| Band Objects (`bands`, in assets and `item_assets`) | yes | One band is one variable. |
| `cube:variables` entries | yes | One entry is one variable (STAC Zarr best practices describe groups with Datacube). |
| `cube:dimensions` entries | yes | A dimension can be a quantity (depth, pressure level, wavelength). |
| `table:columns` Column Objects | yes | One column is one variable. |
| Assets and Item Asset Definitions | yes | For assets holding a single variable (a single-band COG without `bands`). |
| Item properties, Collections, Catalogs | **no** | Dataset-level classification is the Themes extension's job; two ways to say the same thing would split clients. |

### D4. Identity by IRI, not by scheme and code

**Decision.** `uri` is required and is the concept's identity; `scheme` and `id` are optional context.

**Why.** Matching must be unambiguous and need no lookup: two references are the same concept exactly when their
`uri` strings are equal. Codes are only unique within a scheme and schemes are not always identified consistently.
Most relevant vocabularies publish IRIs (NERC Vocabulary Server publishes all CF standard names as
`http://vocab.nerc.ac.uk/standard_name/<name>/` in collection P07; QUDT, OBO ontologies such as ChEBI and ENVO,
Wikidata, GCMD and I-ADOPT do too). `scheme` lets a client restrict itself to vocabularies it trusts; `id` and `title`
help people.

**Difference from Themes.** Themes groups concepts by scheme (`{scheme, concepts: [{id, url}]}`) and identifies a
concept by `id` within the scheme. A variable needs a role and a match strength per concept, which a flat list
expresses directly. The Concept Reference keeps Themes' `id`, `title` and `description` with the same meaning, so a
Themes concept converts to a reference by adding `uri` (Themes' `url`, when it is the concept IRI) and `scheme`.

**Rules.** Producers use the IRI exactly as the vocabulary publishes it (`http` or `https`, trailing slash included).
Clients compare strings exactly and never need to dereference the IRI; dereferencing is optional (labels,
documentation). No allowlist is defined by the extension; each client decides which schemes it trusts.

### D5. Roles from I-ADOPT

**Decision.** `role` is one of `variable` (default), `property`, `object_of_interest`, `matrix`, `context_object`,
`constraint`, `statistical_modifier`, `unit`.

**Why.** The [I-ADOPT framework](https://i-adopt.github.io/) (Research Data Alliance recommendation) decomposes a
variable into atomic components with fixed roles and annotates each with concepts from any terminology; its ontology
(`https://w3id.org/iadopt/ont/`) defines `hasProperty`, `hasObjectOfInterest`, `hasMatrix`, `hasContextObject`,
`hasConstraint` and `hasStatisticalModifier`. Reusing those roles avoids inventing a model and gives a documented
mapping to RDF. `variable` covers concepts that name the whole variable (a CF standard name, a BODC parameter, an
I-ADOPT variable IRI); it is the default because most providers will start with exactly one such concept. `unit` is
not an I-ADOPT role but lets QUDT or other unit concepts sit next to the STAC `unit` string.

**Not in v0.1.** I-ADOPT's systems (`hasNumerator`, `hasDenominator`, `hasSource`, `hasTarget`) for ratios and
fluxes. A ratio such as XCH4 is annotated by its components (methane, air) or by an external I-ADOPT variable IRI
with role `variable`; nested structures can be added later without breaking v0.1 documents.

### D6. Match strength from SKOS

**Decision.** `match` is one of `exact` (default), `close`, `broad`, `narrow`, `related`, meaning the concept is
respectively the same as, nearly the same as, broader than, narrower than, or related to what the data represent.

**Why.** Annotators often have only a broader concept ("air" for "dry air"), and a wrong exact claim is worse than a
qualified one. The values follow the [SKOS mapping properties](https://www.w3.org/TR/skos-reference/#mapping)
(`skos:exactMatch`, `closeMatch`, `broadMatch`, `narrowMatch`, `relatedMatch`), so the semantics are already defined
and map to RDF. Clients that act on meaning (defaults, unit conversion, computation checks) use only `exact`.

### D7. Relation to the CF extension

**Decision.** Keep `cf:standard_name` and `cf:cell_methods` unchanged; recommend adding the matching NERC P07 concept
with role `variable` when a CF standard name without a modifier is present. The two must not contradict each other.

**Why.** CF-aware clients and the STAC Zarr best practices rely on `cf:standard_name`; deprecating it would break them
for no gain. The P07 IRI lets vocabulary-neutral clients treat CF like any other scheme. Modifiers (`standard_error`,
`status_flag`, ...) have no P07 IRIs, so they stay in `cf:standard_name` only.

### D8. Units

**Decision.** The STAC `unit` field (UCUM or UDUNITS-2) stays the authoritative unit of the values. A `unit` concept
is optional and must denote the same unit.

**Why.** `unit` is core STAC, used by every client, and our unit algebra works on it. QUDT unit IRIs add dimension
vectors and conversion factors that allow automatic unit equivalence and conversion; making them an optional companion
gives that without a second source of truth.

### D9. No display, quality or provenance in this extension

**Decision.** The extension only says what is measured. Colour scales, ranges and palettes stay in client
configuration; quality flags and categorical codes stay in the Classification extension and `obs:categories`;
processing history stays in the Processing extension.

**Why.** One purpose per extension keeps it reviewable and stable. Presentation varies per application and per view,
and the STAC lint rule `display-config-in-stac` already reports display fields.

### D10. Validation scope

**Decision.** The JSON Schema checks shape only: `uri` and `scheme` are absolute IRIs, `role` and `match` are from
their lists, references are unique within an array (same `uri` and `role`), and the field appears only where
[D3](#d3-where-the-field-is-allowed) allows.

**Why.** Whether a concept exists or fits the data cannot be checked by JSON Schema. The extension's README will state
that, and linters (such as the Observatory STAC lint) can add semantic checks, for example that the P07 concept agrees
with `cf:standard_name`.

### D11. Concepts are types, never particular things

**Decision.** Every concept names a kind (a quantity, substance, medium or qualifier). Particular places, objects,
sites, sensors, campaigns and time periods are not concepts in `sem:concepts`; they belong to the fields in the
[scope table](#scope-what-a-concept-can-and-cannot-say).

**Why.** A variable description must be reusable: the same XCH4 or air temperature annotation should mean the same
at every site and in every region, so that clients can find and compare data across catalogs. SOSA separates the
observed property from the feature of interest for the same reason, and STAC already has geometry, links and
provider fields for the particular things. Allowing instances would also make `exact` matches site-specific.

### D12. Concept equality is not comparability

**Decision.** The README will state that two variables with the same concept are not necessarily comparable or
interchangeable. Clients that act on meaning (unit conversion, computation checks, merging series) compare at least
the concept, `unit`, `cf:cell_methods` and temporal integration, and check provenance where it matters. Display
defaults may use the concept and unit alone, because a slightly wrong colour range is harmless.

**Why.** Statistics, positions, sample selection and methods change what a number means without changing its
quantity (edge cases 2, 3, 4 and 6). Stating this keeps the extension small without pretending it identifies data
completely.

### D13. Derived variables

**Decision.** Clients that compute new variables keep a source's concepts only for operations that preserve the
quantity (masking, subsetting, unit conversion, averaging over space or time, where the corresponding cell method is
added), and drop them for others (sums over area or time that change the quantity, products, ratios, differences)
unless the result's concept is known.

**Why.** A wrong concept on a derived layer is worse than none (edge case 7): it would select wrong defaults and
pass wrong comparability checks. The Observatory compute engine already tracks units through its unit algebra; it
will track concepts the same way.

### Schema outline

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://stac-extensions.github.io/semantics/v0.1.0/schema.json",
  "definitions": {
    "concepts": {
      "type": "array",
      "minItems": 1,
      "items": { "$ref": "#/definitions/concept" }
    },
    "concept": {
      "type": "object",
      "required": ["uri"],
      "properties": {
        "uri": { "type": "string", "format": "iri" },
        "role": { "enum": ["variable", "property", "object_of_interest", "matrix", "context_object", "constraint", "statistical_modifier", "unit"] },
        "match": { "enum": ["exact", "close", "broad", "narrow", "related"] },
        "scheme": { "type": "string", "format": "iri" },
        "id": { "type": "string", "minLength": 1 },
        "title": { "type": "string" },
        "description": { "type": "string" }
      }
    }
  }
}
```

The full schema follows the [extension template](https://github.com/stac-extensions/template): it requires the
identifier in `stac_extensions` when the field is used, and walks assets, `item_assets`, `bands`, `cube:variables`,
`cube:dimensions` and `table:columns` in Items and Collections. Uniqueness of `uri` + `role` pairs is checked in tests
and linters, because JSON Schema `uniqueItems` compares whole objects.

## For discussion: search and filtering in STAC APIs

Status: analysis, 2026-10-15; nothing here is decided. Released v0.1.0 is not affected. The Observatory reads static
catalogs and does not need API search, but the extension should work with STAC APIs if it is to be generally useful.

### How STAC APIs filter

- **Item Search** filters by `collections`, `ids`, `bbox`, `intersects` and `datetime` only.
- The [Filter extension](https://github.com/stac-api-extensions/filter) adds [CQL2](https://docs.ogc.org/is/21-065r2/21-065r2.html)
  expressions over **queryables**, which a server advertises as a JSON Schema at `/queryables`. Queryables are Item
  properties, named without the `properties.` prefix (`eo:cloud_cover`). A server may also define "synthesized"
  queryables computed from other parts of an Item; the extension's own example is an array of all band common names
  across assets, and it notes "TBD if this will actually work".
- CQL2 compares scalars. Its **Array Functions** conformance class (`A_EQUALS`, `A_CONTAINS`, `A_CONTAINED_BY`,
  `A_OVERLAPS`) compares arrays of values, for example `A_CONTAINS(keywords, ('a', 'b'))`. CQL2 has no way to say "an
  element of this array of objects has `uri` X and `role` Y". Array Functions is optional; pgstac has implemented it
  since v0.6.6.
- **[Collection Search](https://github.com/stac-api-extensions/collection-search)** applies the same Filter mechanism to
  Collection fields (with its own queryables endpoint) and adds a free-text `q` over titles, descriptions and keywords.
  Which Collection fields are queryable, and whether `summaries` are, is up to the server.

### Findings

1. **v0.1.0 annotations cannot be filtered in standard STAC APIs.** `sem:concepts` is never in Item properties (D3), only
   inside assets, bands, `cube:variables` and `table:columns`. No standard queryable reaches it. Filtering there would
   need synthesized queryables, implemented separately in each server.
2. **Even in Item properties, an array of objects would not be filterable** with CQL2, for the reason above.
3. **Collections have the same gap.** `summaries` of an array of objects are awkward ([open question 3](#open-questions)),
   and `item_assets` are not queryable.
4. **The Themes extension has the same problem**, and it is unresolved:
   [stac-extensions/themes#5](https://github.com/stac-extensions/themes/issues/5) (open since 2025-05) asks how to
   advertise queryables for `themes`, an array of objects. The maintainer suggested defining a server-specific queryable
   as an array of strings. The follow-up, that the extension should recommend queryable **names** so that catalogs from
   different organisations offer the same search interface, got no answer. OGC API Records exposes concepts as
   strings for the same reason.

### What a solution should meet

- R1: a client can find Items and Collections whose variables have concept X, with standard CQL2 and no custom server
  code.
- R2: the queryable has the same name and meaning on every server that supports it, and is self-explanatory in a
  `/queryables` listing (the issue raised in themes#5).
- R3: no second, independent statement of meaning. D3 rejected dataset-level concepts because two ways to say the same
  thing would split clients.
- R4: v0.1.0 documents stay valid; a change is additive (v0.2.0).

### Alternatives

| | Alternative | R1 | R2 | R3 | Notes |
| --- | --- | --- | --- | --- | --- |
| A | Do nothing: filter by collection, area and time on the server, then by concept in the client | no | - | yes | Enough for static catalogs and the Observatory. |
| B | Recommend a synthesized queryable (name and schema) in the README; servers extract the IRIs themselves | partly | yes | yes | Each server needs custom code, which few will write. |
| C | Add a derived **array of IRI strings** to Item properties, and to Collections (see below) | yes | yes | yes, if derived | Producers write it; every server that indexes Item properties can filter it. |
| D | Allow `sem:concepts` objects in Item properties | no | no | no | Arrays of objects are not filterable (finding 2). |
| E | Put concept IRIs in `keywords` | partly | no | no | Free text, no roles, mixes vocabularies with tags. |

B and C combine: C defines the field, and B's recommendation becomes "advertise the field under its own name".

### Alternative C in detail

Working name `sem:concept_uris` (an array of unique strings). The name says what the strings are, which `uri` alone
would not in a `/queryables` listing (R2). Alternatives: `sem:uris`, `sem:index`. For the CH4 Item of
[example 1](#1-a-zarr-data-variable-cubevariables-the-arctic-tropomi-ch4-store), with variant C2 below:

```json
"properties": {
  "datetime": null,
  "sem:concept_uris": [
    "http://vocab.nerc.ac.uk/standard_name/dry_atmosphere_mole_fraction_of_methane/",
    "http://qudt.org/vocab/quantitykind/MoleFraction",
    "http://purl.obolibrary.org/obo/CHEBI_16183",
    "http://qudt.org/vocab/unit/PPB"
  ]
}
```

A filter in CQL2 text, `A_CONTAINS(sem:concept_uris, ('http://purl.obolibrary.org/obo/CHEBI_16183'))`, and in CQL2 JSON:

```json
{ "op": "a_contains", "args": [{ "property": "sem:concept_uris" }, ["http://purl.obolibrary.org/obo/CHEBI_16183"]] }
```

Rules that would keep it derived (R3):

- It lists the `uri`s of the selected Concept References (see the variants below) found anywhere in the Item: assets,
  bands, `cube:variables`, `cube:dimensions` and `table:columns`, in Item properties and in assets. Each IRI appears
  once; the order has no meaning.
- It makes no statement of its own: an IRI must not appear in it unless it appears in `sem:concepts` in the same
  document. A linter can check equality; the JSON Schema cannot.
- Clients use it to narrow a search and then read `sem:concepts` for roles and match strength.

Which Concept References to include is the main question:

| Variant | Contents | Recall | Precision | Example effect |
| --- | --- | --- | --- | --- |
| C1 | all, any role and match | highest | lowest | A search for "air" finds XCH4 (air as a `broad` matrix) and air temperature (air as object of interest). |
| C2 | `exact` only, any role | high | medium | XCH4 is found by methane and mole fraction, not by air. |
| C3 | `exact` with role `variable` only | lowest | highest | Only whole-variable concepts (CF names, I-ADOPT variables) are searchable; components are not. |
| C4 | two fields: C3 for matching plus C1 for discovery | high | high | Two queryables; more to explain and to keep consistent. |

Search usually favours recall, with the client refining by role and match after reading the Items, which suggests C1
or C2. Actions on meaning (D6, D12) need C3-level precision, but they run in the client on full documents anyway.

At Collection level, two placements are possible:

- `summaries` with the same name, listing the union over Items. A list of strings is the natural form of a summary,
  and it answers open question 3. Whether Collection Search can filter `summaries` depends on the server.
- A top-level Collection field with the same name, also counting `item_assets` and Collection assets. More likely to be
  queryable in Collection Search, but it is a Collection-level field, which D3 excludes for `sem:concepts`. As a
  derived index it would not conflict with D3's reason.

### Costs and risks of C

- Redundancy: producers must regenerate the list when concepts change. Tools that write STAC (such as the
  `cards-zarr-optim` scripts) would compute it; the Observatory lint would check it.
- Size: a large table or data cube can have many concepts. C3 keeps the list short; C1 can be several times longer.
- Exact string matching keeps the limits of D4 (no equivalence between vocabularies, `http` versus `https`). A search
  for one CF name does not find data annotated only with an equivalent concept from another vocabulary.
- The Array Functions conformance class is optional, so some servers cannot run the filter even when the field exists.

### Questions to settle

1. Is API search in scope for v0.2.0, or should it wait for feedback from Phase 1? Raising it in themes#5 and in the
   STAC community would show whether Themes plans a similar field, which both extensions could align with.
2. A, B or C (or B + C)?
3. If C: which variant (C1-C4), which name, and which Collection placement?
4. Should the README recommend queryable names and a `$ref` to the schema definition, as asked in themes#5?

## Work plan

### Phase 0: agree on this plan

- Review the decisions above within the project; record changes here.
- Deliverable: this document, approved.

### Phase 1: community check

- Open an issue on [stac-extensions/themes](https://github.com/stac-extensions/themes) asking whether placing concepts
  on variables is in scope there; link this plan. If the maintainers prefer extending Themes, revisit D2 and D4.
- Open a "New Extension: Semantics" issue on [radiantearth/stac-spec](https://github.com/radiantearth/stac-spec) and
  post it in the STAC chat, as the [extension process](https://github.com/radiantearth/stac-spec/blob/master/extensions/README.md#proposing-new-extensions)
  recommends. Ask specifically about the prefix and about overlap with the Themes and CF extensions.
- Contact the I-ADOPT working group about the role list ([D5](#d5-roles-from-i-adopt)).
- Deliverable: issues opened and the name, prefix and roles confirmed or changed.

### Phase 2: extension repository (v0.1.0, maturity "Proposal")

- Create the repository from the template (in `hamk-uas` first, or in `stac-extensions` on request).
- README: fields, placement, roles, match semantics, CF and unit rules, the examples above, and what the schema does
  not check.
- `json-schema/schema.json`, and `examples/item.json` (Zarr `cube:variables` and `cube:dimensions`),
  `examples/item-bands.json` (`bands` sharing asset-level concepts, a single-band asset, a `visual` asset without
  concepts) and `examples/collection.json` (`table:columns` in `item_assets`).
- Tests from the template (`npm test`: Markdown lint and example validation), plus negative fixtures for each rule in
  [D10](#d10-validation-scope) (`tests/schema.test.mjs`) and the `uri` + `role` uniqueness check
  (`tests/duplicates.mjs`, reusable by linters).
- Done: all of the above; v0.1.0 released 2026-10-15 and its schema published at
  `https://hamk-uas.github.io/stac-semantics/v0.1.0/schema.json`.
- Release v0.1.0 and publish the schema at its identifier URL.
- Deliverable: validating schema and examples at a stable URL.

### Phase 3: first implementation (maturity "Pilot")

- Producer: `cards-zarr-optim` adds concepts to the CH4 `cube:variables` (example 1) and validates against the published
  schema.
- Observatory data package: vendor the schema (`packages/data/src/schemas/stac-extensions/semantics/v0.1.0`), and add
  lint recommendations (P07 concept for a plain `cf:standard_name`; contradictions between them).
- Observatory map viewer: display presets match `concept` + `unit`, with the CF-name fallback of example 4; unit
  conversion presets can use the same key.
- Deliverable: one public catalog and one client using the extension, which STAC's
  [maturity table](https://github.com/radiantearth/stac-spec/blob/master/extensions/README.md#extension-maturity)
  requires for "Pilot".

### Phase 4: broaden adoption (maturity "Candidate")

- Annotate in-situ `table:columns` (HIKET, ICOS-derived data) and offer the extension to the providers we read
  (FMI, ICOS, EOPF).
- "Candidate" needs three implementations and a code owner in the README.
- Deliverable: feedback incorporated in v0.2 or v1.0.

## Open questions

1. Prefix and field name ([D2](#d2-name-and-prefix)).
2. Whether to support I-ADOPT systems (numerator/denominator, source/target) in v0.1 or later.
3. Whether Collection `summaries` of `sem:concepts` are useful for search (`summaries` of an array of objects is
   awkward; STAC API queryables may be the better route). See
   [search and filtering in STAC APIs](#for-discussion-search-and-filtering-in-stac-apis).
4. Whether a JSON-LD context should be published so documents can be read as RDF.
5. Whether `match` also needs to express a concept that is a *component* of a larger annotated system, or whether
   roles cover it.
6. Whether SOSA-style roles `feature_of_interest` (an instance IRI) and `procedure` (a method or sensor type) belong in
   this extension, in a separate observation-metadata extension, or nowhere (D11 excludes them from v0.1).
7. How to state "this value is aggregated over feature X" (edge case 1): a Datacube vector dimension with identifier
   `values` covers regional series, but per-variable aggregation domains have no field yet.
8. Whether structured sample-selection criteria (quality filters, day/night, cloud-free) deserve their own proposal
   (edge case 3).
9. Whether to propose `sem:concepts` on Classification extension class objects for categorical values (edge case 11).
