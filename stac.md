# STAC conventions for Observatory STAC providers and dashboards

In the following, "dashboard" shall refer to any individual Observatory web app including its STAC browser and data viewer services.

Translations shall be supported:
* STAC field/properties and their descriptions: supported via vendored copies of standard STAC extensions.
* Values: supported via `i18n` fields/properties in the STAC itsef.

The following STAC standards shall be supported by the dashboard:
* v1.0.0 (vendored)
* v1.1.1 (vendored)

The following standard STAC extensions shall be supported by the dashboard, with recommended fields highlighted:
* [Timestamps](https://github.com/stac-extensions/timestamps) [v1.1.0](https://stac-extensions.github.io/timestamps/v1.1.0/schema.json) 🛰️
  * STAC Feature/Collection and their assets/links:
    * Property `"published"`: publication timestamp, for example `"2026-09-08T07:14:11.212566Z"`

🛰️Supported in [ESA EOPF Sentinel Zarr Samples Service STAC API](https://stac.browser.user.eopf.eodc.eu/collections/sentinel-2-l1c-zarr3).

The following STAC extensions were considered but shall not be supported:
* [CEOS-ARD](https://github.com/stac-extensions/ceos-ard) [v0.2.0](https://stac-extensions.github.io/ceos-ard/v0.2.0/schema.json) - Would require STAC Items and Collections to strictly fall under optical/radar sensor types and Level 2 product families (such as surface temperature). CEOS ARD or its STAC extension currently have no support for higher-level derived data products (such as leaf area index and greenhouse gas concentrations) that are the main focus of the Observatory services. Read more: [Consultation Paper and Concept Note, The Future of CEOS-ARD, Version 1.0, October 2025](https://ceos.org/ard/files/Future%20of%20CEOS-ARD%20Concept%20Note.pdf).

